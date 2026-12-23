import { createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { forbidden, toErrorResponse } from "./errors";

// script-srcは、SSRが出力するインラインスクリプトにnonceが要るため含めない。
export const securityHeaders = [
  ["Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["X-Content-Type-Options", "nosniff"],
] as const;

const isGuardedApiRequest = (request: Request) => {
  const { pathname } = new URL(request.url);
  return (
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    pathname.startsWith("/api/") &&
    // Better Authは自分でOriginを検査する。
    !pathname.startsWith("/api/auth/")
  );
};

const securityHeadersMiddleware = createMiddleware().server(({ next }) => {
  for (const [name, value] of securityHeaders) setResponseHeader(name, value);
  return next();
});

// 状態を変えるAPIは同じオリジンからだけ受け付ける。
// ブラウザーは必ず送信元を示すため、送信元のヘッダーが一つもないもの（SSRやCLI）は通す。
const apiOriginMiddleware = createCsrfMiddleware({
  filter: ({ request }) => isGuardedApiRequest(request),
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
  apiOriginMiddleware,
  serverFnOriginMiddleware,
];
