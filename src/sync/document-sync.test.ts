import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import * as Y from "yjs";
import { DriveUnauthorizedError } from "@roadmapper/google-drive/errors";
import { createDriveClient, type DriveClient } from "@roadmapper/google-drive/client";
import { createRoadmap } from "@roadmapper/domain/document/edit";
import { DOCUMENT_FORMAT } from "@roadmapper/domain/document/format";
import { createDocument, owner, read, workspaceId } from "@roadmapper/domain/document/testing";
import { toReadableJson } from "@roadmapper/domain/document/readable";
import { DeviceStoreError, openDeviceStore, type DeviceStore } from "./device-store";
import { createDocumentSync, maxFileBytes, type DocumentSync } from "./document-sync";
import {
  advance,
  createFakeDrive,
  fakeClient,
  finish,
  switchDevice,
  until,
  useTestClock,
} from "./testing";

const userId = "user-1";
const target = { kind: "workspace", id: workspaceId } as const;
const stateName = `roadmapper-${workspaceId}.state.gz`;
const readableName = `roadmapper-${workspaceId}.readable.json`;

let drive: ReturnType<typeof createFakeDrive>;
let opened: DocumentSync[];

beforeEach(() => {
  useTestClock();
  switchDevice();
  drive = createFakeDrive();
  opened = [];
});
afterEach(() => {
  for (const sync of opened) sync.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const open = async (
  options: {
    initial?: Y.Doc;
    client?: DriveClient;
    store?: DeviceStore;
    readable?: (doc: Y.Doc) => string;
  } = {},
) => {
  const client = options.client ?? fakeClient(drive);
  const sync = createDocumentSync({
    target,
    initial: options.initial,
    readable: options.readable,
    client,
    store: options.store ?? (await finish(Effect.runPromise(openDeviceStore(userId)))),
    folder: client.ensureFolder("Roadmapper"),
    exclusive: (_, run) => run(),
  });
  opened.push(sync);
  return sync;
};
const settled = (sync: DocumentSync) =>
  until(() => {
    const { loaded, syncing, unsaved, device } = sync.getStatus();
    return loaded && !syncing && !unsaved && device === "saved";
  });
const problem = async (sync: DocumentSync, expected: string) => {
  await until(() => sync.getStatus().problem === expected && !sync.getStatus().syncing);
};
const names = ({ doc }: DocumentSync) =>
  read(doc)
    .roadmaps.map(({ name }) => name)
    .sort();
const fileNamed = (name: string) =>
  [...drive.files.values()].find((file) => file.title === name && !file.trashed);
const uploads = () => drive.requests.filter(({ path }) => path.startsWith("/upload/")).length;
const offline = () => {
  const { fetch } = drive;
  let connected = true;
  const client = createDriveClient({
    getAccessToken: () => Effect.succeed("token-1"),
    fetch: (input, init) => (connected ? fetch(input, init) : Promise.reject(new TypeError("断"))),
  });
  return { client, setConnected: (next: boolean) => void (connected = next) };
};

/** Driveに保存を終えた端末。 */
const savedDevice = async (client?: DriveClient) => {
  const { doc, projectId } = createDocument();
  const sync = await open({ initial: doc, client });
  await settled(sync);
  const add = (name: string, device = sync) =>
    createRoadmap(device.doc, owner, projectId, { name });
  return { sync, add };
};

describe("保存", () => {
  test("変更をまとめてフォルダーの中に保存し、別の端末で読める", async () => {
    const { sync, add } = await savedDevice();
    const before = uploads();
    for (const name of ["A", "B", "C"]) add(name);
    expect(sync.getStatus().unsaved).toBe(true);
    await settled(sync);
    // 送り先の取得と本体の送信で、1回の保存。
    expect(uploads() - before).toBe(2);
    const folder = [...drive.files.values()].find(({ title }) => title === "Roadmapper");
    expect(fileNamed(stateName)?.parentId).toBe(folder?.id);

    switchDevice();
    const other = await open();
    await settled(other);
    expect(names(other)).toEqual(["A", "B", "C"]);
  });

  test("通信できない間の変更は、開き直しても端末に残り、戻ると保存される", async () => {
    const network = offline();
    const { sync, add } = await savedDevice(network.client);
    network.setConnected(false);
    add("オフライン");
    await problem(sync, "unavailable");
    expect(sync.getStatus()).toMatchObject({ unsaved: true, device: "saved" });
    sync.close();

    const reopened = await open({ client: network.client });
    await until(() => reopened.getStatus().loaded);
    expect(names(reopened)).toEqual(["オフライン"]);
    expect(reopened.getStatus().unsaved).toBe(true);
    await problem(reopened, "unavailable");

    // 利用者が何もしなくても、自動で保存される。
    network.setConnected(true);
    await settled(reopened);
    expect(reopened.getStatus().problem).toBeUndefined();
  });

  test("別のタブが端末に残した変更を取り込んだら、Driveに保存できるまで未保存と示す", async () => {
    const network = offline();
    const { add } = await savedDevice(network.client);
    const other = await open({ client: network.client });
    await settled(other);
    network.setConnected(false);
    add("別のタブ");
    await until(() => opened[0].getStatus().device === "saved");

    void other.sync();
    await problem(other, "unavailable");
    expect(names(other)).toEqual(["別のタブ"]);
    expect(other.getStatus().unsaved).toBe(true);

    network.setConnected(true);
    await settled(other);
    expect(other.getStatus().problem).toBeUndefined();
  });

  test("2台がオフラインで別々に変えても、つながると両方に両方の変更が残る", async () => {
    const network = offline();
    const { sync: first, add } = await savedDevice(network.client);
    switchDevice();
    const second = await open({ client: network.client });
    await settled(second);

    network.setConnected(false);
    add("1台目", first);
    add("2台目", second);
    await problem(first, "unavailable");
    await problem(second, "unavailable");
    network.setConnected(true);
    await finish(Promise.all([first.sync(), second.sync()]));
    await finish(Promise.all([first.sync(), second.sync()]));

    for (const device of [first, second]) {
      await settled(device);
      expect(names(device)).toEqual(["1台目", "2台目"]);
    }
  });

  test("読んでから書くまでの間に別の端末が保存しても、上書きしない", async () => {
    const { sync, add } = await savedDevice();
    switchDevice();
    const other = await open();
    await settled(other);
    const file = fileNamed(stateName)!;
    const before = file.content;
    add("相手", other);
    await settled(other);
    // 相手の保存をいったん戻し、自分が読み終えて書く直前に届いたことにする。
    const theirs = file.content;
    file.content = before;
    add("自分");
    drive.interruptUpload(() => {
      file.content = theirs;
      file.version += 1;
    });
    await settled(sync);
    expect(names(sync)).toEqual(["相手", "自分"]);
    await finish(other.sync());
    expect(names(other)).toEqual(["相手", "自分"]);
  });

  test("保存中に加えた変更は、次の保存まで未保存のままにする", async () => {
    const { sync, add } = await savedDevice();
    add("先");
    let interrupted = false;
    drive.interruptUpload(() => {
      interrupted = true;
      add("保存中");
    });
    await until(() => interrupted && !sync.getStatus().syncing);
    expect(sync.getStatus().unsaved).toBe(true);
    await settled(sync);
    switchDevice();
    const other = await open();
    await settled(other);
    expect(names(other)).toEqual(["保存中", "先"]);
  });

  test("端末に書けなくなったことを示し、書けるようになれば全体を残す", async () => {
    const store = await finish(Effect.runPromise(openDeviceStore(userId)));
    let full = false;
    const flaky: DeviceStore = {
      ...store,
      append: (...args) =>
        full ? Effect.fail(new DeviceStoreError({ cause: "容量不足" })) : store.append(...args),
    };
    const { doc, projectId } = createDocument();
    const sync = await open({ initial: doc, store: flaky });
    await settled(sync);
    full = true;
    createRoadmap(doc, owner, projectId, { name: "書けない" });
    await until(() => sync.getStatus().device === "failed");
    // 端末に残せなくても、Driveには保存する。
    await until(() => !sync.getStatus().unsaved);
    full = false;
    await finish(sync.sync());
    await settled(sync);
    sync.close();

    const reopened = await open({ client: offline().client });
    await until(() => reopened.getStatus().loaded);
    expect(names(reopened)).toEqual(["書けない"]);
  });
});

describe("失敗", () => {
  const respond = (status: number, reason?: string) =>
    Response.json({ error: { errors: [{ reason }] } }, { status });

  test("許可が取り消されていたら再連携を示し、勝手にはやり直さない", async () => {
    let revoked = false;
    const client = createDriveClient({
      getAccessToken: () =>
        revoked ? Effect.fail(new DriveUnauthorizedError({})) : Effect.succeed("token-1"),
      fetch: drive.fetch,
    });
    const { sync, add } = await savedDevice(client);
    revoked = true;
    add("変更");
    await problem(sync, "reconnect");
    const before = drive.requests.length;
    await advance(10 * 60_000);
    expect(drive.requests.length).toBe(before);
    expect(sync.getStatus()).toMatchObject({ unsaved: true, device: "saved" });
    // 再連携した後に呼ばれると、残していた変更を保存する。
    revoked = false;
    await finish(sync.sync());
    expect(sync.getStatus()).toMatchObject({ unsaved: false, problem: undefined });
  });

  test("短期の許可が切れたら、取り直して保存を続ける", async () => {
    let token = "token-1";
    const client = createDriveClient({
      getAccessToken: ({ refresh }) =>
        Effect.sync(() => {
          if (refresh) token = "token-2";
          return token;
        }),
      fetch: drive.fetch,
    });
    const { sync, add } = await savedDevice(client);
    drive.validTokens.clear();
    drive.validTokens.add("token-2");
    add("変更");
    await settled(sync);
    expect(sync.getStatus().problem).toBeUndefined();
  });

  test("容量不足を示し、自動ではやり直さない", async () => {
    const { sync, add } = await savedDevice();
    drive.failNext((_, path) =>
      path.startsWith("/upload/") ? respond(403, "storageQuotaExceeded") : undefined,
    );
    add("変更");
    await problem(sync, "quota");
    const before = drive.requests.length;
    await advance(10 * 60_000);
    expect(drive.requests.length).toBe(before);
    expect(sync.getStatus().unsaved).toBe(true);
  });

  test("429と5xxは、間を空けて自動でやり直す", async () => {
    const { sync, add } = await savedDevice();
    for (let i = 0; i < 8; i += 1) drive.failNext(() => respond(i % 2 ? 429 : 503));
    add("変更");
    await problem(sync, "unavailable");
    await settled(sync);
    expect(sync.getStatus().problem).toBeUndefined();
  });

  test("上限を超えるファイルは保存しない", async () => {
    const { sync } = await savedDevice();
    const noise = new Uint8Array(maxFileBytes + 1);
    for (let i = 0; i < noise.length; i += 65_536) {
      crypto.getRandomValues(noise.subarray(i, i + 65_536));
    }
    const before = uploads();
    sync.doc.getMap("noise").set("x", noise);
    await problem(sync, "too_large");
    expect(uploads()).toBe(before);
    expect(sync.getStatus().unsaved).toBe(true);
  }, 20_000);
});

describe("上書きしない", () => {
  test("まだ誰の内容も届いていなければ、空のファイルを作らずに待つ", async () => {
    const sync = await open();
    await settled(sync);
    expect(sync.getStatus()).toMatchObject({ empty: true, problem: undefined });
    expect(drive.files.size).toBe(0);
  });

  test("消えたファイルは、利用者が選ぶまで作り直さない", async () => {
    const { sync, add } = await savedDevice();
    fileNamed(stateName)!.trashed = true;
    add("変更");
    await problem(sync, "missing");
    expect(fileNamed(stateName)).toBeUndefined();
    // 端末が唯一の写しになったので、開き直しても未保存として扱う。
    sync.close();
    const reopened = await open();
    await problem(reopened, "missing");
    expect(reopened.getStatus().unsaved).toBe(true);
    expect(fileNamed(stateName)).toBeUndefined();

    await finish(reopened.restore());
    expect(reopened.getStatus()).toMatchObject({ problem: undefined, unsaved: false });
    expect(fileNamed(stateName)).toBeDefined();
  });

  test("名前を変えたファイルには、続けて保存する", async () => {
    const { sync, add } = await savedDevice();
    const file = fileNamed(stateName)!;
    file.title = "私のロードマップ";
    const { version } = file;
    add("変更");
    await settled(sync);
    expect(file.version).toBeGreaterThan(version);
    expect(fileNamed(stateName)).toBeUndefined();
  });

  test("壊れたファイルには書かず、端末の内容を保つ", async () => {
    const { sync, add } = await savedDevice();
    const file = fileNamed(stateName)!;
    file.content = new TextEncoder().encode("壊れている");
    const { version } = file;
    add("変更");
    await problem(sync, "broken");
    expect(file.version).toBe(version);
    expect(sync.getStatus().unsaved).toBe(true);
    expect(names(sync)).toEqual(["変更"]);
  });

  test("別の文書のファイルに置き換わっていたら、変更がなくても未保存として扱う", async () => {
    const { sync, add } = await savedDevice();
    add("端末に残る内容");
    await settled(sync);
    const file = fileNamed(stateName)!;
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(sync.doc));
    other.getMap("meta").set("id", crypto.randomUUID());
    const gzip = new Blob([new Uint8Array(Y.encodeStateAsUpdate(other))])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    file.content = new Uint8Array(await new Response(gzip).arrayBuffer());
    file.version += 1;
    const { version } = file;

    void sync.sync();
    await problem(sync, "broken");
    expect(file.version).toBe(version);
    expect(sync.getStatus().unsaved).toBe(true);
    // 端末が唯一の写しになったので、開き直しても未保存として扱う。
    sync.close();
    const reopened = await open();
    await problem(reopened, "broken");
    expect(reopened.getStatus().unsaved).toBe(true);
    expect(names(reopened)).toEqual(["端末に残る内容"]);
  });

  test("新しい形式のファイルには書かない", async () => {
    const { sync, add } = await savedDevice();
    switchDevice();
    const newer = await open();
    await settled(newer);
    newer.doc.getMap("meta").set("format", DOCUMENT_FORMAT + 1);
    // 新しいアプリの保存を、文書をそのまま送って真似る。
    const file = fileNamed(stateName)!;
    const gzip = new Blob([new Uint8Array(Y.encodeStateAsUpdate(newer.doc))])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    file.content = new Uint8Array(await new Response(gzip).arrayBuffer());
    const { version } = file;
    add("変更");
    await problem(sync, "newer");
    expect(file.version).toBe(version);
    expect(names(sync)).toEqual(["変更"]);
  });
});

describe("巻き戻し", () => {
  test("書き戻せなければ未保存と示して端末に記録し、通信が戻れば書き戻す", async () => {
    let writable = true;
    const client = createDriveClient({
      getAccessToken: () => Effect.succeed("token-1"),
      fetch: (input, init) =>
        !writable && new Request(input, init).url.includes("/upload/")
          ? Promise.reject(new TypeError("断"))
          : drive.fetch(input, init),
    });
    const { sync, add } = await savedDevice(client);
    const file = fileNamed(stateName)!;
    const old = file.content;
    add("戻される変更");
    await settled(sync);
    file.content = old;
    file.version += 1;

    writable = false;
    void sync.sync();
    await problem(sync, "unavailable");
    expect(sync.getStatus().unsaved).toBe(true);
    // 開き直しても、端末の記録から未保存と分かる。
    sync.close();
    const reopened = await open({ client });
    await until(() => reopened.getStatus().loaded);
    expect(reopened.getStatus().unsaved).toBe(true);
    await problem(reopened, "unavailable");

    writable = true;
    await finish(reopened.sync());
    await settled(reopened);
    switchDevice();
    const other = await open();
    await settled(other);
    expect(names(other)).toEqual(["戻される変更"]);
  });
});

describe("人が読むための写し", () => {
  const readable = (doc: Y.Doc) => toReadableJson(doc, { id: workspaceId, name: "勉強会" }, []);

  test("保存が落ち着いてから書き、内容が同じなら書き直さない", async () => {
    const { doc, projectId } = createDocument();
    createRoadmap(doc, owner, projectId, { name: "学習計画" });
    const sync = await open({ initial: doc, readable });
    await settled(sync);
    expect(fileNamed(readableName)).toBeUndefined();
    await until(() => fileNamed(readableName) !== undefined);
    await until(() => drive.text(fileNamed(readableName)!.id).includes("学習計画"));
    const before = uploads();
    await finish(sync.sync());
    await advance(60_000);
    expect(uploads()).toBe(before);
  });

  test("失敗しても、正本の保存は続く", async () => {
    const { doc, projectId } = createDocument();
    const sync = await open({
      initial: doc,
      readable: () => {
        throw new Error("作れない");
      },
    });
    await settled(sync);
    await advance(60_000);
    expect(sync.getStatus()).toMatchObject({ unsaved: false, problem: undefined });
    createRoadmap(doc, owner, projectId, { name: "続き" });
    await settled(sync);
    sync.close();

    // Driveが写しだけを拒否した場合。
    const rejecting = await open({
      readable,
      client: createDriveClient({
        getAccessToken: () => Effect.succeed("token-1"),
        fetch: async (input, init) => {
          const title = typeof init?.body === "string" ? init.body : "";
          return title.includes("readable") ? respondForbidden() : drive.fetch(input, init);
        },
      }),
    });
    await settled(rejecting);
    createRoadmap(rejecting.doc, owner, projectId, { name: "さらに続き" });
    await settled(rejecting);
    await advance(60_000);
    expect(rejecting.getStatus()).toMatchObject({ unsaved: false, problem: undefined });
    expect(fileNamed(readableName)).toBeUndefined();
  });
});

const respondForbidden = () =>
  Response.json({ error: { errors: [{ reason: "forbidden" }] } }, { status: 403 });
