import { createFileRoute } from "@tanstack/react-router";
import { withAuth } from "@/server/auth-handler";
import { database } from "@/server/database";
import { handleMcpRequest } from "@/server/mcp";

const handle = ({ request }: { request: Request }) =>
  withAuth((auth) => handleMcpRequest(database, auth, request));

// リモートMCPの入口（docs/mcp.md）。GETとDELETEはセッションを持つ接続の操作で、認証の後に405を返す。
export const Route = createFileRoute("/mcp")({
  server: { handlers: { GET: handle, POST: handle, DELETE: handle } },
});
