import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle, readJson } from "@/server/http";
import { removeWorkspaceMember, updateWorkspaceMember } from "@/server/members";

export const Route = createFileRoute("/api/workspaces/$workspaceId/members/$userId")({
  server: {
    handlers: {
      PATCH: ({ request, params }) =>
        handle(async (actorId) =>
          updateWorkspaceMember(
            db,
            actorId,
            params.workspaceId,
            params.userId,
            await readJson(request),
          ),
        ),
      DELETE: ({ params }) =>
        handle(
          (actorId) => removeWorkspaceMember(db, actorId, params.workspaceId, params.userId),
          204,
        ),
    },
  },
});
