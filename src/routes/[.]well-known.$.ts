import { createFileRoute } from "@tanstack/react-router";
import { handleAuthRequest } from "@/server/auth-handler";

// OAuthの接続情報（/.well-known/oauth-protected-resource と oauth-authorization-server）。
// 応答はBetter Authが作る。該当しないパスは404になる。
export const Route = createFileRoute("/.well-known/$")({
  server: { handlers: { GET: ({ request }) => handleAuthRequest(request) } },
});
