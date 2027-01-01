import { createFileRoute } from "@tanstack/react-router";
import { withAuth } from "@/server/auth-handler";
import { toAuthorize } from "@/server/oauth";

export const Route = createFileRoute("/oauth/continue")({
  server: {
    handlers: {
      GET: ({ request }) =>
        withAuth(async (auth) => {
          const { secret } = await auth.$context;
          const current = await auth.api.getSession({ headers: request.headers });
          return toAuthorize(request, secret, current?.session.createdAt);
        }),
    },
  },
});
