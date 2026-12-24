import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { invitations, memberships, tasks } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import { uuidv7 } from "./ids";
import {
  acceptInvitation,
  createInvitation,
  getInvitationPreview,
  resendInvitation,
} from "./invitations";
import { removeWorkspaceMember, updateWorkspaceMember } from "./members";
import { listMyTasks } from "./my-tasks";
import { createTask, updateTask } from "./tasks";
import { createComment, listComments } from "./comments";
import { createTestDb, otherUserId, seedTestDb } from "./testing/test-db";
import type { MembershipRole } from "@roadmapper/api-contract/models";

const { userId: ownerId, workspaceId, roadmapId } = devFixtures;
const adminId = "0190a000-0000-7000-8000-0000000000a1";
const memberId = otherUserId;
const viewerId = "0190a000-0000-7000-8000-0000000000a2";

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];
// 読み取りと書き込みの間に、別の操作を一度だけ割り込ませる。
let interrupt: { before: RegExp; run: () => unknown } | undefined;
const interruptBefore = async (sqls: string[]) => {
  if (!interrupt || !sqls.some((sql) => interrupt?.before.test(sql))) return;
  const { run } = interrupt;
  interrupt = undefined;
  await run();
};

const join = (memberId: string, role: MembershipRole) =>
  sqlite
    .prepare(
      "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    )
    .run(uuidv7(), workspaceId, memberId, role, "2026-01-01", "2026-01-01");

beforeEach(() => {
  interrupt = undefined;
  ({ db, sqlite } = createTestDb({
    beforeQuery: (sql) => interruptBefore([sql]),
    beforeBatch: interruptBefore,
  }));
  seedTestDb(sqlite);
  for (const [id, email] of [
    [adminId, "admin@example.com"],
    [viewerId, "viewer@example.com"],
  ]) {
    sqlite
      .prepare("INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)")
      .run(id, email, email, "2026-01-01", "2026-01-01");
  }
  join(adminId, "admin");
  join(memberId, "member");
  join(viewerId, "viewer");
});

const roles = async () => {
  const rows = await db.select().from(memberships).where(eq(memberships.workspaceId, workspaceId));
  return Object.fromEntries(rows.map((row) => [row.userId, row.role]));
};

const change = (actor: string, target: string, role: MembershipRole, currentRole: MembershipRole) =>
  updateWorkspaceMember(db, actor, workspaceId, target, { role, currentRole });
const remove = (actor: string, target: string) =>
  removeWorkspaceMember(db, actor, workspaceId, target);

describe("役割の変更", () => {
  test("ownerは全員を変更でき、別の人をownerにもできる", async () => {
    await change(ownerId, adminId, "viewer", "admin");
    await change(ownerId, viewerId, "owner", "viewer");
    await change(ownerId, memberId, "admin", "member");
    expect(await roles()).toMatchObject({
      [adminId]: "viewer",
      [viewerId]: "owner",
      [memberId]: "admin",
    });
  });

  test("adminはmemberとviewerの間だけ変更できる", async () => {
    await change(adminId, memberId, "viewer", "member");
    await change(adminId, memberId, "member", "viewer");
    for (const [target, role, current] of [
      [ownerId, "member", "owner"],
      [adminId, "member", "admin"],
      [memberId, "admin", "member"],
      [memberId, "owner", "member"],
    ] as const) {
      await expect(change(adminId, target, role, current)).rejects.toMatchObject({ status: 403 });
    }
    expect(await roles()).toMatchObject({
      [ownerId]: "owner",
      [adminId]: "admin",
      [memberId]: "member",
    });
  });

  test("member・viewerは、自分も他の人も変更できない", async () => {
    for (const actor of [memberId, viewerId]) {
      await expect(change(actor, actor, "admin", "member")).rejects.toMatchObject({ status: 403 });
      await expect(change(actor, adminId, "viewer", "admin")).rejects.toMatchObject({
        status: 403,
      });
    }
  });

  test("期待する現在の役割が違えば409で変更しない", async () => {
    await expect(change(ownerId, memberId, "admin", "viewer")).rejects.toMatchObject({
      status: 409,
    });
    expect((await roles())[memberId]).toBe("member");
  });

  const setRole = (id: string, role: MembershipRole) =>
    sqlite
      .prepare("UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?")
      .run(role, workspaceId, id);

  // 対象の読み取り（usersとの結合）の直前に割り込み、確認と書き込みの間の変化を作る。
  test.each([
    { case: "操作する人が権限を失ったら403", id: adminId, role: "viewer", status: 403 },
    { case: "対象の役割が変わったら409", id: memberId, role: "viewer", status: 409 },
  ] as const)("確認の後に$case", async ({ id, role, status }) => {
    interrupt = { before: /inner join "users"/, run: () => setRole(id, role) };
    await expect(change(adminId, memberId, "viewer", "member")).rejects.toMatchObject({ status });
  });

  test("最後のownerは降格できない。他にownerがいれば自分を降格できる", async () => {
    await expect(change(ownerId, ownerId, "admin", "owner")).rejects.toMatchObject({
      status: 422,
    });
    await change(ownerId, adminId, "owner", "admin");
    await change(ownerId, ownerId, "member", "owner");
    expect(await roles()).toMatchObject({ [ownerId]: "member", [adminId]: "owner" });
  });

  test("互いに降格する操作が同時でも、ownerは0人にならない", async () => {
    await change(ownerId, adminId, "owner", "admin");
    const results = await Promise.allSettled([
      change(ownerId, adminId, "member", "owner"),
      change(adminId, ownerId, "member", "owner"),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(Object.values(await roles()).filter((role) => role === "owner")).toHaveLength(1);
  });

  test("owner・adminでなくなった人の招待中の招待は取り消す", async () => {
    await createInvitation(db, adminId, workspaceId, { email: "alt@example.com", role: "admin" });
    await createInvitation(db, ownerId, workspaceId, { email: "kept@example.com" });
    await change(ownerId, adminId, "member", "admin");
    const rows = await db.select().from(invitations);
    expect(Object.fromEntries(rows.map((row) => [row.email, row.revokedAt !== null]))).toEqual({
      "alt@example.com": true,
      "kept@example.com": false,
    });
  });
});

describe("メンバーの削除と退会", () => {
  test("ownerは全員、adminはmember・viewerだけを削除できる", async () => {
    for (const target of [ownerId, adminId]) {
      await expect(remove(memberId, target)).rejects.toMatchObject({ status: 403 });
    }
    await expect(remove(adminId, ownerId)).rejects.toMatchObject({ status: 403 });
    await remove(adminId, viewerId);
    await remove(adminId, memberId);
    await remove(ownerId, adminId);
    expect(await roles()).toEqual({ [ownerId]: "owner" });
    await expect(remove(ownerId, adminId)).rejects.toMatchObject({ status: 404 });
  });

  test("誰でも退会できるが、最後のownerは退会できない", async () => {
    await remove(viewerId, viewerId);
    await remove(memberId, memberId);
    await remove(adminId, adminId);
    await expect(remove(ownerId, ownerId)).rejects.toMatchObject({ status: 422 });
    expect(await roles()).toEqual({ [ownerId]: "owner" });
  });

  test("ownerが同時に退会しても、0人にならない", async () => {
    await change(ownerId, adminId, "owner", "admin");
    const results = await Promise.allSettled([remove(ownerId, ownerId), remove(adminId, adminId)]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(Object.values(await roles()).filter((role) => role === "owner")).toHaveLength(1);
  });

  test("削除後は操作できず、担当は未担当に戻り、学習メモは残る", async () => {
    const task = await createTask(db, memberId, workspaceId, roadmapId, {
      title: "担当",
      status: "todo",
      priority: "medium",
      assigneeId: memberId,
    });
    const path = { workspaceId, roadmapId, taskId: task.id };
    await createComment(db, memberId, path, { body: "残すメモ" });

    await remove(ownerId, memberId);

    const [row] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(row).toMatchObject({ assigneeId: null, createdBy: memberId, version: 2 });
    expect(await listComments(db, ownerId, path)).toMatchObject([
      { body: "残すメモ", authorId: memberId },
    ]);
    await expect(listComments(db, memberId, path)).rejects.toMatchObject({ status: 403 });
    const mine = await listMyTasks(db, memberId, new URLSearchParams({ today: "2026-01-01" }));
    expect(mine.items).toEqual([]);
    // 削除前に開いた編集画面の保存は、競合になり担当を戻さない。
    await expect(
      updateTask(db, ownerId, workspaceId, roadmapId, task.id, { version: 1, title: "古い内容" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  test("担当の確認の後に削除された場合は、検証エラーにする", async () => {
    const task = await createTask(db, ownerId, workspaceId, roadmapId, {
      title: "担当なし",
      status: "todo",
      priority: "medium",
    });
    interrupt = { before: /^update "tasks"/, run: () => remove(ownerId, memberId) };
    await expect(
      updateTask(db, ownerId, workspaceId, roadmapId, task.id, {
        version: 1,
        assigneeId: memberId,
      }),
    ).rejects.toMatchObject({ status: 422, details: [{ path: "/assigneeId" }] });
  });

  test("削除した人が出した招待と、その人宛ての招待は取り消す", async () => {
    await createInvitation(db, adminId, workspaceId, { email: "alt@example.com", role: "admin" });
    await createInvitation(db, ownerId, workspaceId, { email: "kept@example.com" });
    await remove(ownerId, adminId);
    const rows = await db.select().from(invitations);
    expect(Object.fromEntries(rows.map((row) => [row.email, row.revokedAt !== null]))).toEqual({
      "alt@example.com": true,
      "kept@example.com": false,
    });
  });

  test("受諾した招待を使い直しても、削除後は戻れない", async () => {
    await remove(ownerId, memberId);
    const { inviteUrl } = await createInvitation(db, ownerId, workspaceId, {
      email: "other@example.com",
      role: "viewer",
    });
    const token = inviteUrl.split("/").at(-1)!;
    await acceptInvitation(db, memberId, token);
    expect((await roles())[memberId]).toBe("viewer");
    await remove(ownerId, memberId);
    await expect(acceptInvitation(db, memberId, token)).rejects.toMatchObject({ status: 422 });
    expect(await getInvitationPreview(db, memberId, token)).toMatchObject({
      status: "accepted",
      isMember: false,
    });
    const rows = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, memberId)));
    expect(rows).toEqual([]);
  });
});

describe("確認の後に権限を失った人の招待", () => {
  const loseAccess = {
    降格: () => change(ownerId, adminId, "member", "admin"),
    削除: () => remove(ownerId, adminId),
  };
  const cases = Object.keys(loseAccess) as (keyof typeof loseAccess)[];
  const pending = () =>
    db
      .select()
      .from(invitations)
      .where(sql`${invitations.revokedAt} is null`);

  test.each(cases)("作成の直前に%sされたら、招待を残さない", async (kind) => {
    const batch = db.batch.bind(db);
    const interleaved = vi.spyOn(db, "batch").mockImplementationOnce(async (queries) => {
      interleaved.mockRestore();
      await loseAccess[kind]();
      return batch(queries);
    });
    await expect(
      createInvitation(db, adminId, workspaceId, { email: "alt@example.com", role: "admin" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(await pending()).toEqual([]);
  });

  test.each(cases)("再送の直前に%sされたら、新しいURLを発行しない", async (kind) => {
    const { invitation } = await createInvitation(db, ownerId, workspaceId, {
      email: "alt@example.com",
    });
    const before = await pending();
    interrupt = { before: /^update "invitations" set "token_hash"/i, run: loseAccess[kind] };
    await expect(resendInvitation(db, adminId, workspaceId, invitation.id)).rejects.toMatchObject({
      status: 403,
    });
    expect(interrupt).toBeUndefined();
    expect(await pending()).toEqual(before);
  });
});
