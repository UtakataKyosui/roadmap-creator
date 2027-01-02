import { createRelayRoom, findAccess, type RelaySocket } from "../relay-room";
import type { Db } from "../db";

// Durable Objectの代わりに、中継をテストの中で動かす。

/** 中継側のWebSocket。相手へ送る内容をdeliverに渡す。 */
export const createServerSocket = (
  deliver: (data: string | ArrayBuffer) => void,
  onClose: () => void = () => {},
) => {
  let attachment: unknown = null;
  const socket = {
    readyState: 1,
    send: (data: string | Uint8Array<ArrayBuffer>) => {
      if (socket.readyState !== 1) throw new Error("閉じた接続に送った");
      deliver(typeof data === "string" ? data : data.slice().buffer);
    },
    close: () => {
      if (socket.readyState === 3) return;
      socket.readyState = 3;
      onClose();
    },
    // 休止をまたいで残るのは写し。渡した後の変更は反映されない。
    serializeAttachment: (value: unknown) => {
      attachment = structuredClone(value);
    },
    deserializeAttachment: () => structuredClone(attachment),
  } satisfies RelaySocket;
  return socket;
};

export const createTestRoom = (db: Db, workspaceId: string) => {
  const sockets: ReturnType<typeof createServerSocket>[] = [];
  const room = createRelayRoom({
    sockets: () => sockets,
    access: () => findAccess(db, workspaceId),
  });
  return { room, sockets };
};
