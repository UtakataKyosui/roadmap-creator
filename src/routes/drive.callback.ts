import { createFileRoute } from "@tanstack/react-router";
import { withAuth } from "@/server/auth-handler";
import { readAuthConfig } from "@/server/better-auth";
import { database } from "@/server/database";
import { finishDriveConnection } from "@/server/drive-connection";

// Google Cloudに、承認済みのリダイレクトURIとして登録する。
export const Route = createFileRoute("/drive/callback")({
  server: {
    handlers: {
      GET: ({ request }) =>
        withAuth((auth) => finishDriveConnection(database, auth, readAuthConfig(), request)),
    },
  },
});
