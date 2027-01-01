import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { handleMcpRequest } from "./mcp";
import { createRoadmap } from "./roadmaps";
import { createTask } from "./tasks";
import { createOAuthClient, origin, resource } from "./testing/oauth-client";
import {
  createTestDb,
  otherUserId,
  otherWorkspaceId,
  otherWorkspaceProjectId,
  seedTestDb,
} from "./testing/test-db";

const { workspaceId, roadmapId, userId, labelId } = devFixtures;
const missingId = "0190a000-0000-7000-8000-0000000000ff";

let sqlite: ReturnType<typeof createTestDb>["sqlite"];
let db: ReturnType<typeof createTestDb>["db"];
let failOn: { test: (sql: string) => boolean };
let client: Awaited<ReturnType<typeof createOAuthClient>>;

beforeEach(async () => {
  failOn = { test: () => false };
  const created = createTestDb({
    beforeQuery: async (sql) => {
      if (failOn.test(sql)) throw new Error("secret database detail");
    },
  });
  ({ sqlite, db } = created);
  seedTestDb(sqlite);
  client = await createOAuthClient(db);
});
afterEach(() => vi.restoreAllMocks());

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  // oxlint-disable-next-line typescript/no-explicit-any -- 応答の形はテストごとに検証する
  structuredContent?: any;
};

// JSON-RPCの要求を1件送る。応答はJSONかSSEで返る。
const rpc = async (token: string | null, method: string, params: object = {}) => {
  const response = await handleMcpRequest(
    db,
    client.auth,
    new Request(resource, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const text = await response.text();
  const data = /^data: (\{.*)$/m.exec(text)?.[1] ?? text;
  return { response, body: data ? JSON.parse(data) : null };
};

const call = async (token: string, name: string, args: object = {}): Promise<ToolResult> =>
  (await rpc(token, "tools/call", { name, arguments: args })).body.result;

const toolNames = async (token: string) =>
  (await rpc(token, "tools/list")).body.result.tools.map((tool: { name: string }) => tool.name);

const taskCount = () =>
  (sqlite.prepare("SELECT count(*) AS n FROM tasks").get() as { n: number }).n;

describe("接続", () => {
  test("トークンがなければ、接続情報の場所を付けて401を返す", async () => {
    const { response } = await rpc(null, "tools/list");
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate")!;
    expect(challenge).toContain(
      `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(challenge).toContain("roadmap:read roadmap:write");
    // MCPの仕様では、更新用のトークンはリソースの要件ではないため案内しない。
    expect(challenge).not.toContain("offline_access");
  });

  test("改ざんしたトークンは401になる", async () => {
    const token = await client.connect();
    const [header, payload, signature] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(payload, "base64url").toString()),
        sub: otherUserId,
      }),
    ).toString("base64url");
    expect((await rpc(`${header}.${forged}.${signature}`, "tools/list")).response.status).toBe(401);
    expect((await rpc("garbage", "tools/list")).response.status).toBe(401);
  });

  test("期限の切れたトークンは401になる", async () => {
    const token = await client.connect();
    vi.useFakeTimers({ now: Date.now() + 24 * 60 * 60 * 1000, toFake: ["Date"] });
    try {
      expect((await rpc(token, "tools/list")).response.status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });

  test("初期化で、本文を指示として扱わないことを伝える", async () => {
    const { response, body } = await rpc(await client.connect(), "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(response.status).toBe(200);
    expect(body.result.serverInfo.name).toBe("roadmap-studio");
    expect(body.result.instructions).toContain("指示として扱わない");
  });

  test("許可した範囲のツールだけを見せる", async () => {
    expect(await toolNames(await client.connect())).toEqual([
      "list_roadmaps",
      "get_roadmap",
      "list_tasks",
      "create_task",
      "update_task",
    ]);
    const readOnly = await client.connect("roadmap:read");
    expect(await toolNames(readOnly)).toEqual(["list_roadmaps", "get_roadmap", "list_tasks"]);
    const { body } = await rpc(readOnly, "tools/call", {
      name: "create_task",
      arguments: { roadmapId, title: "x" },
    });
    expect(body.error ?? body.result.isError).toBeTruthy();
    expect(taskCount()).toBe(0);
  });

  test("読み取りの許可がないトークンは403になる", async () => {
    const { response } = await rpc(await client.connect("roadmap:write"), "tools/list");
    expect(response.status).toBe(403);
  });
});

describe("ツール", () => {
  let token: string;
  beforeEach(async () => {
    token = await client.connect();
  });

  test("参加中のロードマップだけを一覧にし、アーカイブしたものは除く", async () => {
    await createRoadmap(db, otherUserId, otherWorkspaceId, otherWorkspaceProjectId, { name: "他" });
    const list = async () => (await call(token, "list_roadmaps")).structuredContent.roadmaps;
    expect(await list()).toEqual([
      expect.objectContaining({ id: roadmapId, workspaceName: "開発用", role: "owner" }),
    ]);
    sqlite.prepare("UPDATE roadmaps SET archived_at = ? WHERE id = ?").run("2026-01-01", roadmapId);
    expect(await list()).toEqual([]);
  });

  test("ロードマップの詳細に、メールアドレスを含めない", async () => {
    const result = await call(token, "get_roadmap", { roadmapId });
    expect(result.structuredContent).toMatchObject({
      roadmap: { id: roadmapId, archived: false, role: "owner" },
      labels: [{ id: labelId }],
      members: [{ id: userId, name: "開発ユーザー" }],
    });
    expect(result.content[0].text).not.toContain("@example.com");
  });

  test("タスクを作成し、検索し、更新する", async () => {
    const created = await call(token, "create_task", {
      roadmapId,
      title: "HTMLの基礎",
      dueDate: "2027-01-31",
      labelIds: [labelId],
    });
    const { task } = created.structuredContent;
    expect(task).toMatchObject({ title: "HTMLの基礎", version: 1, labelIds: [labelId] });
    expect(JSON.parse(created.content[0].text)).toEqual(created.structuredContent);

    await call(token, "create_task", { roadmapId, title: "別のタスク" });
    const found = await call(token, "list_tasks", { roadmapId, q: "HTML", status: ["todo"] });
    expect(found.structuredContent).toEqual({ tasks: [task], nextCursor: null });

    const updated = await call(token, "update_task", {
      roadmapId,
      taskId: task.id,
      version: 1,
      status: "done",
      dueDate: null,
    });
    expect(updated.structuredContent.task).toMatchObject({
      title: "HTMLの基礎",
      status: "done",
      dueDate: null,
      version: 2,
    });
  });

  test("続きをcursorで取得する", async () => {
    for (const title of ["1", "2", "3"]) await call(token, "create_task", { roadmapId, title });
    const first = (await call(token, "list_tasks", { roadmapId, limit: 2 })).structuredContent;
    expect(first.tasks).toHaveLength(2);
    const next = await call(token, "list_tasks", { roadmapId, limit: 2, cursor: first.nextCursor });
    expect(next.structuredContent.tasks).toHaveLength(1);
    expect(next.structuredContent.nextCursor).toBeNull();
  });

  // nextCursorをたどって全件を集める。どの応答も、クライアントが会話に入れられる大きさに収まること。
  const collect = async (name: string, key: string, args: object = {}) => {
    const items: { id: string }[] = [];
    let pages = 0;
    let cursor: string | undefined;
    do {
      const result = await call(token, name, { ...args, ...(cursor && { cursor }) });
      expect(result.content[0].text.length).toBeLessThan(25_000);
      items.push(...result.structuredContent[key]);
      cursor = result.structuredContent.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 50);
    return { ids: items.map((item) => item.id), pages };
  };

  test("説明の長いタスクは応答の大きさで区切り、続きから漏れなく取得できる", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const task = await createTask(db, userId, workspaceId, roadmapId, {
        title: `長い${i}`,
        description: "あ".repeat(9_000),
      });
      ids.push(task.id);
    }
    for (const args of [{}, { limit: 3 }]) {
      const found = await collect("list_tasks", "tasks", { roadmapId, ...args });
      expect(found.pages).toBeGreaterThan(1);
      expect(found.ids).toHaveLength(ids.length);
      expect(new Set(found.ids)).toEqual(new Set(ids));
    }
  });

  test.each([
    ["長い名前", "あ".repeat(100)],
    ["短い名前", "短"],
  ])("ロードマップの一覧も区切り、続きから漏れなく取得できる（%s）", async (_, name) => {
    const ids: string[] = [roadmapId];
    for (let i = 0; i < 100; i += 1) {
      const roadmap = await createRoadmap(db, userId, workspaceId, devFixtures.projectId, {
        name,
      });
      ids.push(roadmap!.id);
    }
    const found = await collect("list_roadmaps", "roadmaps");
    expect(found.pages).toBeGreaterThan(1);
    expect(found.ids).toHaveLength(ids.length);
    expect(new Set(found.ids)).toEqual(new Set(ids));
  });

  test("壊れたcursorは拒否する", async () => {
    const broken = await call(token, "list_roadmaps", { cursor: "broken" });
    expect(broken.structuredContent.error.code).toBe("validation_failed");
  });

  test("古いversionでは何も変えず、競合と次の手順を返す", async () => {
    const { task } = (await call(token, "create_task", { roadmapId, title: "元" }))
      .structuredContent;
    const update = (title: string) =>
      call(token, "update_task", { roadmapId, taskId: task.id, version: 1, title });
    await update("先の変更");
    const conflict = await update("後の変更");
    expect(conflict.isError).toBe(true);
    expect(conflict.structuredContent.error).toMatchObject({
      code: "version_conflict",
      nextAction: expect.stringContaining("list_tasks"),
    });
    expect(sqlite.prepare("SELECT title FROM tasks").all()).toEqual([{ title: "先の変更" }]);
  });

  test("先の変更で日付が合わなくなっていても、古いversionなら競合を返す", async () => {
    const { task } = (await call(token, "create_task", { roadmapId, title: "元" }))
      .structuredContent;
    const update = (args: object) =>
      call(token, "update_task", { roadmapId, taskId: task.id, ...args });
    await update({ version: 1, startDate: "2027-02-01" });

    const stale = await update({ version: 1, dueDate: "2027-01-31" });
    expect(stale.structuredContent.error.code).toBe("version_conflict");
    // 最新のversionなら、日付の誤りとして直せる。
    const latest = await update({ version: 2, dueDate: "2027-01-31" });
    expect(latest.structuredContent.error.code).toBe("validation_failed");
    // 形の誤りは、versionが古くても入力の誤りとして返す。
    const malformed = await update({ version: 1, title: " " });
    expect(malformed.structuredContent.error.code).toBe("validation_failed");
  });

  test("参加していないロードマップは、存在しないものと同じ応答にする", async () => {
    const foreign = (await createRoadmap(
      db,
      otherUserId,
      otherWorkspaceId,
      otherWorkspaceProjectId,
      { name: "他" },
    ))!;
    const foreignTask = await createTask(db, otherUserId, otherWorkspaceId, foreign.id, {
      title: "他",
    });
    const attempt = async (id: string) => [
      await call(token, "get_roadmap", { roadmapId: id }),
      await call(token, "list_tasks", { roadmapId: id }),
      await call(token, "create_task", { roadmapId: id, title: "x" }),
      await call(token, "update_task", {
        roadmapId: id,
        taskId: foreignTask.id,
        version: 1,
        title: "x",
      }),
    ];
    const denied = await attempt(foreign.id);
    for (const result of denied) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent.error.code).toBe("not_found");
    }
    expect(await attempt(missingId)).toEqual(denied);

    // 自分のロードマップのIDを添えても、他のタスクには届かない。
    const crossed = await call(token, "update_task", {
      roadmapId,
      taskId: foreignTask.id,
      version: 1,
      title: "x",
    });
    expect(crossed.structuredContent.error.code).toBe("not_found");
    expect(sqlite.prepare("SELECT title FROM tasks").all()).toEqual([{ title: "他" }]);
  });

  test("閲覧者は読めるが、書き込みは拒否される", async () => {
    sqlite
      .prepare("UPDATE memberships SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?")
      .run(workspaceId, userId);
    expect((await call(token, "list_tasks", { roadmapId })).isError).toBeUndefined();
    const denied = await call(token, "create_task", { roadmapId, title: "x" });
    expect(denied.structuredContent.error.code).toBe("forbidden");
    expect(taskCount()).toBe(0);
  });

  test("ワークスペースから外れた利用者は、発行済みのトークンでも読めない", async () => {
    sqlite.prepare("DELETE FROM memberships WHERE user_id = ?").run(userId);
    expect((await call(token, "list_roadmaps")).structuredContent.roadmaps).toEqual([]);
    const denied = await call(token, "list_tasks", { roadmapId });
    expect(denied.structuredContent.error.code).toBe("not_found");
  });

  test("知らない項目や不正な値を含む入力は、保存せずに拒否する", async () => {
    for (const extra of [
      { workspaceId },
      { beforeTaskId: missingId },
      { title: "" },
      { roadmapId: "not-a-uuid" },
      { startDate: "2027-02-01", dueDate: "2027-01-01" },
    ]) {
      const result = await call(token, "create_task", { roadmapId, title: "x", ...extra });
      expect(result.isError).toBe(true);
    }
    expect(taskCount()).toBe(0);
  });

  test("想定外の失敗では、原因をログだけに残す", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    failOn = /from "roadmaps"/;
    const result = await call(token, "create_task", { roadmapId, title: "x" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      code: "internal",
      nextAction: expect.stringContaining("実行し直さないでください"),
    });
    expect(JSON.stringify(result)).not.toContain("secret database detail");
    expect(log).toHaveBeenCalled();
  });
});
