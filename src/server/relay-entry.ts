import { z } from "zod";
import { expectedUserParam, formatParam, type CloseReason } from "@/relay/protocol";
import { assertIds, requireMember } from "./access";
import { resolveActorId } from "./auth";
import { ensureAuthProfile } from "./auth-profile";
import { getAuth } from "./better-auth";
import type { Db } from "./db";
import { forbidden, HttpError, toErrorResponse } from "./errors";
import type { Visitor } from "./relay-room";

// 中継への接続の入口。TanStack Startのルートは101の応答を返せないため、その手前で受ける。
// 共通の検査（request-guard.ts）を通らないので、送信元、ログイン、所属をここで必ず確かめる。

/** 中継への接続の要求なら、ワークスペースのID。違えば通常の処理に任せる。 */
export const relayTarget = (request: Request) => {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return undefined;
  return /^\/api\/workspaces\/([^/]+)\/relay$/.exec(new URL(request.url).pathname)?.[1];
};

const visitorHeader = "x-relay-visitor";

const visitorSchema = z.object({
  userId: z.string(),
  sessionId: z.string().optional(),
  format: z.number().int().positive(),
});

/** 入口が確かめた利用者を、Durable Objectに渡す要求。Cookieは渡さない。 */
const toRelayRequest = (request: Request, visitor: Visitor) =>
  new Request(request.url, {
    headers: { upgrade: "websocket", [visitorHeader]: JSON.stringify(visitor) },
  });

export const readVisitor = (request: Request): Visitor => {
  const visitor = visitorSchema.parse(JSON.parse(request.headers.get(visitorHeader) ?? "null"));
  return { ...visitor, sessionId: visitor.sessionId };
};

export const connectToRelay = async (
  db: Db,
  request: Request,
  workspaceId: string,
  connect: (request: Request) => Promise<Response>,
  /** つないですぐ、理由を知らせて閉じる。画面は、つながる前に断られた理由を読めないため。 */
  refuse: (reason: CloseReason) => Response,
) => {
  let refusal: CloseReason | undefined;
  try {
    const url = new URL(request.url);
    // ブラウザーは、別のサイトからの接続でもCookieを送る。
    if (request.headers.get("origin") !== url.origin) throw forbidden();
    const format = Number(url.searchParams.get(formatParam));
    if (!Number.isInteger(format) || format < 1) throw forbidden();
    assertIds(workspaceId);

    refusal = "signed_out";
    let sessionId: string | undefined;
    const userId = await resolveActorId({
      readSession: async () => {
        const session = await getAuth().api.getSession({ headers: request.headers });
        if (!session) return null;
        sessionId = session.session.id;
        await ensureAuthProfile(db, session.user.id);
        return session.user.id;
      },
    });
    // 別のタブで利用者が替わっていたら、前の人の内容を別の人として送らせない。
    if (url.searchParams.get(expectedUserParam) !== userId) throw forbidden();

    refusal = "removed";
    await requireMember(db, workspaceId, userId);
    return await connect(toRelayRequest(request, { userId, sessionId, format }));
  } catch (error) {
    // DBの障害などは、つなぎ直せば直りうるので、断ったことにしない。
    return refusal && error instanceof HttpError ? refuse(refusal) : toErrorResponse(error);
  }
};
