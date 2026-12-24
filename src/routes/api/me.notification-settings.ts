import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle, readJson } from "@/server/http";
import { getNotificationSettings, updateNotificationSettings } from "@/server/notifications";

export const Route = createFileRoute("/api/me/notification-settings")({
  server: {
    handlers: {
      GET: () => handle((actorId) => getNotificationSettings(db, actorId)),
      PUT: ({ request }) =>
        handle(async (actorId) => updateNotificationSettings(db, actorId, await readJson(request))),
    },
  },
});
