import { createFileRoute } from "@tanstack/react-router";
import { database as db } from "@/server/database";
import { deleteDriveConnection, getDriveConnection } from "@/server/drive-connection";
import { handle } from "@/server/http";

export const Route = createFileRoute("/api/me/drive-connection")({
  server: {
    handlers: {
      GET: () => handle((actorId) => getDriveConnection(db, actorId)),
      DELETE: () => handle((actorId) => deleteDriveConnection(db, actorId), 204),
    },
  },
});
