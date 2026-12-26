import { createFileRoute } from "@tanstack/react-router";
import { toAuthorize } from "@/server/oauth";

export const Route = createFileRoute("/oauth/continue")({
  server: { handlers: { GET: ({ request }) => toAuthorize(request) } },
});
