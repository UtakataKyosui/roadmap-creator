import { and, eq, gt } from "drizzle-orm";
import type { MembershipRole } from "@roadmapper/api-contract/models";
import { can } from "@roadmapper/domain/permissions";
import { authSessions, memberships } from "../../db/schema";
import {
  decodeFrame,
  everyone,
  frameKind,
  readdress,
  type CloseReason,
  type Notice,
  type Peer,
} from "@/relay/protocol";
import type { Db } from "./db";

// 1つのワークスペースの、つながっている画面どうしの中継。Durable Objectの中で動く。
// 文書は作らず、中身を読まず、保存もログへの出力もしない。

/** 中継に使うWebSocketの機能。attachmentは休止の間も残る。 */
export type RelaySocket = {
  readonly readyState: number;
  send: (data: string | Uint8Array<ArrayBuffer>) => void;
  close: (code: number, reason: string) => void;
  serializeAttachment: (value: unknown) => void;
  deserializeAttachment: () => unknown;
};

export type Visitor = {
  readonly userId: string;
  /** ログインのセッション。開発用ユーザーにはない。 */
  readonly sessionId: string | undefined;
  readonly format: number;
};

type Connection = Visitor & {
  readonly id: string;
  /** 確かめるまではなし。その間は中継しない。 */
  readonly role?: MembershipRole;
  /** 最後に役割を確かめた時刻。 */
  readonly checkedAt: number;
};

export type Access = {
  readonly roles: ReadonlyMap<string, MembershipRole>;
  readonly sessions: ReadonlySet<string>;
};

/** ワークスペースの現在の役割と、有効なログイン。 */
export const findAccess = async (db: Db, workspaceId: string, now = new Date()) => {
  const roles = await db
    .select({ userId: memberships.userId, role: memberships.role })
    .from(memberships)
    .where(eq(memberships.workspaceId, workspaceId));
  const sessions = await db
    .select({ id: authSessions.id })
    .from(authSessions)
    .innerJoin(memberships, eq(memberships.userId, authSessions.userId))
    .where(and(eq(memberships.workspaceId, workspaceId), gt(authSessions.expiresAt, now)));
  return {
    roles: new Map(roles.map(({ userId, role }) => [userId, role])),
    sessions: new Set(sessions.map(({ id }) => id)),
  } satisfies Access;
};

const openState = 1;
const maxPerUser = 20;
const maxConnections = 200;
// 画面は変更を0.2秒ごとにまとめて送る。普通の利用では届かない値にする。
const limitWindowMs = 10_000;
const maxFramesPerWindow = 400;
const maxBytesPerWindow = 96 * 1024 * 1024;
/** 役割を確かめられないまま、中継を続ける上限。 */
const maxUncheckedMs = 15 * 60_000;
const closeCode = 4000;

/** 閉じた通知が相手に届かないことがあるため、理由を先に通信で送ってから閉じる。 */
export const closeWith = (socket: Pick<RelaySocket, "send" | "close">, reason: CloseReason) => {
  try {
    socket.send(JSON.stringify({ type: "closing", reason } satisfies Notice));
    socket.close(closeCode, reason);
  } catch {
    // すでに閉じている。
  }
};

const toPeer = ({ id, userId, format, role }: Connection & { role: MembershipRole }): Peer => ({
  id,
  userId,
  format,
  role,
});

export const createRelayRoom = ({
  sockets,
  access,
}: {
  readonly sockets: () => readonly RelaySocket[];
  readonly access: () => Promise<Access>;
}) => {
  const usage = new Map<string, { since: number; frames: number; bytes: number }>();

  const read = (socket: RelaySocket) => socket.deserializeAttachment() as Connection | null;
  const connections = () =>
    sockets().flatMap((socket) => {
      const connection = read(socket);
      return connection && socket.readyState === openState ? [{ socket, connection }] : [];
    });
  const admitted = () =>
    connections().flatMap(({ socket, connection: { role, ...rest } }) =>
      role ? [{ socket, peer: toPeer({ ...rest, role }) }] : [],
    );

  // 切れかけの相手に送れなくても、ほかの相手には届ける。
  const send = (socket: RelaySocket, data: string | Uint8Array<ArrayBuffer>) => {
    try {
      socket.send(data);
    } catch {
      // 相手の切断は、別に知らせが来る。
    }
  };
  const notify = (socket: RelaySocket, notice: Notice) => send(socket, JSON.stringify(notice));

  const leave = (socket: RelaySocket) => {
    const connection = read(socket);
    if (!connection) return;
    socket.serializeAttachment(null);
    usage.delete(connection.id);
    if (!connection.role) return;
    for (const other of admitted()) {
      if (other.socket !== socket) notify(other.socket, { type: "left", id: connection.id });
    }
  };

  const close = (socket: RelaySocket, reason: CloseReason) => {
    leave(socket);
    closeWith(socket, reason);
  };

  const admit = (socket: RelaySocket, connection: Connection, role: MembershipRole) => {
    const self = toPeer({ ...connection, role });
    const others = admitted();
    socket.serializeAttachment({ ...connection, role, checkedAt: Date.now() });
    notify(socket, { type: "welcome", self, peers: others.map(({ peer }) => peer) });
    for (const other of others) notify(other.socket, { type: "joined", peer: self });
  };

  const checkOnce = async () => {
    let current: Access;
    try {
      current = await access();
    } catch (error) {
      console.error("中継の役割を確認できませんでした", error);
      for (const { socket, connection } of connections()) {
        if (!connection.role || Date.now() - connection.checkedAt > maxUncheckedMs) {
          close(socket, "retry");
        }
      }
      return;
    }
    for (const { socket, connection } of connections()) {
      const role = current.roles.get(connection.userId);
      if (!role) close(socket, "removed");
      else if (connection.sessionId && !current.sessions.has(connection.sessionId)) {
        close(socket, "signed_out");
      } else if (!connection.role) admit(socket, connection, role);
      else if (connection.role !== role) close(socket, "role_changed");
      else socket.serializeAttachment({ ...connection, checkedAt: Date.now() });
    }
  };

  // 確認は1つずつ行う。重なると、先に読んだ古い役割で、後から読んだ結果を上書きしうる。
  let last = Promise.resolve();
  let queued: Promise<void> | undefined;
  /** つながっている全員の役割を確かめ直す。呼んだ後に読んだ結果で判断する。 */
  const check = () => {
    queued ??= last = last.then(() => {
      queued = undefined;
      return checkOnce();
    });
    return queued;
  };

  const exceeded = (id: string, bytes: number) => {
    const now = Date.now();
    const before = usage.get(id);
    const used =
      before && now - before.since < limitWindowMs ? before : { since: now, frames: 0, bytes: 0 };
    used.frames += 1;
    used.bytes += bytes;
    usage.set(id, used);
    return used.frames > maxFramesPerWindow || used.bytes > maxBytesPerWindow;
  };

  return {
    /** これ以上つなげないか。 */
    isFull: (userId: string) => {
      const all = connections();
      return (
        all.length >= maxConnections ||
        all.filter(({ connection }) => connection.userId === userId).length >= maxPerUser
      );
    },

    /** つないだ画面を加える。役割を確かめてから中継を始める。 */
    join: (socket: RelaySocket, visitor: Visitor) => {
      const connection: Connection = { ...visitor, id: crypto.randomUUID(), checkedAt: 0 };
      socket.serializeAttachment(connection);
      return check();
    },

    receive: (socket: RelaySocket, data: string | ArrayBuffer) => {
      const connection = read(socket);
      if (!connection?.role || socket.readyState !== openState) return;
      const frame = typeof data === "string" ? undefined : decodeFrame(data);
      if (typeof data === "string" || !frame || exceeded(connection.id, data.byteLength)) {
        close(socket, "limit");
        return;
      }
      // 閲覧者からは、足りない変更の問い合わせだけを通す。
      if (!can(connection.role, "edit") && frame.kind !== frameKind.ask) return;
      const message = readdress(data, connection.id);
      for (const other of admitted()) {
        if (other.socket === socket) continue;
        if (frame.id === everyone || frame.id === other.peer.id) send(other.socket, message);
      }
    },

    leave,
    check,
    isEmpty: () => connections().length === 0,
  };
};

export type RelayRoom = ReturnType<typeof createRelayRoom>;
