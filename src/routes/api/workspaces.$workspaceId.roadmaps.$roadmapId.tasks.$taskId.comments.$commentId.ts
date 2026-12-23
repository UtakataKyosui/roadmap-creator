import { createFileRoute } from "@tanstack/react-router";
import { deleteComment } from "@/server/comments";
import { database as db } from "@/server/database";
import { handle } from "@/server/http";

export const Route = createFileRoute(
  "/api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks/$taskId/comments/$commentId",
)({
  server: {
    handlers: {
      DELETE: ({ params }) =>
        handle((actorId) => deleteComment(db, actorId, params, params.commentId), 204),
    },
  },
});
