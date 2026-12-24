import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle } from "@/server/http";
import { markNotificationRead } from "@/server/notifications";

export const Route = createFileRoute("/api/me/notifications/$notificationId/read")({
  server: {
    handlers: {
      POST: ({ params }) =>
        handle((actorId) => markNotificationRead(db, actorId, params.notificationId), 204),
    },
  },
});
