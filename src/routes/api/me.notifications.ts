import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle } from "@/server/http";
import { listNotifications } from "@/server/notifications";

export const Route = createFileRoute("/api/me/notifications")({
  server: {
    handlers: {
      GET: ({ request }) =>
        handle((actorId) => listNotifications(db, actorId, new URL(request.url).searchParams)),
    },
  },
});
