import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle, readJson } from "@/server/http";
import { removeWorkspaceMember, updateWorkspaceMember } from "@/server/members";
import { notifyRelay } from "@/server/relay-notify";

export const Route = createFileRoute("/api/workspaces/$workspaceId/members/$userId")({
  server: {
    handlers: {
      PATCH: ({ request, params }) =>
        handle(async (actorId) => {
          const member = await updateWorkspaceMember(
            db,
            actorId,
            params.workspaceId,
            params.userId,
            await readJson(request),
          );
          await notifyRelay(params.workspaceId);
          return member;
        }),
      DELETE: ({ params }) =>
        handle(async (actorId) => {
          await removeWorkspaceMember(db, actorId, params.workspaceId, params.userId);
          await notifyRelay(params.workspaceId);
        }, 204),
    },
  },
});
