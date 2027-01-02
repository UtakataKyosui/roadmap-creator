import { Data, Effect } from "effect";
import * as Y from "yjs";

// 文書の変更を端末（IndexedDB）に残す。利用者ごとに分け、別の利用者には見せない。
// y-indexeddbは書き込みの失敗を知らせず、「端末に保存した」と言えないため使わない。

/** 端末に保存できない、または端末から読めない。 */
export class DeviceStoreError extends Data.TaggedError("DeviceStoreError")<{
  readonly cause: unknown;
}> {}

export type SavedState = {
  /** 最後にDriveへ保存した（またはDriveで確かめた）内容。Y.encodeSnapshotの値。 */
  readonly snapshot: Uint8Array<ArrayBuffer>;
  readonly fileId: string;
};

type UpdateRecord = { document: string; update: Uint8Array<ArrayBuffer> };

const databaseName = (userId: string) => `roadmapper-documents-${userId}`;

// 変更は1件ずつ足す。増えすぎたら、読むときに1件へまとめる。
const compactAt = 200;

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new DeviceStoreError({ cause }) });

const openDatabase = (name: string) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result
        .createObjectStore("updates", { autoIncrement: true })
        .createIndex("document", "document");
      request.result.createObjectStore("saved");
      request.result.createObjectStore("shared");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** onClearedは、別のタブが端末の内容を消した（ログアウトか連携の解除）ときに呼ぶ。 */
export const openDeviceStore = (userId: string, onCleared?: () => void) =>
  attempt(async () => {
    const name = databaseName(userId);
    const db = await openDatabase(name);
    // 別のタブがログアウトして消すときに、妨げない。以後の保存は失敗として伝わる。
    db.onversionchange = ({ newVersion }) => {
      db.close();
      // 版を上げる場合は消去ではない。消すときは、次の版がない。
      if (newVersion === null) onCleared?.();
    };

    // 取引の完了まで待つ。要求が成功しても、容量不足などで取引ごと取り消されることがある。
    const transact = <A>(
      mode: IDBTransactionMode,
      run: (
        store: (name: "updates" | "saved" | "shared") => IDBObjectStore,
        done: (value: A) => void,
      ) => void,
    ) =>
      attempt(
        () =>
          new Promise<A>((resolve, reject) => {
            const transaction = db.transaction(["updates", "saved", "shared"], mode);
            let result: A;
            transaction.oncomplete = () => resolve(result);
            transaction.onabort = () => reject(transaction.error);
            run(
              (store) => transaction.objectStore(store),
              (value) => {
                result = value;
              },
            );
          }),
      );

    type Stores = (name: "updates" | "saved") => IDBObjectStore;
    // Driveに保存していない文書を、1つの取引の中で調べる。
    const findUnsaved = (store: Stores, found: (keys: string[]) => void) => {
      const updates = store("updates").getAll();
      updates.onsuccess = () => {
        const documents = new Map<string, Uint8Array[]>();
        for (const { document, update } of updates.result as UpdateRecord[]) {
          documents.set(document, [...(documents.get(document) ?? []), update]);
        }
        const unsaved: string[] = [];
        let rest = documents.size;
        if (rest === 0) return found(unsaved);
        for (const [key, records] of documents) {
          const saved = store("saved").get(key);
          saved.onsuccess = () => {
            const update = new Uint8Array(Y.mergeUpdates(records));
            if (!isSavedToDrive(update, saved.result as SavedState | undefined)) unsaved.push(key);
            rest -= 1;
            if (rest === 0) found(unsaved);
          };
        }
      };
    };

    return {
      /** 残してある変更を1つにまとめて返す。なければundefined。 */
      load: (document: string) =>
        transact<Uint8Array<ArrayBuffer> | undefined>("readwrite", (store, done) => {
          const updates = store("updates");
          const values = updates.index("document").getAll(document);
          values.onsuccess = () => {
            const records = values.result as UpdateRecord[];
            if (records.length === 0) return;
            const update = new Uint8Array(Y.mergeUpdates(records.map((record) => record.update)));
            done(update);
            if (records.length < compactAt) return;
            // 読んだ分だけを消す。同じ取引なので、別のタブの変更は間に入らない。
            const keys = updates.index("document").getAllKeys(document);
            keys.onsuccess = () => {
              for (const key of keys.result) updates.delete(key);
              updates.add({ document, update } satisfies UpdateRecord);
            };
          };
        }),

      append: (document: string, update: Uint8Array<ArrayBuffer>) =>
        transact<void>("readwrite", (store) => {
          store("updates").add({ document, update } satisfies UpdateRecord);
        }),

      getSaved: (document: string) =>
        transact<SavedState | undefined>("readonly", (store, done) => {
          const request = store("saved").get(document);
          request.onsuccess = () => done(request.result as SavedState | undefined);
        }),

      setSaved: (document: string, saved: SavedState) =>
        transact<void>("readwrite", (store) => {
          store("saved").put(saved, document);
        }),

      /** 編集できる他のメンバーが持っていると、最後に確かめた内容。Y.encodeSnapshotの値。 */
      getShared: (document: string) =>
        transact<Uint8Array<ArrayBuffer> | undefined>("readonly", (store, done) => {
          const request = store("shared").get(document);
          request.onsuccess = () => done(request.result as Uint8Array<ArrayBuffer> | undefined);
        }),

      setShared: (document: string, snapshot: Uint8Array<ArrayBuffer>) =>
        transact<void>("readwrite", (store) => {
          store("shared").put(snapshot, document);
        }),

      documents: transact<string[]>("readonly", (store, done) => {
        const request = store("updates").getAll();
        request.onsuccess = () =>
          done([...new Set((request.result as UpdateRecord[]).map(({ document }) => document))]);
      }),

      /** Driveに保存していない文書。 */
      unsaved: transact<string[]>("readonly", findUnsaved),

      /**
       * すべて消して閉じる。別のタブで開いている分も閉じさせる。
       * 未保存の文書がisAcceptedに合わなければ、何も消さずにfalseを返す。
       * 調べてから消すまでを1つの取引にし、別のタブの変更を間に入れない。
       */
      clear: (isAccepted: (unsaved: string[]) => boolean = () => true) =>
        transact<boolean>("readwrite", (store, done) => {
          findUnsaved(store, (unsaved) => {
            const accepted = isAccepted(unsaved);
            done(accepted);
            if (!accepted) return;
            store("updates").clear();
            store("saved").clear();
            store("shared").clear();
          });
        }).pipe(
          Effect.tap((cleared) =>
            Effect.sync(() => {
              if (!cleared) return;
              db.close();
              // 中身は消えている。入れ物の削除は、別のタブが閉じるのを待たない。
              indexedDB.deleteDatabase(name);
            }),
          ),
        ),

      close: () => db.close(),
    };
  });

export type DeviceStore = Effect.Success<ReturnType<typeof openDeviceStore>>;

/** Driveに何もない状態。 */
export const nothingSaved = new Uint8Array(Y.encodeSnapshot(Y.emptySnapshot));

/** 変更が、すべてスナップショットの内容に含まれるか。 */
export const containsUpdate = (
  snapshot: Uint8Array<ArrayBuffer>,
  update: Uint8Array<ArrayBuffer>,
): boolean => Y.snapshotContainsUpdate(Y.decodeSnapshot(snapshot), update);

/** 文書の変更が、すべてDriveにあるか。 */
export const isSavedToDrive = (
  update: Uint8Array<ArrayBuffer>,
  saved: SavedState | undefined,
): boolean => containsUpdate(saved?.snapshot ?? nothingSaved, update);
