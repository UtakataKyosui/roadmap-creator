import { createFileRoute } from "@tanstack/react-router";
import { handleAuthRequest } from "@/server/auth-handler";

// Better Authのエンドポイント（Googleへの遷移、コールバック、セッション取得、ログアウト、OAuthの認可とトークン）。
export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => handleAuthRequest(request),
      POST: ({ request }) => handleAuthRequest(request),
    },
  },
});
