import { createFileRoute } from "@tanstack/react-router";
import { createComment, listComments } from "@/server/comments";
import { database as db } from "@/server/database";
import { handle, readJson } from "@/server/http";

export const Route = createFileRoute(
  "/api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks/$taskId/comments",
)({
  server: {
    handlers: {
      GET: ({ params }) => handle((actorId) => listComments(db, actorId, params)),
      POST: ({ request, params }) =>
        handle(async (actorId) => createComment(db, actorId, params, await readJson(request)), 201),
    },
  },
});
