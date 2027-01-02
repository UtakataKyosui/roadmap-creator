import handler from "@tanstack/react-start/server-entry";
import { DurableObject } from "cloudflare:workers";
import { ping, pong, type CloseReason } from "./relay/protocol";
import { database } from "./server/database";
import { connectToRelay, readVisitor, relayTarget } from "./server/relay-entry";
import { closeWith, createRelayRoom, findAccess } from "./server/relay-room";

// Workerの入口（void.config.tsのmain）。中継への接続だけを先に受け、ほかは画面とAPIに任せる。

const recheckMs = 5 * 60_000;

/** ワークスペースごとの中継。保存領域には、次に役割を確かめる時刻だけを置く。 */
export class WorkspaceRelay extends DurableObject<Cloudflare.Env> {
  private readonly room = createRelayRoom({
    sockets: () => this.ctx.getWebSockets(),
    access: () => findAccess(database, this.ctx.id.name ?? ""),
  });

  constructor(...args: ConstructorParameters<typeof DurableObject<Cloudflare.Env>>) {
    super(...args);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(ping, pong));
  }

  override async fetch(request: Request) {
    const visitor = readVisitor(request);
    if (this.room.isFull(visitor.userId)) return new Response(null, { status: 429 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + recheckMs);
    }
    await this.room.join(server, visitor);
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    this.room.receive(socket, data);
  }

  override webSocketClose(socket: WebSocket) {
    this.room.leave(socket);
    // この互換日では、こちらからも閉じないと、相手には異常な切断に見える。
    socket.close();
  }

  override webSocketError(socket: WebSocket) {
    this.room.leave(socket);
  }

  override async alarm() {
    await this.room.check();
    if (!this.room.isEmpty()) await this.ctx.storage.setAlarm(Date.now() + recheckMs);
  }

  /** D1の役割や所属が変わった後に呼ぶ。 */
  async recheck() {
    await this.room.check();
  }
}

const refuse = (reason: CloseReason) => {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  closeWith(server, reason);
  return new Response(null, { status: 101, webSocket: client });
};

export default {
  ...handler,
  fetch: (...args: Parameters<ExportedHandlerFetchHandler<Cloudflare.Env>>) => {
    const [request, env] = args;
    const workspaceId = relayTarget(request);
    if (workspaceId === undefined)
      return handler.fetch(...(args as unknown as Parameters<typeof handler.fetch>));
    return connectToRelay(
      database,
      request,
      workspaceId,
      (relayRequest) => env.WORKSPACE_RELAY.getByName(workspaceId).fetch(relayRequest),
      refuse,
    );
  },
};
