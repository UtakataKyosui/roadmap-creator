import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle, readJson } from "@/server/http";
import { getMe, updateMe } from "@/server/profile";

export const Route = createFileRoute("/api/me")({
  server: {
    handlers: {
      GET: () => handle((actorId) => getMe(db, actorId)),
      PATCH: ({ request }) =>
        handle(async (actorId) => updateMe(db, actorId, await readJson(request))),
    },
  },
});
