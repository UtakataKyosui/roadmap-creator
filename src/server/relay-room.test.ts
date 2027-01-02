import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { MembershipRole } from "@roadmapper/api-contract/models";
import { authSessions, authUsers, memberships, workspaces } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import {
  decodeFrame,
  encodeFrame,
  everyone,
  frameKind,
  maxFrameBytes,
  parseNotice,
  type FrameKind,
  type Notice,
} from "@/relay/protocol";
import { uuidv7 } from "./ids";
import { createServerSocket, createTestRoom } from "./testing/relay";
import { createTestDb, otherUserId, seedTestDb } from "./testing/test-db";

const { userId: ownerId, workspaceId } = devFixtures;
const memberId = otherUserId;
const viewerId = "0190a000-0000-7000-8000-0000000000a2";

let failing: boolean;
let beforeQuery: (() => Promise<void>) | undefined;
let db: ReturnType<typeof createTestDb>["db"];
let setup: ReturnType<typeof createTestRoom>;

const setRole = (userId: string, role: MembershipRole) =>
  db
    .update(memberships)
    .set({ role })
    .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)));
const removeMember = (userId: string) =>
  db
    .delete(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  failing = false;
  beforeQuery = undefined;
  const testDb = createTestDb({
    beforeQuery: async () => {
      if (failing) throw new Error("D1の障害");
      await beforeQuery?.();
    },
  });
  ({ db } = testDb);
  seedTestDb(testDb.sqlite);
  testDb.sqlite
    .prepare("INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)")
    .run(viewerId, "閲覧者", "viewer@example.com", "2026-01-01", "2026-01-01");
  for (const [userId, role] of [
    [memberId, "member"],
    [viewerId, "viewer"],
  ] as const) {
    await db.insert(memberships).values({
      id: uuidv7(),
      workspaceId,
      userId,
      role,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    });
  }
  setup = createTestRoom(db, workspaceId);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const connect = async (userId: string, sessionId?: string) => {
  const notices: Notice[] = [];
  const frames: { kind: FrameKind; id: string; text: string }[] = [];
  const socket = createServerSocket((data) => {
    if (typeof data === "string") notices.push(parseNotice(data)!);
    else {
      const { kind, id, payload } = decodeFrame(data)!;
      frames.push({ kind, id, text: new TextDecoder().decode(payload) });
    }
  });
  setup.sockets.push(socket);
  await setup.room.join(socket, { userId, sessionId, format: 1 });
  const welcome = notices.find((notice) => notice.type === "welcome");
  return {
    socket,
    notices,
    frames,
    id: welcome?.self.id ?? "",
    welcome,
    closing: () => notices.find((notice) => notice.type === "closing")?.reason,
    send: (kind: FrameKind, text: string, to = everyone) =>
      setup.room.receive(socket, encodeFrame(kind, to, new TextEncoder().encode(text)).buffer),
  };
};

describe("中継", () => {
  test("参加と退出を知らせ、送り主を付けて他の全員に届ける", async () => {
    const owner = await connect(ownerId);
    const member = await connect(memberId);
    const viewer = await connect(viewerId);
    expect(owner.welcome).toMatchObject({ self: { userId: ownerId, role: "owner" }, peers: [] });
    expect(member.welcome?.peers).toMatchObject([{ id: owner.id, role: "owner" }]);
    expect(owner.notices.slice(1)).toMatchObject([
      { type: "joined", peer: { id: member.id, role: "member" } },
      { type: "joined", peer: { id: viewer.id, role: "viewer" } },
    ]);

    owner.send(frameKind.update, "変更");
    const expected = [{ kind: frameKind.update, id: owner.id, text: "変更" }];
    expect([owner.frames, member.frames, viewer.frames]).toEqual([[], expected, expected]);

    member.send(frameKind.answer, "返事", viewer.id);
    expect(owner.frames).toEqual([]);
    expect(viewer.frames.at(-1)).toEqual({ kind: frameKind.answer, id: member.id, text: "返事" });

    member.socket.close();
    setup.room.leave(member.socket);
    expect(owner.notices.at(-1)).toEqual({ type: "left", id: member.id });
  });

  test("閲覧者からは、問い合わせだけを中継する", async () => {
    const owner = await connect(ownerId);
    const viewer = await connect(viewerId);
    viewer.send(frameKind.update, "変更");
    viewer.send(frameKind.answer, "返事", owner.id);
    viewer.send(frameKind.digest, "要約");
    viewer.send(frameKind.ask, "問い合わせ", owner.id);
    expect(owner.frames).toEqual([{ kind: frameKind.ask, id: viewer.id, text: "問い合わせ" }]);
  });

  test("メンバー以外は参加できず、何も届かない", async () => {
    const owner = await connect(ownerId);
    await removeMember(memberId);
    const outsider = await connect(memberId);
    expect(outsider.closing()).toBe("removed");
    owner.send(frameKind.update, "変更");
    outsider.send(frameKind.update, "割り込み");
    expect([owner.frames, outsider.frames]).toEqual([[], []]);
    expect(owner.notices).toHaveLength(1);
  });

  test("休止で記憶が消えても、つながったまま中継を続ける", async () => {
    const owner = await connect(ownerId);
    const member = await connect(memberId);
    const { sockets } = setup;
    setup = createTestRoom(db, workspaceId);
    setup.sockets.push(...sockets);
    owner.send(frameKind.update, "変更");
    expect(member.frames).toHaveLength(1);
  });

  test("形式に合わない通信と、送りすぎは切る", async () => {
    const text = await connect(ownerId);
    setup.room.receive(text.socket, "こんにちは");
    const unknown = await connect(ownerId);
    setup.room.receive(unknown.socket, new Uint8Array(40).fill(9).buffer);
    const short = await connect(ownerId);
    setup.room.receive(short.socket, new Uint8Array(3).buffer);
    const frequent = await connect(ownerId);
    for (let i = 0; i < 500; i += 1) frequent.send(frameKind.digest, "x");
    const large = await connect(ownerId);
    for (let i = 0; i < 4; i += 1) {
      setup.room.receive(large.socket, new ArrayBuffer(maxFrameBytes));
    }
    for (const closed of [text, unknown, short, frequent, large]) {
      expect(closed.closing()).toBe("limit");
    }
    // 上限は一定の時間ごとに数え直す。
    const steady = await connect(ownerId);
    for (let i = 0; i < 20; i += 1) {
      for (let j = 0; j < 50; j += 1) steady.send(frameKind.digest, "x");
      vi.setSystemTime(Date.now() + 2_500);
    }
    expect(steady.closing()).toBeUndefined();
  });

  test("1人がつなげる数に上限がある", async () => {
    for (let i = 0; i < 20; i += 1) await connect(ownerId);
    expect([setup.room.isFull(ownerId), setup.room.isFull(memberId)]).toEqual([true, false]);
  });
});

describe("接続中の役割の変更", () => {
  test("閲覧者になった人を切り、つなぎ直しても変更を中継しない", async () => {
    const owner = await connect(ownerId);
    const member = await connect(memberId);
    await setRole(memberId, "viewer");
    await setup.room.check();
    expect([member.closing(), owner.closing()]).toEqual(["role_changed", undefined]);
    member.send(frameKind.update, "変更");
    const again = await connect(memberId);
    again.send(frameKind.update, "変更");
    expect(owner.frames).toEqual([]);
  });

  test("外された人とログアウトした人を切り、以後の変更を届けない", async () => {
    const now = new Date();
    await db.insert(authUsers).values({
      id: viewerId,
      name: "閲覧者",
      email: "viewer@example.com",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(authSessions).values({
      id: "session-1",
      userId: viewerId,
      token: "t",
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });
    const owner = await connect(ownerId);
    const member = await connect(memberId);
    const viewer = await connect(viewerId, "session-1");
    expect(viewer.welcome).toBeDefined();
    await removeMember(memberId);
    vi.setSystemTime(now.getTime() + 61_000);
    await setup.room.check();
    expect([member.closing(), viewer.closing()]).toEqual(["removed", "signed_out"]);
    owner.send(frameKind.update, "変更");
    expect([member.frames, viewer.frames]).toEqual([[], []]);
  });

  test("ワークスペースを消すと全員を切る", async () => {
    const all = [await connect(ownerId), await connect(memberId)];
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await setup.room.check();
    expect(all.map(({ closing }) => closing())).toEqual(["removed", "removed"]);
    expect(setup.room.isEmpty()).toBe(true);
  });

  test("参加の確認中に役割が変わっても、古い役割では参加させない", async () => {
    let change: Promise<void> | undefined;
    // 参加の確認が古い役割を読んだ直後に、役割を変えて知らせる。
    let queries = 0;
    beforeQuery = async () => {
      queries += 1;
      if (queries !== 2) return;
      beforeQuery = undefined;
      await setRole(memberId, "viewer");
      change = setup.room.check();
    };
    const member = await connect(memberId);
    await change;
    expect(member.closing()).toBe("role_changed");
  });

  test("役割を確かめられない間は、新しい参加を断り、続きは15分で切る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const owner = await connect(ownerId);
    failing = true;
    expect((await connect(memberId)).closing()).toBe("retry");
    await setup.room.check();
    expect(owner.closing()).toBeUndefined();
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1);
    await setup.room.check();
    expect(owner.closing()).toBe("retry");
  });
});
