import { Effect } from "effect";
import * as Y from "yjs";
import { can } from "@roadmapper/domain/permissions";
import {
  assertReadable,
  DOCUMENT_FORMAT,
  isIncomplete,
  isUninitialized,
} from "@roadmapper/domain/document/format";
import {
  decodeFrame,
  encodeFrame,
  everyone,
  frameKind,
  maxPayloadBytes,
  type FrameKind,
  type Peer,
} from "@/relay/protocol";
import { containsUpdate, nothingSaved, type DeviceStore } from "./device-store";
import { fromDevice, fromDrive, type DocumentSync } from "./document-sync";
import { createMemberConnection, type ConnectionState } from "./member-connection";

// ワークスペースの文書を、同時に開いているメンバーと揃える。
//
// - 手元の編集は、少しまとめて全員に送る。
// - 編集が落ち着くたびに、内容の要約値を全員に送る。値が違う相手がいれば、足りない変更を問い合わせる。
//   接続した直後も、途中で届かなかった変更も、この1つの手順で揃う。
// - 編集できる別のメンバーと要約値が一致したら、「共有済み」とする。

export type MemberStatus = {
  readonly connection: ConnectionState;
  /** 編集できる他のメンバーが持っていることを、まだ確かめられていない変更があるか。 */
  readonly unshared: boolean;
  /** 同時に開いている、編集できる他のメンバーの数。 */
  readonly editorsOnline: number;
  /** 大きすぎて中継では送れない。 */
  readonly tooLarge: boolean;
};

const sendDelayMs = 200;
const digestDelayMs = 1_000;
// 送り合っている途中の変更が届けば一致するので、問い合わせる前に少し待つ。
const askDelayMs = 2_000;
const answerTimeoutMs = 20_000;

/** 他のメンバーから届いた変更の出どころ。画面が「他の人の変更」を見分けるのにも使う。 */
export const fromMember = Symbol("member");

type PeerState = Peer & {
  digest?: string;
  /** 同じ組み合わせで問い合わせ続けないための記録。 */
  asked?: string;
};
type Digest = {
  readonly value: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly snapshot: Uint8Array<ArrayBuffer>;
};

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const digestOf = async (doc: Y.Doc): Promise<Digest> => {
  const snapshot = new Uint8Array(Y.encodeSnapshot(Y.snapshot(doc)));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", snapshot));
  return { value: toHex(bytes), bytes, snapshot };
};

export const createMemberSync = ({
  sync,
  userId,
  store,
}: {
  readonly sync: DocumentSync;
  readonly userId: string;
  readonly store: DeviceStore;
}) => {
  const { doc, target } = sync;
  const workspaceId = target.id;
  const listeners = new Set<() => void>();
  const peers = new Map<string, PeerState>();
  let status: MemberStatus = {
    connection: "connecting",
    // 共有の記録を読むまで、共有済みと示さない。
    unshared: true,
    editorsOnline: 0,
    tooLarge: false,
  };
  let self: Peer | undefined;
  let closed = false;
  let outgoing: Uint8Array[] = [];
  let version = 0;
  /** いまの内容の要約値。変わったら、数え直すまでなくす。 */
  let mine: Digest | undefined;
  let asking: string | undefined;
  let sendTimer: ReturnType<typeof setTimeout> | undefined;
  let digestTimer: ReturnType<typeof setTimeout> | undefined;
  let askTimer: ReturnType<typeof setTimeout> | undefined;
  let answerTimer: ReturnType<typeof setTimeout> | undefined;

  const setStatus = (next: Partial<MemberStatus>) => {
    if (closed) return;
    const keys = Object.keys(next) as (keyof MemberStatus)[];
    if (keys.every((name) => status[name] === next[name])) return;
    status = { ...status, ...next };
    for (const listener of listeners) listener();
  };

  const canEdit = () => can(self?.role, "edit");
  const isEditor = (peer: PeerState) => can(peer.role, "edit");
  // 揃っていない内容を、正しい内容として渡さない。
  const canGive = () => canEdit() && !isUninitialized(doc) && !isIncomplete(doc);

  const send = (kind: FrameKind, to: string, payload: Uint8Array) => {
    if (payload.byteLength > maxPayloadBytes) {
      setStatus({ tooLarge: true });
      return;
    }
    connection.send(encodeFrame(kind, to, payload));
  };

  const flush = () => {
    clearTimeout(sendTimer);
    sendTimer = undefined;
    if (outgoing.length === 0) return;
    const update = Y.mergeUpdates(outgoing);
    outgoing = [];
    send(frameKind.update, everyone, update);
  };

  const onUpdate = (update: Uint8Array, origin: unknown) => {
    version += 1;
    mine = undefined;
    scheduleDigest();
    if (origin === fromMember) return;
    setStatus({ unshared: true });
    // 端末とDriveから読んだ分は量が多く、相手も持っていることが多い。要約値の違いで揃える。
    if (origin === fromDevice || origin === fromDrive || !canEdit()) return;
    outgoing.push(update);
    sendTimer ??= setTimeout(flush, sendDelayMs);
  };

  // 続けて編集しても先延ばしにしないよう、待っている間は延長しない。
  const scheduleDigest = () => {
    if (!self || closed) return;
    digestTimer ??= setTimeout(() => void announce(), digestDelayMs);
  };

  const announce = async () => {
    const before = version;
    const digest = await digestOf(doc);
    digestTimer = undefined;
    if (closed || !self) return;
    // 計算の間に変わっていたら、数え直す。
    if (version !== before) return scheduleDigest();
    mine = digest;
    // 送っていない変更を含む値だけが、先に届かないようにする。
    flush();
    if (canGive()) send(frameKind.digest, everyone, digest.bytes);
    compare();
  };

  /** 相手の要約値と比べ、共有済みかを決め、違えば1人ずつ問い合わせる。 */
  const compare = () => {
    if (!mine || closed) return;
    const { value, snapshot } = mine;
    const others = [...peers.values()].filter((peer) => isEditor(peer) && peer.digest);
    if (others.some((peer) => peer.userId !== userId && peer.digest === value)) {
      if (status.unshared)
        void Effect.runPromise(Effect.ignore(store.setShared(workspaceId, snapshot)));
      setStatus({ unshared: false });
    }
    if (asking !== undefined || askTimer !== undefined) return;
    if (!others.some((peer) => needsAsk(peer, value))) return;
    if (isUninitialized(doc)) ask();
    else askTimer = setTimeout(ask, askDelayMs);
  };

  const needsAsk = (peer: PeerState, value: string) =>
    peer.digest !== value && peer.asked !== `${peer.digest}:${value}`;

  const ask = () => {
    askTimer = undefined;
    if (!mine || closed || asking !== undefined) return;
    const { value } = mine;
    const peer = [...peers.values()].find(
      (other) => isEditor(other) && other.digest && needsAsk(other, value),
    );
    if (!peer) return;
    peer.asked = `${peer.digest}:${value}`;
    asking = peer.id;
    answerTimer = setTimeout(() => {
      // 返事がなければ後に回し、ほかの相手を先にする。
      peers.delete(peer.id);
      peers.set(peer.id, { ...peer, asked: undefined });
      finishAsking(peer.id);
    }, answerTimeoutMs);
    send(frameKind.ask, peer.id, Y.encodeStateVector(doc));
  };

  const finishAsking = (id: string) => {
    if (asking !== id) return;
    clearTimeout(answerTimer);
    asking = undefined;
    compare();
  };

  const applyFrom = (peer: PeerState, update: Uint8Array) => {
    // 自分の別の端末から届いた分は、他のメンバーが持っているとは限らない。
    let changed = false;
    const mark = () => {
      changed = true;
    };
    doc.on("update", mark);
    try {
      Y.applyUpdate(doc, update, fromMember);
    } finally {
      doc.off("update", mark);
    }
    if (changed && peer.userId === userId) setStatus({ unshared: true });
  };

  const applyAnswer = (peer: PeerState, update: Uint8Array) => {
    // 文書の全体になりうるので、読める内容になることを写しで確かめてから取り込む。
    const trial = new Y.Doc();
    Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(trial, update);
    assertReadable(trial, target.kind, target.id);
    applyFrom(peer, update);
  };

  const onFrame = (data: ArrayBuffer) => {
    const frame = decodeFrame(data);
    const peer = frame && peers.get(frame.id);
    if (!frame || !peer) return;
    const { kind, payload } = frame;
    try {
      if (kind === frameKind.ask) {
        if (canGive()) send(frameKind.answer, peer.id, Y.encodeStateAsUpdate(doc, payload));
        return;
      }
      if (!isEditor(peer)) return;
      if (kind === frameKind.update) applyFrom(peer, payload);
      else if (kind === frameKind.answer) applyAnswer(peer, payload);
      else {
        peer.digest = toHex(payload);
        compare();
      }
    } catch {
      // 読めない変更は取り込まない。内容を含みうるため、ログには出さない。
    } finally {
      if (kind === frameKind.answer) finishAsking(peer.id);
    }
  };

  const countEditors = () => {
    const editors = [...peers.values()].filter((peer) => isEditor(peer) && peer.userId !== userId);
    setStatus({ editorsOnline: new Set(editors.map((peer) => peer.userId)).size });
  };

  // 形式の違う画面とは、互いに読めない内容を渡しうるので揃えない。
  const addPeer = (peer: Peer) => {
    if (peer.format === DOCUMENT_FORMAT) peers.set(peer.id, peer);
  };

  const forget = () => {
    self = undefined;
    mine = undefined;
    asking = undefined;
    outgoing = [];
    peers.clear();
    for (const timer of [sendTimer, digestTimer, askTimer, answerTimer]) clearTimeout(timer);
    sendTimer = digestTimer = askTimer = answerTimer = undefined;
  };

  const connection = createMemberConnection({
    workspaceId,
    userId,
    format: DOCUMENT_FORMAT,
    onFrame,
    onState: (state) => {
      if (state !== "connected") {
        forget();
        countEditors();
      }
      setStatus({ connection: state });
    },
    onNotice: (notice) => {
      if (notice.type === "welcome") {
        self = notice.self;
        for (const peer of notice.peers) addPeer(peer);
        scheduleDigest();
      } else if (notice.type === "joined") {
        addPeer(notice.peer);
        if (mine && canGive()) send(frameKind.digest, notice.peer.id, mine.bytes);
      } else {
        peers.delete(notice.id);
        finishAsking(notice.id);
      }
      countEditors();
    },
  });

  const start = async () => {
    // 端末の内容を読み終えてからつなぐ。読む前の要約値で、全体を問い合わせないため。
    await sync.ready;
    const shared = await Effect.runPromise(
      store.getShared(workspaceId).pipe(Effect.orElseSucceed(() => undefined)),
    );
    if (closed) return;
    const state = new Uint8Array(Y.encodeStateAsUpdate(doc));
    setStatus({ unshared: !containsUpdate(shared ?? nothingSaved, state) });
    doc.on("update", onUpdate);
    connection.connect();
  };
  void start();

  return {
    getStatus: () => status,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    reconnect: connection.reconnect,
    restart: connection.restart,
    close: () => {
      if (closed) return;
      flush();
      closed = true;
      doc.off("update", onUpdate);
      forget();
      connection.close();
      listeners.clear();
    },
  };
};

export type MemberSync = ReturnType<typeof createMemberSync>;
