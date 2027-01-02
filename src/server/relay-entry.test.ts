import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { connectToRelay, readVisitor, relayTarget } from "./relay-entry";
import type { CloseReason } from "@/relay/protocol";
import { createTestDb, otherUserId, otherWorkspaceId, seedTestDb } from "./testing/test-db";

const { userId, workspaceId } = devFixtures;
const origin = "https://app.example.com";

vi.mock("void/db", () => ({ db: {} }));
vi.mock("void/env", () => ({ env: {} }));
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeaders: () => new Headers() }));
vi.mock("./better-auth", () => ({
  AuthNotConfiguredError: class extends Error {},
  getAuth: () => ({
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        const user = headers.get("cookie");
        return user ? { user: { id: user }, session: { id: `session-${user}` } } : null;
      },
    },
  }),
}));

let db: ReturnType<typeof createTestDb>["db"];
beforeEach(() => {
  const testDb = createTestDb();
  seedTestDb(testDb.sqlite);
  ({ db } = testDb);
});

const attempt = async ({
  from = origin,
  cookie = userId as string,
  user = userId as string,
  format = "1",
  workspace = workspaceId as string,
  headers = {} as Record<string, string>,
} = {}) => {
  const request = new Request(
    `${origin}/api/workspaces/${workspace}/relay?user=${user}&format=${format}`,
    {
      headers: {
        upgrade: "websocket",
        ...(from && { origin: from }),
        ...(cookie && { cookie }),
        ...headers,
      },
    },
  );
  let received: Request | undefined;
  let refused: CloseReason | undefined;
  const response = await connectToRelay(
    db,
    request,
    workspace,
    async (relayed) => {
      received = relayed;
      return new Response("つながった");
    },
    (reason) => {
      refused = reason;
      return new Response("断った");
    },
  );
  return { status: response.status, received, refused };
};

describe("中継の入口", () => {
  test("WebSocketの要求だけを受け取る", () => {
    const url = `${origin}/api/workspaces/${workspaceId}/relay`;
    const headers = { upgrade: "websocket" };
    expect(relayTarget(new Request(url, { headers }))).toBe(workspaceId);
    expect(relayTarget(new Request(url))).toBeUndefined();
    expect(relayTarget(new Request(`${url}/x`, { headers }))).toBeUndefined();
    expect(relayTarget(new Request(origin, { headers }))).toBeUndefined();
  });

  test("メンバーを、確かめた利用者として中継に渡す。Cookieと、申告された利用者は渡さない", async () => {
    const { status, received } = await attempt({
      headers: { "x-relay-visitor": JSON.stringify({ userId: otherUserId, format: 1 }) },
    });
    expect(status).toBe(200);
    expect(readVisitor(received!)).toEqual({ userId, sessionId: `session-${userId}`, format: 1 });
    expect(received!.headers.get("cookie")).toBeNull();
  });

  test.each([
    ["別のオリジン", { from: "https://evil.example.com" }, 403],
    ["オリジンなし", { from: "" }, 403],
    ["形式がない", { format: "" }, 403],
    ["IDではない", { workspace: "x" }, 404],
  ])("拒否する: %s", async (_, options, status) => {
    const result = await attempt(options);
    expect(result).toEqual({ status, received: undefined, refused: undefined });
  });

  test.each([
    ["ログインしていない", { cookie: "" }, "signed_out"],
    ["画面を開いた後に利用者が替わった", { user: otherUserId }, "signed_out"],
    ["メンバーではない", { workspace: otherWorkspaceId }, "removed"],
    ["存在しない", { workspace: "0190a000-0000-7000-8000-0000000000ff" }, "removed"],
  ])("中継に渡さず、つなぎ直さない理由を知らせる: %s", async (_, options, reason) => {
    expect(await attempt(options)).toMatchObject({ received: undefined, refused: reason });
  });

  test("別のオリジンには、ログインや所属の状態を知らせない", async () => {
    const from = "https://evil.example.com";
    expect(await attempt({ from, cookie: "" })).toMatchObject({ status: 403, refused: undefined });
  });

  test("DBの障害では断ったことにせず、つなぎ直せるようにする", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(db, "select").mockImplementation(() => {
      throw new Error("DBの障害");
    });
    expect(await attempt()).toMatchObject({ status: 500, refused: undefined });
    vi.restoreAllMocks();
  });
});
