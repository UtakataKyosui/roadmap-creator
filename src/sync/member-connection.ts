import {
  expectedUserParam,
  formatParam,
  parseNotice,
  ping,
  pong,
  relayPath,
  type CloseReason,
  type Notice,
} from "@/relay/protocol";

// 中継へのWebSocketを保つ。切れたら間隔を延ばしながらつなぎ直す。

const retryBaseMs = 1_000;
const retryMaxMs = 60_000;
const openTimeoutMs = 15_000;
const pingMs = 30_000;
const pongTimeoutMs = 10_000;
// これより長く続いた接続が切れたら、間隔を最初に戻す。
const stableMs = 30_000;

export type ConnectionState =
  | "connecting"
  | "connected"
  /** 切れている。自動でつなぎ直す。 */
  | "offline"
  /** メンバーではないため、つなぎ直さない。 */
  | "removed"
  /** ログインが切れた。自動ではつなぎ直さず、画面に戻ったときなどに確かめ直す。 */
  | "signed_out";

const openSocket = (workspaceId: string, userId: string, format: number) => {
  const url = new URL(relayPath(workspaceId), window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set(expectedUserParam, userId);
  url.searchParams.set(formatParam, String(format));
  return new WebSocket(url);
};

export const createMemberConnection = ({
  workspaceId,
  userId,
  format,
  onState,
  onNotice,
  onFrame,
}: {
  readonly workspaceId: string;
  readonly userId: string;
  readonly format: number;
  readonly onState: (state: ConnectionState) => void;
  readonly onNotice: (notice: Exclude<Notice, { type: "closing" }>) => void;
  readonly onFrame: (data: ArrayBuffer) => void;
}) => {
  let socket: WebSocket | undefined;
  let welcomedAt: number | undefined;
  let retries = 0;
  let stopped = false;
  let signedOut = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let watchTimer: ReturnType<typeof setTimeout> | undefined;

  const watch = (ms: number, run: () => void) => {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(run, ms);
  };

  const sendPing = () => {
    if (socket?.readyState !== WebSocket.OPEN) return disconnect();
    socket.send(ping);
    watch(pongTimeoutMs, () => disconnect());
  };

  const discard = () => {
    clearTimeout(watchTimer);
    const old = socket;
    socket = undefined;
    if (!old) return;
    // 閉じた通知は届かないことがあるため、待たずに手放す。
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    old.close();
  };

  const disconnect = (reason?: CloseReason) => {
    discard();
    if (stopped) return;
    if (welcomedAt !== undefined && Date.now() - welcomedAt > stableMs) retries = 0;
    welcomedAt = undefined;
    stopped = reason === "removed";
    signedOut = reason === "signed_out";
    if (reason === "removed" || reason === "signed_out") return onState(reason);
    onState("offline");
    // 中継の再起動などで全員が同時に切れても、一斉につなぎ直さないようにずらす。
    const delay = Math.min(retryBaseMs * 2 ** retries, retryMaxMs);
    retries += 1;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, delay * (0.5 + Math.random() / 2));
  };

  const connect = () => {
    clearTimeout(retryTimer);
    if (stopped || socket) return;
    // ログインを確かめ直す間は、ログインを求める表示を消さない。
    if (!signedOut) onState("connecting");
    socket = openSocket(workspaceId, userId, format);
    socket.binaryType = "arraybuffer";
    watch(openTimeoutMs, () => disconnect());
    socket.onclose = () => disconnect();
    socket.onerror = () => disconnect();
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data !== "string") return onFrame(data);
      if (data === pong) return watch(pingMs, sendPing);
      const notice = parseNotice(data);
      if (!notice) return;
      if (notice.type === "closing") return disconnect(notice.reason);
      if (notice.type === "welcome") {
        welcomedAt = Date.now();
        signedOut = false;
        watch(pingMs, sendPing);
        onState("connected");
      }
      onNotice(notice);
    };
  };

  return {
    connect,
    /**
     * 通信が戻ったとき、画面に戻ったとき、利用者がもう一度保存するときに呼ぶ。
     * つながっていれば、切れていないかを確かめる。ログインが切れていれば、別のタブでログインしたかを確かめ直す。
     */
    reconnect: () => {
      if (stopped) return;
      if (welcomedAt !== undefined) return sendPing();
      if (socket) return;
      retries = 0;
      connect();
    },
    /** いまの接続を切ってつなぎ直し、入口でログインとメンバーかを確かめ直させる。 */
    restart: () => {
      if (stopped || !socket) return;
      disconnect();
    },
    send: (frame: Uint8Array<ArrayBuffer>) => {
      if (welcomedAt !== undefined && socket?.readyState === WebSocket.OPEN) socket.send(frame);
    },
    close: () => {
      stopped = true;
      clearTimeout(retryTimer);
      discard();
    },
  };
};
