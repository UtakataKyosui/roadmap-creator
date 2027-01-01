import { z } from "zod";
import type { MembershipRole } from "@roadmapper/api-contract/models";

// メンバー同士の同期で、画面とWorkerの両方が使う通信の形式。
// 内容は [種類 1バイト][相手のID 16バイト][中身] のバイト列で送り、中継は中身を読まない。
// 送るときのIDは宛先（全員ならeveryone）、届いたときのIDは送り主。

export const relayPath = (workspaceId: string) => `/api/workspaces/${workspaceId}/relay`;

/** 利用者が入れ替わっていたら接続させないための、画面が考えている利用者。 */
export const expectedUserParam = "user";
export const formatParam = "format";

export const frameKind = {
  /** 足りない変更の問い合わせ。中身は手元の状態（Y.encodeStateVector）。 */
  ask: 0,
  /** 問い合わせへの返事。中身は変更。 */
  answer: 1,
  /** 新しい変更。 */
  update: 2,
  /** 手元の内容の要約値。同じ値なら、同じ内容を持っている。 */
  digest: 3,
} as const;
export type FrameKind = (typeof frameKind)[keyof typeof frameKind];

const kinds: readonly number[] = Object.values(frameKind);
const headerBytes = 17;
/** WorkersがWebSocketで受け取れる上限。 */
export const maxFrameBytes = 32 * 1024 * 1024;
export const maxPayloadBytes = maxFrameBytes - headerBytes;

export const everyone = "00000000-0000-0000-0000-000000000000";

const writeId = (frame: Uint8Array, id: string) => {
  const hex = id.replaceAll("-", "");
  for (let i = 0; i < 16; i += 1) {
    frame[1 + i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
};

export const encodeFrame = (kind: FrameKind, id: string, payload: Uint8Array) => {
  const frame = new Uint8Array(headerBytes + payload.byteLength);
  frame[0] = kind;
  writeId(frame, id);
  frame.set(payload, headerBytes);
  return frame;
};

/** 形式に合わなければundefined。中身は写さず、同じ領域を指す。 */
export const decodeFrame = (data: ArrayBuffer) => {
  const frame = new Uint8Array(data);
  const kind = frame[0];
  if (kind === undefined || frame.byteLength < headerBytes || !kinds.includes(kind)) {
    return undefined;
  }
  const hex = Array.from(frame.subarray(1, headerBytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const id = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  return { kind: kind as FrameKind, id, payload: frame.subarray(headerBytes) };
};

/** 中身を写さずに、宛先を送り主に書き換える。 */
export const readdress = (data: ArrayBuffer, sender: string) => {
  const frame = new Uint8Array(data);
  writeId(frame, sender);
  return frame;
};

const peerSchema = z.object({
  id: z.string(),
  userId: z.string(),
  role: z.enum(["owner", "admin", "member", "viewer"]) satisfies z.ZodType<MembershipRole>,
  /** その画面が扱える文書の形式。 */
  format: z.number(),
});
export type Peer = z.output<typeof peerSchema>;

const closeReasonSchema = z.enum([
  /** 役割が変わった。つなぎ直せば新しい役割で続けられる。 */
  "role_changed",
  /** メンバーではなくなったか、ワークスペースがなくなった。 */
  "removed",
  "signed_out",
  /** 送りすぎ、または形式の誤り。 */
  "limit",
  /** 役割を確かめられない。時間をおいてつなぎ直す。 */
  "retry",
]);
export type CloseReason = z.output<typeof closeReasonSchema>;

// 中継自身からの知らせ。内容は含まない。
const noticeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("welcome"), self: peerSchema, peers: z.array(peerSchema) }),
  z.object({ type: z.literal("joined"), peer: peerSchema }),
  z.object({ type: z.literal("left"), id: z.string() }),
  z.object({ type: z.literal("closing"), reason: closeReasonSchema }),
]);
export type Notice = z.output<typeof noticeSchema>;

export const parseNotice = (text: string): Notice | undefined => {
  try {
    return noticeSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
};

// 切れたことに気づかない接続を見つけるための確認。Durable Objectを起こさずに自動で返す。
export const ping = "ping";
export const pong = "pong";
