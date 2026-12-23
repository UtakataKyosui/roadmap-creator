import { createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { forbidden, toErrorResponse } from "./errors";

// script-srcは、SSRが出力するインラインスクリプトにnonceが要るため含めない。
export const securityHeaders = [
  ["Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["X-Content-Type-Options", "nosniff"],
] as const;

// ルーターは大文字小文字を区別せず、%61のような表記も復号して経路を選ぶ。
// 「/api/で始まるか」で対象を選ぶと別の綴りが漏れるため、状態を変える要求はすべて対象にする。
const isGuardedRequest = (request: Request) =>
  request.method !== "GET" &&
  request.method !== "HEAD" &&
  // Better Authは自分でOriginを検査する。綴りが違うものは除外せず、検査する側に倒す。
  !new URL(request.url).pathname.startsWith("/api/auth/");

const securityHeadersMiddleware = createMiddleware().server(({ next }) => {
  for (const [name, value] of securityHeaders) setResponseHeader(name, value);
  return next();
});

// 状態を変える要求は同じオリジンからだけ受け付ける。
// ブラウザーは必ず送信元を示すため、送信元のヘッダーが一つもないもの（SSRやCLI）は通す。
const originMiddleware = createCsrfMiddleware({
  filter: ({ request }) => isGuardedRequest(request),
  allowRequestsWithoutOriginCheck: true,
  failureResponse: () => toErrorResponse(forbidden()),
});

// src/start.tsを置くと、サーバー関数を守る既定の検査が外れる。同じ設定で明示する。
const serverFnOriginMiddleware = createCsrfMiddleware({
  filter: ({ handlerType }) => handlerType === "serverFn",
});

// ヘッダーを先に設定し、拒否した応答にも付ける。
export const requestGuards = [
  securityHeadersMiddleware,
  originMiddleware,
  serverFnOriginMiddleware,
];
