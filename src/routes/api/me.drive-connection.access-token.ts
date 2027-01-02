import { createFileRoute } from "@tanstack/react-router";
import { readAuthConfig } from "@/server/better-auth";
import { database as db } from "@/server/database";
import { createDriveAccessToken } from "@/server/drive-connection";
import { handle } from "@/server/http";

export const Route = createFileRoute("/api/me/drive-connection/access-token")({
  server: {
    handlers: {
      POST: async () => {
        const response = await handle((actorId) =>
          createDriveAccessToken(db, readAuthConfig, actorId),
        );
        response.headers.set("cache-control", "no-store");
        return response;
      },
    },
  },
});
