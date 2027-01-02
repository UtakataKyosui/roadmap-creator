import { Effect } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import * as Y from "yjs";
import type { MembershipRole } from "@roadmapper/api-contract/models";
import { createRoadmap, updateRoadmap } from "@roadmapper/domain/document/edit";
import { DOCUMENT_FORMAT, isUninitialized } from "@roadmapper/domain/document/format";
import {
  createDocument,
  memberId,
  owner,
  ownerId,
  read,
  viewerId,
  workspaceId,
} from "@roadmapper/domain/document/testing";
import { memberships } from "../../db/schema";
import { createServerSocket, createTestRoom } from "@/server/testing/relay";
import { createTestDb } from "@/server/testing/test-db";
import { openDeviceStore } from "./device-store";
import { createDocumentSync } from "./document-sync";
import { createMemberSync } from "./member-sync";
import {
  advance,
  createFakeDrive,
  fakeClient,
  finish,
  switchDevice,
  until,
  useTestClock,
} from "./testing";

// 実際の中継の処理と、テスト用のDBにつなぐ。WebSocketだけを模擬にする。

const target = { kind: "workspace", id: workspaceId } as const;

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];
let relay: ReturnType<typeof createTestRoom>;
let online: boolean;
let signedIn: boolean;
let attempts: number;
/** 次に開く画面が扱う文書の形式。 */
let format: number;
/** 中継から画面へ届いた通信の数。 */
let delivered: number;
let clients: FakeWebSocket[];
let opened: { close: () => void }[];

class FakeWebSocket {
  static readonly OPEN = 1;
  readyState = 0;
  binaryType = "blob";
  onopen: unknown = null;
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: unknown = null;
  /** 切れているのに、どちらにも知らされない状態。 */
  silent = false;
  readonly server = createServerSocket(
    (data) => this.later(() => this.deliver(data)),
    () => this.later(() => this.end()),
  );

  private readonly format = format;

  constructor(readonly url: URL) {
    attempts += 1;
    clients.push(this);
    setTimeout(() => void this.connect(), 10);
  }
  private later(run: () => void) {
    setTimeout(() => {
      if (!this.silent) run();
    }, 10);
  }
  private async connect() {
    if (!online) return this.end();
    this.readyState = 1;
    // 入口は、つないですぐ理由を知らせて閉じる。
    if (!signedIn) return this.deliver(JSON.stringify({ type: "closing", reason: "signed_out" }));
    relay.sockets.push(this.server);
    await relay.room.join(this.server, {
      userId: this.url.searchParams.get("user")!,
      format: this.format,
      sessionId: undefined,
    });
  }
  private deliver(data: string | ArrayBuffer) {
    if (this.readyState !== 1) return;
    delivered += 1;
    this.onmessage?.({ data });
  }
  end() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    relay.room.leave(this.server);
    this.server.readyState = 3;
    this.onclose?.();
  }
  send(data: string | Uint8Array<ArrayBuffer>) {
    if (typeof data === "string") return this.later(() => this.deliver("pong"));
    const copy = data.slice().buffer;
    this.later(() => relay.room.receive(this.server, copy));
  }
  close() {
    if (!this.silent) this.end();
  }
}

const setRole = (userId: string, role: MembershipRole) =>
  db
    .update(memberships)
    .set({ role })
    .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)));

const now = "2026-01-01T00:00:00.000Z";
beforeEach(() => {
  useTestClock();
  ({ db, sqlite } = createTestDb());
  sqlite
    .prepare("INSERT INTO workspaces (id,name,created_at,updated_at) VALUES (?,?,?,?)")
    .run(workspaceId, "W", now, now);
  for (const [id, role] of [
    [ownerId, "owner"],
    [memberId, "member"],
    [viewerId, "viewer"],
  ] as const) {
    sqlite
      .prepare("INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)")
      .run(id, role, `${role}@example.com`, now, now);
    sqlite
      .prepare(
        "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      )
      .run(crypto.randomUUID(), workspaceId, id, role, now, now);
  }
  relay = createTestRoom(db, workspaceId);
  online = true;
  signedIn = true;
  attempts = 0;
  format = DOCUMENT_FORMAT;
  delivered = 0;
  clients = [];
  opened = [];
  vi.stubGlobal("window", { location: { href: "https://app.example.com/w/1" } });
  vi.stubGlobal("WebSocket", FakeWebSocket);
});
afterEach(() => {
  for (const each of opened) each.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** 1台の端末で開く。deviceとdriveを渡すと、前の内容を引き継ぐ。 */
const open = async (
  userId: string,
  {
    initial,
    device = new IDBFactory(),
    drive = createFakeDrive(),
  }: { initial?: Y.Doc; device?: IDBFactory; drive?: ReturnType<typeof createFakeDrive> } = {},
) => {
  switchDevice(device);
  const client = fakeClient(drive);
  const store = await finish(Effect.runPromise(openDeviceStore(userId)));
  const sync = createDocumentSync({
    target,
    initial,
    client,
    store,
    folder: client.ensureFolder("Roadmapper"),
    exclusive: (_, run) => run(),
  });
  const member = createMemberSync({ sync, userId, store });
  const close = () => {
    member.close();
    sync.close();
  };
  opened.push({ close });
  await finish(sync.ready);
  return {
    doc: sync.doc,
    sync,
    member,
    store,
    device,
    drive,
    close,
    socket: () => clients.at(-1)!,
  };
};

const names = (doc: Y.Doc) =>
  isUninitialized(doc)
    ? []
    : read(doc)
        .roadmaps.map(({ name }) => name)
        .sort();
const isShared = ({ member }: { member: { getStatus: () => { unshared: boolean } } }) =>
  !member.getStatus().unshared;
const same = (...docs: Y.Doc[]) => {
  const states = docs.map((doc) => Y.encodeSnapshot(Y.snapshot(doc)).toString());
  return states.every((state) => state === states[0]);
};

describe("メンバーとの同期", () => {
  test("1人で編集している間は未共有で、後から開いた人に自動で届くと共有済みになる", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    createRoadmap(doc, owner, projectId, { name: "1人で" });
    await advance(10_000);
    expect(a.member.getStatus()).toMatchObject({
      connection: "connected",
      unshared: true,
      editorsOnline: 0,
    });

    const b = await open(memberId);
    expect(b.sync.getStatus().empty).toBe(true);
    await until(() => names(b.doc).includes("1人で") && isShared(a) && isShared(b));
    expect(b.sync.getStatus().empty).toBe(false);
    expect(a.member.getStatus().editorsOnline).toBe(1);

    // 届いた内容は、それぞれの端末とDriveに保存される。
    await until(() => !a.sync.getStatus().unsaved && !b.sync.getStatus().unsaved);
    b.close();
    online = false;
    const again = await open(memberId, { device: new IDBFactory(), drive: b.drive });
    await until(() => !again.sync.getStatus().empty);
    expect(names(again.doc)).toEqual(["1人で"]);
  });

  test("開いている間の編集は、すぐに相手へ届く", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const b = await open(memberId);
    await until(() => same(a.doc, b.doc) && isShared(a) && isShared(b));
    const roadmapId = createRoadmap(doc, owner, projectId, { name: "新しい" });
    expect(isShared(a)).toBe(false);
    await advance(500);
    expect(names(b.doc)).toEqual(["新しい"]);
    // 相手から届いただけの変更は、相手が持っている。
    expect(isShared(b)).toBe(true);
    await until(() => isShared(a));

    updateRoadmap(b.doc, owner, roadmapId, { name: "相手が変えた" });
    await until(() => names(a.doc).includes("相手が変えた") && isShared(b));
  });

  test("3人が別々に切れて編集しても、つながると同じ内容に揃い、通信が止まる", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const b = await open(memberId);
    const c = await open(ownerId);
    await until(() => same(a.doc, b.doc, c.doc));
    online = false;
    for (const client of clients) client.end();
    for (const [index, each] of [a, b, c].entries()) {
      createRoadmap(each.doc, owner, projectId, { name: `切断中${index}` });
    }
    await advance(5_000);
    expect(a.member.getStatus().connection).not.toBe("connected");
    expect(names(a.doc)).toEqual(["切断中0"]);
    online = true;
    await until(() => same(a.doc, b.doc, c.doc) && [a, b, c].every(isShared));
    expect(names(a.doc)).toEqual(["切断中0", "切断中1", "切断中2"]);
    await advance(5_000);
    const before = delivered;
    await advance(20_000);
    expect(delivered - before).toBeLessThanOrEqual(3); // 切れていないかの確認だけ
  });

  test("自分の別の端末に届いただけでは、共有済みにしない", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const phone = await open(ownerId);
    const viewer = await open(viewerId);
    createRoadmap(doc, owner, projectId, { name: "自分だけ" });
    await until(() => same(a.doc, phone.doc, viewer.doc));
    await advance(5_000);
    expect([isShared(a), isShared(phone)]).toEqual([false, false]);
    expect(a.member.getStatus().editorsOnline).toBe(0);
  });

  test("共有済みかは、開き直しても覚えている", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const b = await open(memberId);
    await until(() => same(a.doc, b.doc) && isShared(a) && isShared(b));
    await finish(a.sync.flushToDevice());
    a.close();
    b.close();
    await advance(1_000);

    const again = await open(ownerId, { device: a.device, drive: a.drive });
    await advance(3_000);
    expect(isShared(again)).toBe(true);
    createRoadmap(again.doc, owner, projectId, { name: "その後" });
    await finish(again.sync.flushToDevice());
    again.close();
    const last = await open(ownerId, { device: a.device, drive: a.drive });
    await until(() => last.member.getStatus().connection === "connected");
    expect(isShared(last)).toBe(false);
  });

  test("閲覧者の手元の変更は誰にも届かず、閲覧者だけからは内容を受け取らない", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const viewer = await open(viewerId);
    await until(() => same(a.doc, viewer.doc));
    createRoadmap(viewer.doc, owner, projectId, { name: "閲覧者の変更" });
    await advance(10_000);
    expect(names(a.doc)).toEqual([]);
    a.close();
    const newcomer = await open(memberId);
    await advance(10_000);
    expect(newcomer.sync.getStatus().empty).toBe(true);
    expect(newcomer.member.getStatus()).toMatchObject({
      connection: "connected",
      editorsOnline: 0,
    });
  });

  test("接続中に閲覧者になると、つなぎ直して受信だけを続ける", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const b = await open(memberId);
    await until(() => same(a.doc, b.doc));
    await setRole(memberId, "viewer");
    await finish(relay.room.check());
    createRoadmap(b.doc, owner, projectId, { name: "降格の後" });
    createRoadmap(a.doc, owner, projectId, { name: "続き" });
    await until(() => names(b.doc).includes("続き"));
    await advance(5_000);
    expect(names(a.doc)).toEqual(["続き"]);
    expect(a.member.getStatus().editorsOnline).toBe(0);
  });

  test("外されると接続をやめ、つなぎ直さない", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const b = await open(memberId);
    await until(() => same(a.doc, b.doc));
    await db.delete(memberships).where(eq(memberships.userId, memberId));
    await finish(relay.room.check());
    await until(() => b.member.getStatus().connection === "removed");
    const before = attempts;
    createRoadmap(doc, owner, projectId, { name: "その後" });
    b.member.reconnect();
    await advance(120_000);
    expect([attempts, names(b.doc)]).toEqual([before, []]);
  });

  test("切れたことが知らされなくても気づき、途中の変更も揃える", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const b = await open(memberId);
    await until(() => same(a.doc, b.doc) && isShared(a));
    b.socket().silent = true;
    createRoadmap(doc, owner, projectId, { name: "届かない" });
    await advance(5_000);
    expect([names(b.doc), isShared(a)]).toEqual([[], false]);
    await until(() => names(b.doc).includes("届かない") && isShared(a));
  });

  test("つながらない間は、間隔を延ばして試し、戻った知らせですぐ試す", async () => {
    online = false;
    const a = await open(ownerId, { initial: createDocument().doc });
    await advance(60_000);
    expect(attempts).toBeGreaterThan(4);
    expect(attempts).toBeLessThan(12);
    online = true;
    a.member.reconnect();
    await advance(500);
    expect(a.member.getStatus().connection).toBe("connected");
  });

  test("別のワークスペースの内容と、形式の違う画面とは混ぜない", async () => {
    const other = new Y.Doc();
    Object.entries({ format: 1, kind: "workspace", id: "別" }).forEach(([key, value]) =>
      other.getMap("meta").set(key, value),
    );
    const a = await open(ownerId, { initial: other });
    const b = await open(memberId);
    await advance(10_000);
    expect(b.sync.getStatus().empty).toBe(true);
    a.close();

    const { doc } = createDocument();
    format = DOCUMENT_FORMAT + 1;
    await open(ownerId, { initial: doc });
    await advance(10_000);
    expect(b.sync.getStatus().empty).toBe(true);
    expect(b.member.getStatus().editorsOnline).toBe(0);
  });

  test("中継した内容は、サーバーのDB、接続に残す値、ログに残らない", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const secret = "秘密の計画SECRET";
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const b = await open(memberId);
    createRoadmap(doc, owner, projectId, { name: secret });
    await until(() => names(b.doc).includes(secret));
    await setRole(memberId, "viewer");
    await finish(relay.room.check());

    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
    }[];
    const stored = JSON.stringify([
      tables.map(({ name }) => sqlite.prepare(`SELECT * FROM "${name}"`).all()),
      relay.sockets.map((socket) => socket.deserializeAttachment()),
      logs.map((log) => log.mock.calls),
    ]);
    expect(stored).toContain(ownerId);
    expect(stored).not.toContain("SECRET");
    expect(a.sync.getStatus().problem).toBeUndefined();
  });
});

describe("共有の記録を読むまで", () => {
  test("共有済みと示さず、記録があれば読んだ後に共有済みにする", async () => {
    const drive = createFakeDrive();
    const device = new IDBFactory();
    const { doc } = createDocument();
    const first = await open(ownerId, { initial: doc, device, drive });
    await finish(
      Effect.runPromise(
        first.store.setShared(workspaceId, new Uint8Array(Y.encodeSnapshot(Y.snapshot(doc)))),
      ),
    );
    await finish(first.sync.flushToDevice());
    first.close();

    // 中継につながらないので、共有済みかは記録だけで決まる。
    online = false;
    switchDevice(device);
    const store = await finish(Effect.runPromise(openDeviceStore(ownerId)));
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const client = fakeClient(drive);
    const sync = createDocumentSync({
      target,
      client,
      store,
      folder: client.ensureFolder("Roadmapper"),
      exclusive: (_, run) => run(),
    });
    const member = createMemberSync({
      sync,
      userId: ownerId,
      store: {
        ...store,
        getShared: (id) => Effect.promise(() => gate).pipe(Effect.andThen(store.getShared(id))),
      },
    });
    opened.push({
      close: () => {
        member.close();
        sync.close();
      },
    });
    await finish(sync.ready);
    await advance(1_000);
    expect(member.getStatus().unshared).toBe(true);
    release();
    await until(() => !member.getStatus().unshared);
  });
});

describe("つなぎ直し", () => {
  test("ログインが切れたら繰り返さず、ログインした後に確かめ直すと、共有を再開する", async () => {
    const { doc, projectId } = createDocument();
    const a = await open(ownerId, { initial: doc });
    const b = await open(memberId);
    await until(() => same(a.doc, b.doc));
    signedIn = false;
    a.member.restart();
    const connection = () => a.member.getStatus().connection;
    await until(() => connection() === "signed_out");
    createRoadmap(doc, owner, projectId, { name: "切れた後" });
    const before = attempts;
    await advance(120_000);
    expect(attempts).toBe(before);

    // まだログインしていなければ、確かめる間も表示を変えず、繰り返さない。
    const shown = new Set<string>();
    a.member.subscribe(() => shown.add(connection()));
    a.member.reconnect();
    await advance(120_000);
    expect(attempts).toBe(before + 1);
    expect([...shown].filter((state) => state !== "signed_out")).toEqual([]);

    signedIn = true;
    a.member.reconnect();
    await until(() => connection() === "connected" && names(b.doc).includes("切れた後"));
  });

  test("いまの接続を切り、改めてつなぐ", async () => {
    const first = await open(ownerId, { initial: createDocument().doc });
    await until(() => first.member.getStatus().connection === "connected");
    const socket = first.socket();
    first.member.restart();
    expect(socket.readyState).toBe(3);
    await until(() => first.socket() !== socket);
    await until(() => first.member.getStatus().connection === "connected");
  });
});
