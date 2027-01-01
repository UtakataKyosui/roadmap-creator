import { createFileRoute } from "@tanstack/react-router";
import { toConsent } from "@/server/oauth";

export const Route = createFileRoute("/oauth/approve")({
  server: { handlers: { GET: ({ request }) => toConsent(request) } },
});
