import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle, readJson } from "@/server/http";
import { createLabel } from "@/server/labels";
import { listLabels } from "@/server/workspaces";

export const Route = createFileRoute("/api/workspaces/$workspaceId/labels")({
  server: {
    handlers: {
      GET: ({ params }) => handle((actorId) => listLabels(db, actorId, params.workspaceId)),
      POST: ({ request, params }) =>
        handle(
          async (actorId) => createLabel(db, actorId, params.workspaceId, await readJson(request)),
          201,
        ),
    },
  },
});
