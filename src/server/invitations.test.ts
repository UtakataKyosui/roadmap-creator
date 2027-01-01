import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { parseResponse } from "@roadmapper/domain/validation";
import { createEmailTestHarness } from "void/email/testing";
import {
  CreateInvitationResponse,
  GetInvitationPreviewResponse,
} from "@roadmapper/api-contract/zod/invitations/invitations.zod";
import { authUsers } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import {
  acceptInvitation,
  createInvitation,
  getInvitationPreview,
  INVITATION_EXPIRY_DAYS,
  listInvitations,
  resendInvitation,
  revokeInvitation,
} from "./invitations";
import type { InvitationMail, Mailer } from "./mailer";
import { listWorkspaceMembers } from "./workspaces";
import { createTestDb, otherUserId, otherWorkspaceId, seedTestDb } from "./testing/test-db";

const { userId, workspaceId } = devFixtures;
const now = new Date("2026-06-10T00:00:00.000Z");
const later = new Date("2026-06-18T00:00:00.000Z");

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];
let sent: InvitationMail[];
let mailer: Mailer;

beforeEach(() => {
  ({ db, sqlite } = createTestDb());
  seedTestDb(sqlite);
  sent = [];
  mailer = { sendInvitation: async (mail) => void sent.push(mail) };
});

const invite = (email = "other@example.com", actor: string = userId, body: object = {}) =>
  createInvitation(db, actor, workspaceId, { email, ...body }, { mailer, now });

const tokenOf = (inviteUrl: string) => inviteUrl.split("/").pop()!;

const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error: { status?: number }) => error.status ?? 500,
  );

const reasons = (promise: Promise<unknown>) =>
  promise.then(
    () => [],
    (error: { details?: { message: string }[] }) => (error.details ?? []).map((d) => d.message),
  );

const memberCount = (user: string) =>
  (
    sqlite
      .prepare("SELECT count(*) AS n FROM memberships WHERE workspace_id = ? AND user_id = ?")
      .get(workspaceId, user) as { n: number }
  ).n;

describe("招待の作成", () => {
  test("入力の検証の理由は日本語で返す", async () => {
    expect(await reasons(invite("abc"))).toEqual(["無効なメールアドレス"]);
    expect(await reasons(invite(`${"a".repeat(250)}@example.com`))).toContainEqual(
      expect.stringContaining("254文字以下"),
    );
  });

  test.each([
    ["送信に成功", true],
    ["送信手段がなく失敗", false],
  ])("既定のMailerは、作成と再送の%sをemailSentで返す", async (_, delivered) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const inbox = delivered ? createEmailTestHarness() : undefined;
    try {
      const issued = await createInvitation(
        db,
        userId,
        workspaceId,
        { email: "other@example.com" },
        { now },
      );
      expect(issued.emailSent).toBe(delivered);
      const resent = await resendInvitation(db, userId, workspaceId, issued.invitation.id, { now });
      expect(resent.emailSent).toBe(delivered);
      // 再送のメールには、新しいトークンのURLが入る。
      if (inbox) {
        expect(inbox.messages.map((m) => m.to[0]?.email)).toEqual([
          "other@example.com",
          "other@example.com",
        ]);
        expect(inbox.messages[1]?.text).toContain(resent.inviteUrl);
        expect(inbox.messages[1]?.text).not.toContain(issued.inviteUrl);
        expect(inbox.messages[1]?.text).toContain(`${INVITATION_EXPIRY_DAYS}日間`);
      }
      expect(JSON.stringify(log.mock.calls)).not.toContain(tokenOf(resent.inviteUrl));
    } finally {
      inbox?.dispose();
      log.mockRestore();
    }
  });

  test.each([false, true])(
    "同時作成で先行する招待を取り消さない（期限切れ行あり=%s）",
    async (expired) => {
      if (expired) await invite();
      const at = expired ? later : now;
      const batch = db.batch.bind(db);
      let first: Awaited<ReturnType<typeof createInvitation>> | undefined;
      const interleaved = vi.spyOn(db, "batch").mockImplementationOnce(async (queries) => {
        first = await createInvitation(
          db,
          userId,
          workspaceId,
          { email: "other@example.com" },
          { mailer, now: at },
        );
        return batch(queries);
      });
      try {
        await expect(
          createInvitation(
            db,
            userId,
            workspaceId,
            { email: "other@example.com" },
            { mailer, now: at },
          ),
        ).rejects.toMatchObject({ status: 422 });
        expect(
          (await getInvitationPreview(db, otherUserId, tokenOf(first!.inviteUrl), { now: at }))
            .status,
        ).toBe("pending");
        expect(sent).toHaveLength(expired ? 2 : 1);
      } finally {
        interleaved.mockRestore();
      }
    },
  );

  test("招待中の招待を作り、トークンを保存せず、メールを送る", async () => {
    const issued = await invite("Other@Example.com ");
    parseResponse(CreateInvitationResponse, issued);
    expect(issued.invitation).toMatchObject({
      email: "other@example.com",
      role: "member",
      status: "pending",
      invitedBy: userId,
      expiresAt: "2026-06-17T00:00:00.000Z",
    });
    expect(issued.emailSent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "other@example.com", invitePath: issued.inviteUrl });

    const stored = sqlite.prepare("SELECT token_hash FROM invitations").get() as {
      token_hash: string;
    };
    expect(stored.token_hash).not.toContain(tokenOf(issued.inviteUrl));
    expect(stored.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("メール送信に失敗しても招待は作られ、inviteUrlで共有できる", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: Mailer = {
      sendInvitation: async (mail) => {
        throw new Error(`smtp down: ${mail.to} ${mail.invitePath}`, { cause: mail });
      },
    };
    const issued = await createInvitation(
      db,
      userId,
      workspaceId,
      { email: "a@example.com" },
      { mailer: failing, now },
    );
    expect(issued.emailSent).toBe(false);
    expect((await listInvitations(db, userId, workspaceId, { now }))[0]?.status).toBe("pending");
    const output = JSON.stringify(log.mock.calls);
    expect(output).toContain("smtp down");
    expect(output).not.toContain("a@example.com");
    expect(output).not.toContain(tokenOf(issued.inviteUrl));
    log.mockRestore();
  });

  test("不正なメールアドレス、既存メンバー、招待中の重複は422で理由を返す", async () => {
    expect(await status(invite("not-an-email"))).toBe(422);
    expect(await status(invite("dev@example.com"))).toBe(422);
    expect(await reasons(invite("dev@example.com"))).toEqual([
      "このメールアドレスのユーザーは既にメンバーです",
    ]);
    await invite("new@example.com");
    expect(await status(invite("NEW@example.com"))).toBe(422);
  });

  test("期限切れの招待が残っていれば、取り消して新しい招待を作る", async () => {
    await invite("new@example.com");
    const reissued = await createInvitation(
      db,
      userId,
      workspaceId,
      { email: "new@example.com" },
      { mailer, now: later },
    );
    expect(reissued.invitation.status).toBe("pending");
    const statuses = (await listInvitations(db, userId, workspaceId, { now: later })).map(
      (i) => i.status,
    );
    expect(statuses.toSorted()).toEqual(["pending", "revoked"]);
  });

  test("owner/admin以外は招待も一覧もできず、メンバー以外はなおさらできない", async () => {
    sqlite
      .prepare(
        "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES ('0190a000-0000-7000-8000-0000000000c1',?,?,'member','t','t')",
      )
      .run(workspaceId, otherUserId);
    expect(await status(invite("x@example.com", otherUserId))).toBe(403);
    expect(await status(listInvitations(db, otherUserId, workspaceId))).toBe(403);
    expect(
      await status(
        createInvitation(db, userId, "0190a000-0000-7000-8000-0000000000ff", { email: "a@b.co" }),
      ),
    ).toBe(404);
  });
});

describe("招待の再送と取消", () => {
  test("再送すると新しいURLに替わり、期限が延び、古いURLは使えない", async () => {
    const first = await invite();
    const resent = await resendInvitation(db, userId, workspaceId, first.invitation.id, {
      mailer,
      now: later,
    });
    expect(resent.inviteUrl).not.toBe(first.inviteUrl);
    expect(resent.invitation).toMatchObject({
      status: "pending",
      expiresAt: "2026-06-25T00:00:00.000Z",
    });
    expect(sent).toHaveLength(2);
    expect(await status(getInvitationPreview(db, otherUserId, tokenOf(first.inviteUrl)))).toBe(404);
    expect(await status(getInvitationPreview(db, otherUserId, tokenOf(resent.inviteUrl)))).toBe(
      200,
    );
  });

  test("取り消すと受諾できず、取消は冪等。取消済みは再送できない", async () => {
    const issued = await invite();
    await revokeInvitation(db, userId, workspaceId, issued.invitation.id, { now });
    await revokeInvitation(db, userId, workspaceId, issued.invitation.id, { now });
    expect(
      await reasons(acceptInvitation(db, otherUserId, tokenOf(issued.inviteUrl), { now })),
    ).toEqual(["この招待は取り消されました"]);
    expect(
      await status(
        resendInvitation(db, userId, workspaceId, issued.invitation.id, { mailer, now }),
      ),
    ).toBe(422);
    expect(memberCount(otherUserId)).toBe(0);
  });
});

describe("招待の認可と所属範囲", () => {
  const memberId = "0190a000-0000-7000-8000-000000000003";
  let ownId: string;
  let foreignId: string;

  beforeEach(async () => {
    sqlite
      .prepare("INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)")
      .run(memberId, "メンバー", "member@example.test", "t", "t");
    sqlite
      .prepare(
        "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES ('0190a000-0000-7000-8000-0000000000c1',?,?,'member','t','t')",
      )
      .run(workspaceId, memberId);
    ownId = (await invite("own@example.com")).invitation.id;
    foreignId = (
      await createInvitation(
        db,
        otherUserId,
        otherWorkspaceId,
        { email: "foreign@example.com" },
        { mailer, now },
      )
    ).invitation.id;
    sent = [];
  });

  const rows = () => sqlite.prepare("SELECT * FROM invitations ORDER BY id").all();

  const operations: [string, (actor: string, invitationId: string) => Promise<unknown>][] = [
    ["一覧", (actor) => listInvitations(db, actor, workspaceId, { now })],
    [
      "作成",
      (actor) =>
        createInvitation(db, actor, workspaceId, { email: "new@example.com" }, { mailer, now }),
    ],
    ["再送", (actor, id) => resendInvitation(db, actor, workspaceId, id, { mailer, now })],
    ["取消", (actor, id) => revokeInvitation(db, actor, workspaceId, id, { now })],
  ];

  test.each(operations)("%s: 非メンバーとmemberは403で、何も変わらない", async (_, run) => {
    const before = rows();
    expect(await status(run(otherUserId, ownId))).toBe(403);
    expect(await status(run(memberId, ownId))).toBe(403);
    expect(rows()).toEqual(before);
    expect(sent).toHaveLength(0);
  });

  test("一覧に他のWorkspaceの招待は含まれない", async () => {
    expect((await listInvitations(db, userId, workspaceId, { now })).map((i) => i.id)).toEqual([
      ownId,
    ]);
  });

  test.each(operations.slice(2))(
    "%s: 他のWorkspaceの招待IDは404で、何も変わらない",
    async (_, run) => {
      const before = rows();
      expect(await status(run(userId, foreignId))).toBe(404);
      expect(rows()).toEqual(before);
      expect(sent).toHaveLength(0);
    },
  );
});

describe("招待の取消・再送と別の操作の競合", () => {
  // 状態を読み取った後、招待の更新を実行する直前に、別の操作を一度だけ割り込ませる。
  const interleave = async (
    action: (issued: Awaited<ReturnType<typeof invite>>) => Promise<unknown>,
  ) => {
    const options: Parameters<typeof createTestDb>[0] = {};
    ({ db, sqlite } = createTestDb(options));
    seedTestDb(sqlite);
    const issued = await invite();
    options.beforeQuery = async (query) => {
      if (!query.startsWith('update "invitations"')) return;
      options.beforeQuery = undefined;
      await action(issued);
    };
    return issued;
  };

  const stored = () =>
    sqlite.prepare("SELECT token_hash, accepted_at, revoked_at FROM invitations").get() as {
      token_hash: string;
      accepted_at: string | null;
      revoked_at: string | null;
    };

  const accept = (inviteUrl: string) =>
    acceptInvitation(db, otherUserId, tokenOf(inviteUrl), { now });
  const revoke = (invitationId: string) =>
    revokeInvitation(db, userId, workspaceId, invitationId, { now });
  const resend = (invitationId: string) =>
    resendInvitation(db, userId, workspaceId, invitationId, { mailer, now });

  test("受諾が先に入った取消は422になり、revokedAtが入らない", async () => {
    const issued = await interleave(({ inviteUrl }) => accept(inviteUrl));
    expect(await reasons(revoke(issued.invitation.id))).toEqual(["受諾済みの招待は取り消せません"]);
    expect(stored()).toMatchObject({ revoked_at: null, accepted_at: expect.any(String) });
    expect(memberCount(otherUserId)).toBe(1);
  });

  test("取消が先に入った再送は422になり、URLを返さず、メールも送らない", async () => {
    const issued = await interleave(({ invitation }) => revoke(invitation.id));
    const before = stored().token_hash;
    await expect(resend(issued.invitation.id)).rejects.toMatchObject({
      status: 422,
      details: [{ path: "", message: "取り消された招待は再送できません" }],
    });
    expect(stored().token_hash).toBe(before);
    expect(sent).toHaveLength(1);
  });

  test("受諾が先に入った再送は422になり、トークンを書き換えない", async () => {
    const issued = await interleave(({ inviteUrl }) => accept(inviteUrl));
    const before = stored().token_hash;
    expect(await reasons(resend(issued.invitation.id))).toEqual([
      "既に受諾されている招待は再送できません",
    ]);
    expect(stored().token_hash).toBe(before);
    expect(sent).toHaveLength(1);
  });

  test("別の取消が先に入った取消は成功する（冪等）", async () => {
    // revokedAtは実時計で決まり、外側の取消は割り込みの前に時刻を決めている。
    // 割り込む取消の時刻をずらし、外側の取消による上書きを必ず検出する。
    const first = new Date(now.getTime() + 1000);
    vi.useFakeTimers({ toFake: ["Date"], now });
    try {
      const issued = await interleave(async ({ invitation }) => {
        vi.setSystemTime(first);
        await revoke(invitation.id);
      });
      await revoke(issued.invitation.id);
      expect(stored().revoked_at).toBe(first.toISOString());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("招待の受諾", () => {
  test("受諾の記録に失敗したらMembershipもロールバックする", async () => {
    const options: { failOn?: RegExp } = {};
    const local = createTestDb(options);
    seedTestDb(local.sqlite);
    const issued = await createInvitation(
      local.db,
      userId,
      workspaceId,
      { email: "other@example.com" },
      { mailer, now },
    );
    options.failOn = /update "invitations"/;
    await expect(
      acceptInvitation(local.db, otherUserId, tokenOf(issued.inviteUrl), { now }),
    ).rejects.toThrow();
    expect(
      local.sqlite
        .prepare("SELECT count(*) AS n FROM memberships WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, otherUserId),
    ).toMatchObject({ n: 0 });
    expect(
      (await getInvitationPreview(local.db, otherUserId, tokenOf(issued.inviteUrl), { now }))
        .status,
    ).toBe("pending");
  });

  test.each(["revoke", "resend"])(
    "受諾直前の%sで無効になった招待はメンバーを作らない",
    async (action) => {
      const issued = await invite();
      const batch = db.batch.bind(db);
      const interleaved = vi.spyOn(db, "batch").mockImplementationOnce(async (queries) => {
        if (action === "revoke")
          await revokeInvitation(db, userId, workspaceId, issued.invitation.id, { now });
        else await resendInvitation(db, userId, workspaceId, issued.invitation.id, { mailer, now });
        return batch(queries);
      });
      try {
        await expect(
          acceptInvitation(db, otherUserId, tokenOf(issued.inviteUrl), { now }),
        ).rejects.toMatchObject({ status: action === "revoke" ? 422 : 404 });
        expect(memberCount(otherUserId)).toBe(0);
      } finally {
        interleaved.mockRestore();
      }
    },
  );

  test("同時受諾は片方が再受諾となりMembershipを重複させない", async () => {
    const issued = await invite();
    const token = tokenOf(issued.inviteUrl);
    const batch = db.batch.bind(db);
    const interleaved = vi.spyOn(db, "batch").mockImplementationOnce(async (queries) => {
      await acceptInvitation(db, otherUserId, token, { now });
      return batch(queries);
    });
    try {
      expect(await acceptInvitation(db, otherUserId, token, { now })).toMatchObject({
        alreadyMember: true,
      });
      expect(memberCount(otherUserId)).toBe(1);
    } finally {
      interleaved.mockRestore();
    }
  });

  test("招待先本人が受諾するとメンバーになり、共有メンバーとして一覧に出る", async () => {
    const issued = await invite("other@example.com", userId, { role: "admin" });
    const token = tokenOf(issued.inviteUrl);
    const preview = await getInvitationPreview(db, otherUserId, token, { now });
    parseResponse(GetInvitationPreviewResponse, preview);
    expect(preview).toMatchObject({
      workspaceName: "開発用",
      status: "pending",
      emailMatches: true,
    });

    expect(await acceptInvitation(db, otherUserId, token, { now })).toEqual({
      workspaceId,
      alreadyMember: false,
    });
    const members = await listWorkspaceMembers(db, otherUserId, workspaceId);
    expect(members.find((m) => m.user.id === otherUserId)?.role).toBe("admin");
    expect((await listInvitations(db, userId, workspaceId, { now }))[0]?.status).toBe("accepted");
  });

  test("再受諾してもMembershipは重複せず成功する。別のユーザーは使えない", async () => {
    const issued = await invite();
    const token = tokenOf(issued.inviteUrl);
    await acceptInvitation(db, otherUserId, token, { now });
    expect(await acceptInvitation(db, otherUserId, token, { now })).toEqual({
      workspaceId,
      alreadyMember: true,
    });
    expect(memberCount(otherUserId)).toBe(1);
  });

  test("メールアドレスが一致しないログインでは参加できず、概要でも本人でないと分かる", async () => {
    const issued = await invite("someone@example.com");
    const token = tokenOf(issued.inviteUrl);
    expect(await status(acceptInvitation(db, otherUserId, token, { now }))).toBe(403);
    expect(await status(acceptInvitation(db, userId, token, { now }))).toBe(403);
    expect((await getInvitationPreview(db, otherUserId, token, { now })).emailMatches).toBe(false);
    expect(memberCount(otherUserId)).toBe(0);
  });

  test("期限切れの招待は受諾できず、理由が分かる。再送すれば受諾できる", async () => {
    const issued = await invite();
    const token = tokenOf(issued.inviteUrl);
    expect(await reasons(acceptInvitation(db, otherUserId, token, { now: later }))).toEqual([
      "この招待は有効期限が切れています",
    ]);
    expect((await getInvitationPreview(db, otherUserId, token, { now: later })).status).toBe(
      "expired",
    );

    const resent = await resendInvitation(db, userId, workspaceId, issued.invitation.id, {
      mailer,
      now: later,
    });
    await acceptInvitation(db, otherUserId, tokenOf(resent.inviteUrl), { now: later });
    expect(memberCount(otherUserId)).toBe(1);
  });

  test("存在しないトークンは404", async () => {
    expect(await status(acceptInvitation(db, otherUserId, "x".repeat(43)))).toBe(404);
  });
});

test("メールアドレスが未確認の既存アカウントは、確認が済むまで招待を受諾できない", async () => {
  const { inviteUrl } = await invite();
  const token = tokenOf(inviteUrl);
  const identity = { id: otherUserId, name: "Other", email: "other@example.com" };
  await db
    .insert(authUsers)
    .values({ ...identity, emailVerified: false, createdAt: now, updatedAt: now });
  expect((await getInvitationPreview(db, otherUserId, token, { now })).emailMatches).toBe(false);
  expect(await status(acceptInvitation(db, otherUserId, token, { now }))).toBe(403);
  expect(memberCount(otherUserId)).toBe(0);

  await db.update(authUsers).set({ emailVerified: true });
  expect(await status(acceptInvitation(db, otherUserId, token, { now }))).toBe(200);
  expect(memberCount(otherUserId)).toBe(1);
});
