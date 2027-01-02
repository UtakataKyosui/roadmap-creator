import { Data, Effect, Result } from "effect";
import * as Y from "yjs";
import type { DriveClient, DriveFile } from "@roadmapper/google-drive/client";
import type { DriveError } from "@roadmapper/google-drive/errors";
import { syncFile } from "@roadmapper/google-drive/sync";
import { mergeFiles } from "@roadmapper/domain/document/codec";
import {
  isUninitialized,
  type DocumentKind,
  type DocumentUnreadableError,
} from "@roadmapper/domain/document/format";
import { ApiError } from "@/api/http";
import { UserChangedError } from "./access-token";
import {
  isSavedToDrive,
  nothingSaved,
  type DeviceStore,
  type DeviceStoreError,
  type SavedState,
} from "./device-store";

// 1つの文書を、端末とDriveに保存し続ける。
// 変更はすぐ端末に残し、少し待ってまとめてからDriveの内容と統合して書く。

export type DocumentTarget = { readonly kind: DocumentKind; readonly id: string };

/** Driveへの保存が進まない理由。 */
export type DriveProblem =
  /** 通信断、Google側の障害、呼びすぎ。自動でやり直す。 */
  | "unavailable"
  /** Driveの許可がない。再連携が要る。 */
  | "reconnect"
  /** アプリのログインが切れたか、別の人に替わった。 */
  | "signed_out"
  /** Driveの空き容量が足りない。 */
  | "quota"
  /** 保存できる大きさを超えた。 */
  | "too_large"
  /** 以前はあったファイルが見つからない。restoreで端末の内容から作り直せる。 */
  | "missing"
  /** ファイルが壊れている、または別の対象のもの。 */
  | "broken"
  /** 新しいアプリが作ったファイル。 */
  | "newer"
  /** 前提となる変更が届くのを待っている。 */
  | "incomplete"
  | "unexpected";

export type SyncStatus = {
  /** 端末の内容を読み終えたか。 */
  readonly loaded: boolean;
  /** まだ誰の内容も届いていない。空のワークスペースとは区別する。 */
  readonly empty: boolean;
  /** 端末への保存。failedの間の変更は、画面を閉じると失われうる。 */
  readonly device: "saved" | "saving" | "failed";
  /** Driveにまだない変更があるか。 */
  readonly unsaved: boolean;
  /** いまDriveと通信しているか。 */
  readonly syncing: boolean;
  readonly problem: DriveProblem | undefined;
  /** ファイルが上限に近い。 */
  readonly nearLimit: boolean;
};

class FileMissingError extends Data.TaggedError("FileMissingError") {}
class FileTooLargeError extends Data.TaggedError("FileTooLargeError") {}

type SyncError =
  | DriveError
  | DeviceStoreError
  | DocumentUnreadableError
  | FileMissingError
  | FileTooLargeError;

const MB = 1024 * 1024;
export const maxFileBytes = 10 * MB;
const warnFileBytes = 8 * MB;
const debounceMs = 2_000;
// 正本の保存が落ち着いてから、人が読むための写しを書く。
const readableDelayMs = 30_000;
const retryBaseMs = 5_000;
const retryMaxMs = 5 * 60_000;

export const fromDevice = Symbol("device");
export const fromDrive = Symbol("drive");

export const documentKey = ({ kind, id }: DocumentTarget) =>
  kind === "personal" ? "personal" : id;

const toProblem = (error: SyncError): DriveProblem | undefined => {
  switch (error._tag) {
    case "DriveUnauthorizedError":
      return error.cause instanceof UserChangedError ||
        (error.cause instanceof ApiError && error.cause.isUnauthorized)
        ? "signed_out"
        : "reconnect";
    case "DriveUnavailableError":
    case "DriveRateLimitedError":
    // 別の保存が続いた、または読む直前に消えた。次に改めて探す。
    case "DriveConflictError":
    case "DriveNotFoundError":
      return "unavailable";
    case "DriveQuotaExceededError":
      return "quota";
    case "FileTooLargeError":
      return "too_large";
    case "FileMissingError":
      return "missing";
    case "DocumentUnreadableError":
      return error.reason === "mismatch" ? "broken" : error.reason;
    case "DriveForbiddenError":
    case "DriveUnexpectedError":
      return "unexpected";
    // 端末への保存の失敗は、deviceで示す。
    case "DeviceStoreError":
      return undefined;
  }
};

const stateOf = (doc: Y.Doc) => new Uint8Array(Y.encodeStateAsUpdate(doc));

export type DocumentSyncOptions = {
  readonly target: DocumentTarget;
  /** 初めて作る文書。なければ空の文書から始め、端末とDriveの内容が届くのを待つ。 */
  readonly initial?: Y.Doc;
  readonly store: DeviceStore;
  readonly client: DriveClient;
  readonly folder: Effect.Effect<Pick<DriveFile, "id">, DriveError>;
  /** 同じ端末の別のタブと、Driveへの保存が重ならないようにする。 */
  readonly exclusive: <A>(name: string, run: () => Promise<A>) => Promise<A>;
  /** 人が読むための写しの内容。 */
  readonly readable?: (doc: Y.Doc) => string;
};

export const createDocumentSync = ({
  target,
  initial,
  store,
  client,
  folder,
  exclusive,
  readable,
}: DocumentSyncOptions) => {
  const key = documentKey(target);
  const doc = initial ?? new Y.Doc();
  const closing = new AbortController();
  const listeners = new Set<() => void>();
  let status: SyncStatus = {
    loaded: false,
    empty: isUninitialized(doc),
    device: "saved",
    unsaved: false,
    syncing: false,
    problem: undefined,
    nearLimit: false,
  };
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let readableTimer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let running: Promise<void> | undefined;
  let again = false;
  let recreate = false;
  let writtenReadable: string | undefined;

  const setStatus = (next: Partial<SyncStatus>) => {
    if (closing.signal.aborted) return;
    const keys = Object.keys(next) as (keyof SyncStatus)[];
    if (keys.every((name) => status[name] === next[name])) return;
    status = { ...status, ...next };
    for (const listener of listeners) listener();
  };

  const run = async <A, E>(program: Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.result(program), { signal: closing.signal });

  // 端末への保存。書いた順に並べ、失敗した分は次の機会に文書全体で埋め合わせる。
  let writes = Promise.resolve();
  let pendingWrites = 0;
  let deviceFailed = false;
  const writeToDevice = (update?: Uint8Array<ArrayBuffer>) => {
    pendingWrites += 1;
    setStatus({ device: "saving" });
    writes = writes.then(async () => {
      const whole = deviceFailed || !update;
      const result = await Effect.runPromise(
        Effect.result(store.append(key, whole ? stateOf(doc) : update)),
      );
      deviceFailed = Result.isFailure(result);
      pendingWrites -= 1;
      if (deviceFailed) setStatus({ device: "failed" });
      else if (pendingWrites === 0) setStatus({ device: "saved" });
    });
  };

  const onUpdate = (update: Uint8Array, origin: unknown) => {
    setStatus({ empty: isUninitialized(doc) });
    if (origin === fromDevice) return;
    writeToDevice(new Uint8Array(update));
    if (origin === fromDrive) return;
    setStatus({ unsaved: true });
    schedule(debounceMs);
  };

  // 続けて編集しても先延ばしにしないよう、待っている間は延長しない。
  const schedule = (delay: number) => {
    if (saveTimer !== undefined || closing.signal.aborted) return;
    saveTimer = setTimeout(() => void sync(), delay);
  };

  const pullFromDevice = Effect.gen(function* () {
    const update = yield* store.load(key);
    if (update) Y.applyUpdate(doc, update, fromDevice);
  });

  // Driveに手元の内容がそろっていないので、端末の記録も未保存に戻す。
  // 記録できなくても、内容は失われない。
  const markUnsaved = (saved: SavedState | undefined) => {
    setStatus({ unsaved: true });
    return saved
      ? Effect.ignore(store.setSaved(key, { ...saved, snapshot: nothingSaved }))
      : Effect.void;
  };

  const syncWithDrive = Effect.gen(function* () {
    // 別のタブの変更も一緒に保存する。端末から読めなくても、手元の内容は保存する。
    const pulled = yield* Effect.result(pullFromDevice);
    const saved = yield* store.getSaved(key).pipe(Effect.orElseSucceed(() => undefined));
    // 取り込んだ変更がDriveにまだなければ、この後の通信に失敗しても「保存済み」と示さない。
    if (Result.isSuccess(pulled) && !isSavedToDrive(stateOf(doc), saved)) {
      setStatus({ unsaved: true });
    }
    let snapshot: Uint8Array<ArrayBuffer> | undefined;
    let bytes = 0;
    const file = yield* syncFile({
      client,
      name: `roadmapper-${key}.state.gz`,
      knownId: saved?.fileId,
      mimeType: "application/gzip",
      folder,
      merge: (contents) =>
        Effect.gen(function* () {
          snapshot = undefined;
          if (contents.length === 0) {
            if (isUninitialized(doc)) return undefined;
            if (saved && !recreate) return yield* new FileMissingError();
          }
          // 写しで統合する。書いた内容を正確に記録でき、読めないときに手元を変えない。
          const merged = new Y.Doc();
          Y.applyUpdate(merged, stateOf(doc));
          const content = yield* mergeFiles(merged, contents, target);
          bytes = (content ?? contents[0])?.byteLength ?? 0;
          // 保存済みの記録があっても書く内容があれば、Driveは巻き戻っている。
          // 書けずに終わっても「保存済み」と示さないよう、書く前に記録を直す。
          // Driveの内容を取り込むと記録にない変更が混ざるので、取り込む前の手元で判断する。
          if (content) {
            const claimed = saved && isSavedToDrive(stateOf(doc), saved) ? saved : undefined;
            yield* markUnsaved(claimed);
          }
          Y.applyUpdate(doc, stateOf(merged), fromDrive);
          if (content && content.byteLength > maxFileBytes) return yield* new FileTooLargeError();
          snapshot = new Uint8Array(Y.encodeSnapshot(Y.snapshot(merged)));
          return content;
        }),
    }).pipe(
      // Driveに読める写しがないので、端末の内容を「保存済み」のまま扱わない。
      Effect.tapError((error) => {
        const lost =
          error._tag === "FileMissingError" ||
          (error._tag === "DocumentUnreadableError" &&
            (error.reason === "broken" || error.reason === "mismatch"));
        if (!lost || isUninitialized(doc)) return Effect.void;
        return markUnsaved(saved);
      }),
    );
    if (!snapshot || !file) return;
    recreate = false;
    const next = { snapshot, fileId: file.id };
    // 記録できなくても、次に「未保存」として確かめ直すだけで、内容は失われない。
    yield* Effect.ignore(store.setSaved(key, next));
    setStatus({ unsaved: !isSavedToDrive(stateOf(doc), next), nearLimit: bytes > warnFileBytes });
  });

  const syncOnce = async () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    setStatus({ syncing: true });
    if (deviceFailed) writeToDevice();
    const result = await exclusive(`drive-${key}`, () => run(syncWithDrive));
    if (Result.isSuccess(result)) {
      retries = 0;
      setStatus({ problem: undefined, syncing: false });
      if (status.unsaved) schedule(debounceMs);
      else scheduleReadable();
      return;
    }
    const problem = toProblem(result.failure);
    setStatus({ problem, syncing: false });
    // 待てば直る失敗だけを自動でやり直す。ほかは、次の編集か利用者の操作で確かめ直す。
    if (problem === "unavailable") {
      schedule(Math.min(retryBaseMs * 2 ** retries, retryMaxMs));
      retries += 1;
    }
  };

  /** Driveと同期する。同期中なら、終わった後にもう一度行う。 */
  const sync = (): Promise<void> => {
    if (closing.signal.aborted) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        await ready;
        do {
          again = false;
          await syncOnce();
        } while (again && !closing.signal.aborted);
      } catch (error) {
        // 閉じたために中断した場合は、何も残さない。
        if (closing.signal.aborted) return;
        console.error("Driveとの同期に失敗しました", error);
        setStatus({ problem: "unexpected", syncing: false });
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  const scheduleReadable = () => {
    if (!readable || status.empty) return;
    clearTimeout(readableTimer);
    readableTimer = setTimeout(() => void writeReadable(readable), readableDelayMs);
  };

  // 写しは失敗しても、正本の状態に影響させない。次の保存の後に改めて書く。
  const writeReadable = async (render: (doc: Y.Doc) => string) => {
    try {
      const text = render(doc);
      if (text === writtenReadable) return;
      const content = new TextEncoder().encode(text);
      const result = await exclusive(`readable-${key}`, () =>
        run(
          syncFile({
            client,
            name: `roadmapper-${key}.readable.json`,
            mimeType: "application/json",
            folder,
            merge: ([current]) =>
              Effect.succeed(
                current && new TextDecoder().decode(current) === text ? undefined : content,
              ),
          }),
        ),
      );
      if (Result.isSuccess(result)) writtenReadable = text;
    } catch {
      // 閉じたための中断か、写しを作れない内容。
    }
  };

  const load = async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* pullFromDevice;
        return yield* store.getSaved(key);
      }),
    );
    if (Result.isFailure(result)) {
      deviceFailed = true;
      setStatus({ loaded: true, device: "failed", unsaved: !isUninitialized(doc) });
      return;
    }
    setStatus({ loaded: true, unsaved: !isSavedToDrive(stateOf(doc), result.success) });
  };

  doc.on("update", onUpdate);
  if (initial) writeToDevice();
  // 閉じたために中断した場合は、そのまま終える。
  const ready = load().catch(() => {});
  void sync();

  return {
    doc,
    target,
    ready,
    sync,
    getStatus: () => status,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** 見つからないファイルを、端末の内容から作り直す。利用者が選んだときだけ呼ぶ。 */
    restore: () => {
      recreate = true;
      return sync();
    },
    /** 端末の内容が消された。書き直しを試み、書けなければ保存できないと示す。 */
    onDeviceCleared: () => writeToDevice(),
    /** 端末への保存を待つ。 */
    flushToDevice: () => writes,
    close: () => {
      closing.abort();
      clearTimeout(saveTimer);
      clearTimeout(readableTimer);
      doc.off("update", onUpdate);
      listeners.clear();
    },
  };
};

export type DocumentSync = ReturnType<typeof createDocumentSync>;
