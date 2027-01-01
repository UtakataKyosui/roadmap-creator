import { createFileRoute } from "@tanstack/react-router";
import { toLogin } from "@/server/oauth";

export const Route = createFileRoute("/oauth/sign-in")({
  server: { handlers: { GET: ({ request }) => toLogin(request) } },
});
