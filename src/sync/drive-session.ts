import { Semaphore } from "effect";
import type * as Y from "yjs";
import { createDriveClient } from "@roadmapper/google-drive/client";
import { runPromise } from "@/lib/effect";
import { createAccessTokenSource } from "./access-token";
import { openDeviceStore, type DeviceStore } from "./device-store";
import {
  createDocumentSync,
  documentKey,
  type DocumentSync,
  type DocumentTarget,
} from "./document-sync";
import { createMemberSync, type MemberSync } from "./member-sync";

// ログイン中の利用者が使う、端末とDriveの保存先と、メンバーとの接続。ブラウザーだけで使う。

export const folderName = "Roadmapper";
// ログアウトの前に、残りの変更の保存を待つ上限。
const lastSaveMs = 5_000;
// 開いたままでも別の端末の変更が届くよう読み直す。Driveを呼びすぎないよう、間隔は空ける。
const refreshMs = 5 * 60_000;

const exclusive = <A>(name: string, run: () => Promise<A>): Promise<A> =>
  navigator.locks ? navigator.locks.request(name, run) : run();

const openSession = async (userId: string) => {
  let onCleared = () => {};
  // 消された後は、ログアウトした端末に内容を残さないよう、保存先を開き直さない。
  let cleared = false;
  const store = await runPromise(openDeviceStore(userId, () => onCleared()));
  const tokens = createAccessTokenSource(userId);
  const client = createDriveClient({ getAccessToken: tokens.getAccessToken });
  // 複数の文書を同時に初めて保存しても、フォルダーは1つにする。
  const oneAtATime = Semaphore.makeUnsafe(1);
  const folder = oneAtATime.withPermits(1)(client.ensureFolder(folderName));
  const documents = new Map<string, DocumentSync>();
  const members = new Map<string, MemberSync>();

  // 通信が戻ったときと画面に戻ったときに、別の端末の変更も取り込む。
  const syncAll = () => {
    for (const document of documents.values()) void document.sync();
    for (const member of members.values()) member.reconnect();
  };
  const onVisible = () => {
    if (document.visibilityState === "visible") syncAll();
  };
  window.addEventListener("online", syncAll);
  document.addEventListener("visibilitychange", onVisible);
  // 利用者の操作を待つ失敗は繰り返さない。unavailableは、文書ごとの再試行に任せる。
  const refresh = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    for (const opened of documents.values()) {
      const { problem } = opened.getStatus();
      if (problem === undefined || problem === "incomplete") void opened.sync();
    }
  }, refreshMs);

  // 別のタブのログアウトや連携の解除。手元の許可は使わず、サーバーに確かめ直して画面に示す。
  // 文書を閉じると表示が「保存済み」のまま固まるので、開いたままにする。
  onCleared = () => {
    cleared = true;
    tokens.clear();
    for (const opened of documents.values()) {
      opened.onDeviceCleared();
      void opened.sync();
    }
    for (const member of members.values()) member.restart();
  };

  // 消された後に、別のタブがログインし直して作った保存先も、数えて消せるようにする。
  const withCurrentStore = async <A>(run: (store: DeviceStore) => Promise<A>) => {
    if (!cleared) return run(store);
    const current = await runPromise(openDeviceStore(userId));
    try {
      return await run(current);
    } finally {
      current.close();
    }
  };
  const unsavedKeys = (isCounted: (document: DocumentSync) => boolean = () => true) =>
    [...documents]
      .filter(([, document]) => document.getStatus().unsaved && isCounted(document))
      .map(([key]) => key);

  // 端末にも残せていない変更は、このページだけが持つ。
  const onlyInMemory = () => unsavedKeys((opened) => opened.getStatus().device !== "saved");
  const flushToDevice = () =>
    Promise.all([...documents.values()].map((opened) => opened.flushToDevice()));
  // Googleの画面への移動や再読み込みで失わせないよう、ブラウザーの確認を出す。
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (onlyInMemory().length > 0) event.preventDefault();
  };
  window.addEventListener("beforeunload", onBeforeUnload);

  const stop = async () => {
    window.removeEventListener("beforeunload", onBeforeUnload);
    window.removeEventListener("online", syncAll);
    document.removeEventListener("visibilitychange", onVisible);
    clearInterval(refresh);
    for (const member of members.values()) member.close();
    members.clear();
    for (const opened of documents.values()) opened.close();
    // 途中の書き込みが、後から届かないようにする。
    await flushToDevice();
    documents.clear();
    tokens.clear();
  };

  return {
    userId,
    /** 文書を開く。同じ文書は、閉じるまで同じものを返す。 */
    open: (
      target: DocumentTarget,
      options: { initial?: Y.Doc; readable?: (doc: Y.Doc) => string } = {},
    ) => {
      const key = documentKey(target);
      const existing = documents.get(key);
      if (existing) return existing;
      const opened = createDocumentSync({
        target,
        ...options,
        store,
        client,
        folder,
        exclusive: (name, run) => exclusive(`roadmapper-${userId}-${name}`, run),
      });
      documents.set(key, opened);
      return opened;
    },

    /**
     * ワークスペースを開き、同時に開いているメンバーと揃え続ける。
     * 開いていない画面の変更も届くよう、所属するすべてのワークスペースで呼ぶ。
     */
    joinMembers: (document: DocumentSync) => {
      const { id } = document.target;
      const existing = members.get(id);
      if (existing) return existing;
      const joined = createMemberSync({ sync: document, userId, store });
      members.set(id, joined);
      return joined;
    },

    /** Driveに保存していない文書の数。開いていない文書も数える。 */
    countUnsaved: async () => {
      const opened = [...documents.values()];
      const save = async (document: DocumentSync) => {
        await document.ready;
        if (document.getStatus().unsaved) await document.sync();
        await document.flushToDevice();
      };
      await Promise.race([
        Promise.all(opened.map(save)),
        new Promise((resolve) => setTimeout(resolve, lastSaveMs)),
      ]);
      const stored = await withCurrentStore((current) => runPromise(current.unsaved));
      return new Set([...unsavedKeys(), ...stored]).size;
    },

    /** 未保存の変更が、すべて端末に残っているか。偽なら、ページを移ると失われる。 */
    isKept: async () => {
      await flushToDevice();
      return onlyInMemory().length === 0;
    },

    /**
     * 保存をやめ、端末の内容と短期の許可を消す。
     * 未保存の文書がacknowledgedより多ければ、消さずに使い続け、その数を返す。消したら0を返す。
     */
    destroy: async (acknowledged: number) => {
      await flushToDevice();
      let unsaved = 0;
      const isAccepted = (stored: string[]) => {
        unsaved = new Set([...onlyInMemory(), ...stored]).size;
        return unsaved <= acknowledged;
      };
      tokens.clear();
      try {
        const done = await withCurrentStore((current) => runPromise(current.clear(isAccepted)));
        if (!done) return unsaved;
      } catch (error) {
        // 端末を読み書きできなくても、確認していない変更は捨てない。
        if (!isAccepted([])) return unsaved;
        throw error;
      }
      await stop();
      return 0;
    },

    /** 保存をやめる。端末の内容は残す。 */
    close: async () => {
      await stop();
      store.close();
    },
  };
};

export type DriveSession = Awaited<ReturnType<typeof openSession>>;

let current: { userId: string; session: Promise<DriveSession> } | undefined;

/** 利用者の保存先を開く。同じ利用者なら、同じものを返す。 */
export const openDriveSession = (userId: string): Promise<DriveSession> => {
  if (current?.userId === userId) return current.session;
  // ログアウトを通らずに利用者が替わった。前の人の内容は端末に残し、同期だけを止める。
  void current?.session.then((previous) => previous.close()).catch(() => {});
  const session = openSession(userId);
  const opened = { userId, session };
  current = opened;
  session.catch(() => {
    if (current === opened) current = undefined;
  });
  return session;
};

/** 保存先を消した後に呼び、次のログインで開き直せるようにする。 */
export const forgetDriveSession = () => {
  current = undefined;
};
