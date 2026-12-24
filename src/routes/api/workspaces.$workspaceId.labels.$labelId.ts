import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle, readJson } from "@/server/http";
import { deleteLabel, updateLabel } from "@/server/labels";

export const Route = createFileRoute("/api/workspaces/$workspaceId/labels/$labelId")({
  server: {
    handlers: {
      PATCH: ({ request, params }) =>
        handle(async (actorId) =>
          updateLabel(db, actorId, params.workspaceId, params.labelId, await readJson(request)),
        ),
      DELETE: ({ params }) =>
        handle((actorId) => deleteLabel(db, actorId, params.workspaceId, params.labelId), 204),
    },
  },
});
