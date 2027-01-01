import { createFileRoute } from "@tanstack/react-router";
import { withAuth } from "@/server/auth-handler";
import { readAuthConfig } from "@/server/better-auth";
import { database } from "@/server/database";
import { startDriveConnection } from "@/server/drive-connection";

export const Route = createFileRoute("/drive/connect")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withAuth((auth) => startDriveConnection(database, auth, readAuthConfig(), request)),
    },
  },
});
