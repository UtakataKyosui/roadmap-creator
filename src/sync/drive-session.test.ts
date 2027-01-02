import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { authClient } from "@/api/auth-client";
import { createRoadmap } from "@roadmapper/domain/document/edit";
import { createDocument, owner, read, workspaceId } from "@roadmapper/domain/document/testing";
import { forgetDriveSession, openDriveSession } from "./drive-session";
import { countUnsavedDocuments, disconnectAndClear, signOutAndClear } from "./sign-out";
import { createFakeDrive, finish, switchDevice, until, useTestClock } from "./testing";

vi.mock("better-auth/react", () => ({ createAuthClient: () => ({ signOut: vi.fn() }) }));

const userId = "0190a000-0000-7000-8000-000000000011";
const otherUserId = "0190a000-0000-7000-8000-000000000012";
const target = { kind: "workspace", id: workspaceId } as const;

let drive: ReturnType<typeof createFakeDrive>;
let signedIn: string | undefined;
let connected: boolean;
let tokenRequests: number;
let disconnects: number;
let page: EventTarget;

beforeEach(() => {
  useTestClock();
  switchDevice();
  drive = createFakeDrive();
  signedIn = userId;
  connected = true;
  tokenRequests = 0;
  disconnects = 0;
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", page);
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (!connected) throw new TypeError("断");
    if (input === "/api/me/drive-connection") {
      disconnects += 1;
      return new Response(null, { status: 204 });
    }
    if (input !== "/api/me/drive-connection/access-token") return drive.fetch(input, init);
    tokenRequests += 1;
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
    await finish(signOutAndClear(userId));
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
    await expect(finish(signOutAndClear(userId))).rejects.toThrow("断");
    add("続き");
    await until(() => !sync.getStatus().unsaved);
    await finish(sync.flushToDevice());
    await finish((await finish(openDriveSession(userId))).close());
    expect(read((await reopen()).doc).roadmaps.map(({ name }) => name)).toEqual(["続き"]);
  });

  test("ログアウトした後は、短期の許可を使わない", async () => {
    const { add } = await openSaved();
    await finish(signOutAndClear(userId));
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
    await finish(signOutAndClear(userId));
    expect(authClient.signOut).toHaveBeenCalled();
    switchDevice();
  });
});

describe("連携の解除", () => {
  test("ログアウトせずに端末の内容を消し、Driveのファイルは残す", async () => {
    await openSaved();
    const files = drive.files.size;
    await finish(disconnectAndClear(userId));
    expect(disconnects).toBe(1);
    expect(authClient.signOut).not.toHaveBeenCalled();
    expect(drive.files.size).toBe(files);
    expect((await reopen()).getStatus().empty).toBe(true);
  });

  test("解除に失敗したら、端末の内容を消さない", async () => {
    await openSaved();
    connected = false;
    await expect(finish(disconnectAndClear(userId))).rejects.toThrow();
    await finish((await finish(openDriveSession(userId))).close());
    expect((await reopen()).getStatus().empty).toBe(false);
  });
});
