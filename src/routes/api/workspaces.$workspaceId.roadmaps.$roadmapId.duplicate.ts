import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { handle, readJson } from "@/server/http";
import { duplicateRoadmap } from "@/server/roadmaps";

export const Route = createFileRoute("/api/workspaces/$workspaceId/roadmaps/$roadmapId/duplicate")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        handle(
          async (actorId) =>
            duplicateRoadmap(
              db,
              actorId,
              params.workspaceId,
              params.roadmapId,
              await readJson(request),
            ),
          201,
        ),
    },
  },
});
