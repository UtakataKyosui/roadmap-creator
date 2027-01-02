import { Effect, Result } from "effect";
import { IDBDatabase, IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { encodeStateAsUpdate, type Doc } from "yjs";
import { authClient } from "@/api/auth-client";
import { createRoadmap } from "@roadmapper/domain/document/edit";
import { createPersonalDocument } from "@roadmapper/domain/document/format";
import { markNotificationRead } from "@roadmapper/domain/document/notifications";
import { createDocument, owner, read, workspaceId } from "@roadmapper/domain/document/testing";
import { createAccessTokenSource } from "./access-token";
import { openDeviceStore } from "./device-store";
import { createDocumentSync, type DocumentTarget } from "./document-sync";
import { forgetDriveSession, openDriveSession } from "./drive-session";
import {
  areUnsavedChangesKept,
  countUnsavedDocuments,
  disconnectAndClear,
  signOutAndClear,
} from "./sign-out";
import {
  advance,
  createFakeDrive,
  fakeClient,
  finish,
  switchDevice,
  until,
  useTestClock,
} from "./testing";

vi.mock("better-auth/react", () => ({ createAuthClient: () => ({ signOut: vi.fn() }) }));

const userId = "0190a000-0000-7000-8000-000000000011";
const otherUserId = "0190a000-0000-7000-8000-000000000012";
const target = { kind: "workspace", id: workspaceId } as const;

let drive: ReturnType<typeof createFakeDrive>;
let signedIn: string | undefined;
let connected: boolean;
/** サーバーで連携が解除されている。 */
let revoked: boolean;
let tokenRequests: number;
let disconnects: number;
/** 解除の応答を待つ間に起きること。 */
let whileDisconnecting: () => Promise<void>;
let page: EventTarget;

beforeEach(() => {
  useTestClock();
  switchDevice();
  drive = createFakeDrive();
  signedIn = userId;
  connected = true;
  revoked = false;
  tokenRequests = 0;
  disconnects = 0;
  whileDisconnecting = async () => {};
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: { href: "https://app.example.com/" } }),
  );
  vi.stubGlobal("document", page);
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (!connected) throw new TypeError("断");
    if (input === "/api/me/drive-connection") {
      disconnects += 1;
      await whileDisconnecting();
      return new Response(null, { status: 204 });
    }
    if (input !== "/api/me/drive-connection/access-token") return drive.fetch(input, init);
    tokenRequests += 1;
    if (revoked) {
      return Response.json({ code: "drive_not_connected", message: "未連携" }, { status: 409 });
    }
    return signedIn
      ? Response.json({ userId: signedIn, accessToken: "token-1", expiresIn: 3599 })
      : Response.json({ code: "unauthorized", message: "未ログイン" }, { status: 401 });
  });
  vi.mocked(authClient.signOut)
    .mockClear()
    .mockResolvedValue({ data: { success: true }, error: null });
});
afterEach(async () => {
  const session = await finish(openDriveSession(userId));
  await finish(session.close());
  forgetDriveSession();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const openSaved = async () => {
  const session = await finish(openDriveSession(userId));
  const { doc, projectId } = createDocument();
  const sync = session.open(target, { initial: doc });
  await until(() => sync.getStatus().loaded && !sync.getStatus().unsaved);
  return { session, sync, add: (name: string) => createRoadmap(doc, owner, projectId, { name }) };
};
/** 端末を開き直し、残っている内容だけを読む。 */
const reopen = async (user = userId) => {
  forgetDriveSession();
  connected = false;
  const session = await finish(openDriveSession(user));
  const sync = session.open(target);
  await finish(sync.ready);
  return sync;
};

describe("保存先", () => {
  test("許可は複数の文書で使い回し、フォルダーは1つだけ作る", async () => {
    const { session } = await openSaved();
    const personal = session.open({ kind: "personal", id: userId });
    await until(() => personal.getStatus().loaded && !personal.getStatus().syncing);
    expect(tokenRequests).toBe(1);
    expect([...drive.files.values()].filter(({ title }) => title === "Roadmapper")).toHaveLength(1);
  });

  test("画面に戻ると、別の端末の変更を取り込む", async () => {
    const { sync } = await openSaved();
    const before = drive.requests.length;
    page.dispatchEvent(new Event("visibilitychange"));
    await until(() => drive.requests.length > before && !sync.getStatus().syncing);
  });

  test("別のタブで別の人に替わったら、その人のDriveには書かない", async () => {
    const session = await finish(openDriveSession(userId));
    signedIn = otherUserId;
    const sync = session.open(target, { initial: createDocument().doc });
    await until(() => sync.getStatus().problem === "signed_out");
    expect(drive.requests).toEqual([]);
    expect(sync.getStatus()).toMatchObject({ unsaved: true, device: "saved" });
  });

  test("ログインが切れたら、再連携ではなくログインの問題として示す", async () => {
    const session = await finish(openDriveSession(userId));
    signedIn = undefined;
    const sync = session.open(target, { initial: createDocument().doc });
    await until(() => sync.getStatus().problem === "signed_out");
  });

  test("別の利用者には、端末に残った内容を見せない", async () => {
    const { add } = await openSaved();
    add("前の人");
    const sync = await reopen(otherUserId);
    expect(sync.getStatus().empty).toBe(true);
  });
});

describe("ログアウト", () => {
  test("保存済みなら確認は要らず、端末の内容が消える", async () => {
    await openSaved();
    expect(await finish(countUnsavedDocuments(userId))).toBe(0);
    await finish(signOutAndClear(userId, 0));
    expect((await reopen()).getStatus().empty).toBe(true);
  });

  test("直前の変更は、保存を済ませてから数える", async () => {
    const { add } = await openSaved();
    add("直前");
    // 待つ上限に先に達しないよう、模擬の時計は進めない。
    expect(await countUnsavedDocuments(userId)).toBe(0);
  });

  test("未保存の文書を、開いていないものも含めて数える", async () => {
    const { session, sync, add } = await openSaved();
    connected = false;
    add("未保存");
    expect(await finish(countUnsavedDocuments(userId))).toBe(1);
    await finish(sync.flushToDevice());
    await finish(session.close());
    forgetDriveSession();
    expect(await finish(countUnsavedDocuments(userId))).toBe(1);
  });

  test("ログアウトに失敗したら、端末の内容を消さず保存も続ける", async () => {
    const { sync, add } = await openSaved();
    vi.mocked(authClient.signOut).mockRejectedValue(new TypeError("断"));
    await expect(finish(signOutAndClear(userId, 0))).rejects.toThrow("断");
    add("続き");
    await until(() => !sync.getStatus().unsaved);
    await finish(sync.flushToDevice());
    await finish((await finish(openDriveSession(userId))).close());
    expect(read((await reopen()).doc).roadmaps.map(({ name }) => name)).toEqual(["続き"]);
  });

  test("ログアウトした後は、短期の許可を使わない", async () => {
    const { add } = await openSaved();
    await finish(signOutAndClear(userId, 0));
    const before = drive.requests.length;
    add("ログアウト後");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(drive.requests.length).toBe(before);
    signedIn = undefined;
    const sync = (await finish(openDriveSession(userId))).open(target);
    await until(() => sync.getStatus().problem === "signed_out");
  });

  test("IndexedDBを使えない端末でも、ログアウトできる", async () => {
    vi.stubGlobal("indexedDB", undefined);
    expect(await finish(countUnsavedDocuments(userId))).toBe(0);
    await finish(signOutAndClear(userId, 0));
    expect(authClient.signOut).toHaveBeenCalled();
    switchDevice();
  });

  test("IndexedDBの利用を禁じられていても、ログアウトできる", async () => {
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("禁止", "SecurityError");
    });
    expect(await finish(countUnsavedDocuments(userId))).toBe(0);
    await finish(signOutAndClear(userId, 0));
    expect(authClient.signOut).toHaveBeenCalled();
    switchDevice();
  });

  test("一時的に開けなければ、ログアウトも解除もせず、開ければ未保存を数える", async () => {
    const { session, sync, add } = await openSaved();
    connected = false;
    add("未保存");
    await finish(sync.flushToDevice());
    await finish(session.close());
    forgetDriveSession();
    connected = true;
    const open = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("一時的な失敗", "UnknownError");
    });

    const failure = { _tag: "DeviceStoreError", cause: { name: "UnknownError" } };
    await expect(finish(countUnsavedDocuments(userId))).rejects.toMatchObject(failure);
    await expect(finish(signOutAndClear(userId, 0))).rejects.toMatchObject(failure);
    await expect(finish(disconnectAndClear(userId, 0))).rejects.toMatchObject(failure);
    expect(authClient.signOut).not.toHaveBeenCalled();
    expect(disconnects).toBe(0);

    open.mockRestore();
    connected = false;
    expect(await finish(countUnsavedDocuments(userId))).toBe(1);
    await finish(signOutAndClear(userId, 1));
    expect(authClient.signOut).toHaveBeenCalledOnce();
  });
});

describe("連携の解除", () => {
  test("ログアウトせずに端末の内容を消し、Driveのファイルは残す", async () => {
    await openSaved();
    const files = drive.files.size;
    await finish(disconnectAndClear(userId, 0));
    expect(disconnects).toBe(1);
    expect(authClient.signOut).not.toHaveBeenCalled();
    expect(drive.files.size).toBe(files);
    expect((await reopen()).getStatus().empty).toBe(true);
  });

  test("解除に失敗したら、端末の内容を消さない", async () => {
    await openSaved();
    connected = false;
    await expect(finish(disconnectAndClear(userId, 0))).rejects.toThrow();
    await finish((await finish(openDriveSession(userId))).close());
    expect((await reopen()).getStatus().empty).toBe(false);
  });
});

describe("確認した後に増えた未保存の変更", () => {
  test.each([
    ["ログアウト", signOutAndClear],
    ["連携の解除", disconnectAndClear],
  ])("%s: 何も消さずに、いまの数を返す", async (_name, leave) => {
    const { add, sync } = await openSaved();
    expect(await finish(countUnsavedDocuments(userId))).toBe(0);
    connected = false;
    add("確認の後");
    await expect(finish(leave(userId, 0))).rejects.toMatchObject({
      _tag: "UnsavedChangesError",
      count: 1,
    });
    expect(authClient.signOut).not.toHaveBeenCalled();
    expect(disconnects).toBe(0);
    connected = true;
    await finish(sync.sync());
    expect(sync.getStatus()).toMatchObject({ unsaved: false, device: "saved" });
  });
});

describe("応答を待つ間に増えた未保存の変更", () => {
  /** 別のタブが、変更を端末だけに保存して閉じる。 */
  const editInOtherTab = async () => {
    const store = await Effect.runPromise(openDeviceStore(userId));
    const key = (await Effect.runPromise(store.documents))[0]!;
    const { doc, projectId } = createDocument();
    createRoadmap(doc, owner, projectId, { name: "別のタブ" });
    await Effect.runPromise(store.append(key, new Uint8Array(encodeStateAsUpdate(doc))));
    store.close();
  };
  const leaves = [
    ["ログアウト", signOutAndClear],
    ["連携の解除", disconnectAndClear],
  ] as const;
  const during = (run: () => Promise<void>) => {
    whileDisconnecting = run;
    vi.mocked(authClient.signOut).mockImplementation(async () => {
      await run();
      return { data: { success: true }, error: null };
    });
  };
  const kept = { _tag: "UnsavedChangesError", count: 1, left: true, kept: true };
  const leavingPage = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  test.each(leaves)(
    "%s: 端末にも保存できなければ、残っていないと知らせ、ページの移動を止める",
    async (_name, leave) => {
      const { add, sync } = await openSaved();
      expect(leavingPage()).toBe(false);
      // 容量不足などで、端末への読み書きがすべて失敗する。
      const transaction = vi.spyOn(IDBDatabase.prototype, "transaction");
      during(async () => {
        revoked = true;
        transaction.mockImplementation(() => {
          throw new DOMException("容量不足", "QuotaExceededError");
        });
        add("応答待ち");
      });
      await expect(finish(leave(userId, 0))).rejects.toMatchObject({ ...kept, kept: false });
      expect(await finish(areUnsavedChangesKept(userId))).toBe(false);
      expect(leavingPage()).toBe(true);

      // 端末に書けるようになり、別のタブで許可を得てから、もう一度保存する。
      transaction.mockRestore();
      revoked = false;
      await finish(sync.sync());
      expect(sync.getStatus()).toMatchObject({ unsaved: false, device: "saved" });
      expect(leavingPage()).toBe(false);
    },
  );

  test.each(leaves)("%s: 別のタブの変更を消さずに残し、確認した後に消す", async (_name, leave) => {
    await openSaved();
    during(editInOtherTab);
    await expect(finish(leave(userId, 0))).rejects.toMatchObject(kept);
    const store = await finish(Effect.runPromise(openDeviceStore(userId)));
    expect(await finish(Effect.runPromise(store.documents))).toHaveLength(1);
    store.close();

    during(async () => {});
    connected = true;
    revoked = true;
    await finish(leave(userId, 1));
    expect((await reopen()).getStatus().empty).toBe(true);
  });

  test.each(leaves)("%s: このタブの変更も残し、続けて保存できる", async (_name, leave) => {
    const { add, sync } = await openSaved();
    during(async () => {
      revoked = true;
      add("応答待ち");
    });
    await expect(finish(leave(userId, 0))).rejects.toMatchObject(kept);
    revoked = false;
    await finish(sync.sync());
    expect(sync.getStatus()).toMatchObject({ unsaved: false, device: "saved" });
  });
});

describe("別のタブでの消去", () => {
  class Socket {
    static readonly OPEN = 1;
    static opened: Socket[] = [];
    readyState = 0;
    closed = false;
    constructor() {
      Socket.opened.push(this);
    }
    send() {}
    close() {
      this.closed = true;
    }
  }

  test.each([
    ["ログアウト", "signed_out", () => (signedIn = undefined)],
    ["連携の解除", "reconnect", () => (revoked = true)],
  ])("%s: 短期の許可を捨て、サーバーに確かめ直す", async (_name, problem, leave) => {
    Socket.opened = [];
    vi.stubGlobal("WebSocket", Socket);
    const { session, sync, add } = await openSaved();
    session.joinMembers(sync);
    await until(() => Socket.opened.length === 1);

    leave();
    const before = drive.requests.length;
    const other = await finish(Effect.runPromise(openDeviceStore(userId)));
    await finish(Effect.runPromise(other.clear()));
    await advance(1_000);
    // 編集しなくても、端末に残っていると示さない。
    expect(sync.getStatus().device).toBe("failed");
    add("消去後");
    await advance(10_000);
    expect(drive.requests.length).toBe(before);
    expect(sync.getStatus()).toMatchObject({ problem, unsaved: true });
    // 中継は、つなぎ直して入口の確認を受ける。
    expect(Socket.opened[0]!.closed).toBe(true);
    expect(Socket.opened.length).toBeGreaterThan(1);

    // 別のタブでログインか再連携をすれば、このタブの変更を保存できる。
    signedIn = userId;
    revoked = false;
    await finish(sync.sync());
    expect(sync.getStatus()).toMatchObject({ problem: undefined, unsaved: false });
  });

  test("消去の後に残った変更を数え、このタブからもログアウトできる", async () => {
    const { add } = await openSaved();
    revoked = true;
    const other = await finish(Effect.runPromise(openDeviceStore(userId)));
    await finish(Effect.runPromise(other.clear()));
    await advance(1_000);
    expect(await finish(countUnsavedDocuments(userId))).toBe(0);
    add("消去後");
    expect(await finish(countUnsavedDocuments(userId))).toBe(1);
    await finish(signOutAndClear(userId, 1));
    expect(authClient.signOut).toHaveBeenCalledOnce();
  });

  test.each([
    ["ログアウト", signOutAndClear],
    ["連携の解除", disconnectAndClear],
  ])("%s: 別のタブが作り直した保存先も、未保存を数えてから消し、知らせる", async (_name, leave) => {
    await openSaved();
    const before = await finish(Effect.runPromise(openDeviceStore(userId)));
    await finish(Effect.runPromise(before.clear()));
    await advance(1_000);

    // 別のタブでログインし直し、文書を開く。
    const onCleared = vi.fn();
    const other = await finish(Effect.runPromise(openDeviceStore(userId, onCleared)));
    const update = new Uint8Array(encodeStateAsUpdate(createDocument().doc));
    await finish(Effect.runPromise(other.append("workspace-other", update)));

    expect(await finish(countUnsavedDocuments(userId))).toBe(1);
    await expect(finish(leave(userId, 0))).rejects.toMatchObject({ count: 1, left: false });
    await finish(leave(userId, 1));
    await until(() => onCleared.mock.calls.length === 1);
    const store = await finish(Effect.runPromise(openDeviceStore(userId)));
    expect(await finish(Effect.runPromise(store.documents))).toEqual([]);
    store.close();
  });

  test("取得の途中で捨てた許可は、使わせない", async () => {
    const tokens = createAccessTokenSource(userId);
    const get = () => Effect.runPromise(Effect.result(tokens.getAccessToken({ refresh: false })));
    const pending = get();
    tokens.clear();
    const result = await finish(pending);
    expect(Result.isFailure(result) && result.failure._tag).toBe("DriveUnavailableError");
    expect(Result.isSuccess(await finish(get()))).toBe(true);
    expect(tokenRequests).toBe(2);
  });
});

describe("開いたままの読み直し", () => {
  /** 別の端末で開き、変更をDriveに保存する。 */
  const editElsewhere = async (target: DocumentTarget, edit: (doc: Doc) => void) => {
    const here = indexedDB;
    switchDevice(new IDBFactory());
    const store = await finish(Effect.runPromise(openDeviceStore(userId)));
    const client = fakeClient(drive);
    const sync = createDocumentSync({
      target,
      store,
      client,
      folder: client.ensureFolder("Roadmapper"),
      exclusive: (_, run) => run(),
    });
    await until(() => !sync.getStatus().empty && !sync.getStatus().syncing);
    edit(sync.doc);
    await until(() => !sync.getStatus().unsaved && !sync.getStatus().syncing);
    sync.close();
    store.close();
    switchDevice(here);
  };

  test("ワークスペースに、別の端末の変更が届く", async () => {
    const { sync } = await openSaved();
    await editElsewhere(target, (doc) => {
      createRoadmap(doc, owner, read(doc).projects[0]!.id, { name: "別の端末" });
    });
    await advance(5 * 60_000);
    await until(() => read(sync.doc).roadmaps.length === 1);
  }, 30_000);

  test("個人用の文書に、別の端末の変更が届く", async () => {
    const session = await finish(openDriveSession(userId));
    const personal = { kind: "personal", id: userId } as const;
    const sync = session.open(personal, { initial: createPersonalDocument(userId) });
    await until(() => sync.getStatus().loaded && !sync.getStatus().unsaved);
    await editElsewhere(personal, (doc) => markNotificationRead(doc, "n1"));
    await advance(5 * 60_000);
    await until(() => sync.doc.getMap("read").has("n1"));
  }, 30_000);

  test("画面が隠れている間は、読み直さない", async () => {
    await openSaved();
    Object.assign(page, { visibilityState: "hidden" });
    const before = drive.requests.length;
    await advance(11 * 60_000);
    expect(drive.requests.length).toBe(before);
  });

  test("利用者の操作を待つ文書は、読み直さない", async () => {
    const session = await finish(openDriveSession(userId));
    signedIn = undefined;
    const sync = session.open(target, { initial: createDocument().doc });
    await until(() => sync.getStatus().problem === "signed_out");
    const before = tokenRequests;
    await advance(11 * 60_000);
    expect(tokenRequests).toBe(before);
  });
});
