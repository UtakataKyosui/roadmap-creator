// @vitest-environment jsdom
import { eq } from "drizzle-orm";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { createQueryClient } from "@/api/query-client";
import { roadmapTasksOptions } from "@/api/roadmap-tasks";
import { TaskEditor } from "@/components/task/TaskEditor";
import { createRoadmap } from "@/server/roadmaps";
import { createTask, updateTask } from "@/server/tasks";
import {
  createTestDb,
  otherUserId,
  otherWorkspaceId,
  otherWorkspaceProjectId,
  seedTestDb,
} from "@/server/testing/test-db";
import { connectApi, renderPage } from "@/testing/ui-harness";
import { memberships, tasks } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import type { WebMcpTool } from "./model-context";
import { roadmapTools } from "./roadmap-tools";
import { endAgentSession, getSelectedTaskId } from "./screen-state";
import { useRoadmapTools } from "./use-roadmap-tools";

const holder = vi.hoisted(() => ({ db: {} as object }));
vi.mock("void/env", () => ({ env: {} }));
vi.mock("void/db", () => ({
  db: new Proxy(
    {},
    {
      get: (_, key) => {
        const value: unknown = Reflect.get(holder.db, key);
        return typeof value === "function" ? (value.bind(holder.db) as unknown) : value;
      },
    },
  ),
}));

const { userId, workspaceId, projectId, roadmapId } = devFixtures;
const scope = { workspaceId, projectId, roadmapId };

let db: ReturnType<typeof createTestDb>["db"];
let disconnect: () => void;
let requests: string[];
const cleanups: (() => void)[] = [];

beforeEach(async () => {
  const testDb = createTestDb();
  seedTestDb(testDb.sqlite);
  db = testDb.db;
  holder.db = db;
  disconnect = await connectApi();
  requests = [];
  const send = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${input}`);
    return send(input, init);
  });
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  disconnect();
  Reflect.deleteProperty(document, "modelContext");
});

// 仕様と同じく、名前の重複を拒否し、signalの中止で解除するテストダブル。
const installModelContext = () => {
  const registered = new Map<string, WebMcpTool>();
  const errors: string[] = [];
  Object.defineProperty(document, "modelContext", {
    configurable: true,
    value: {
      registerTool: async (tool: WebMcpTool, { signal }: { signal: AbortSignal }) => {
        if (registered.has(tool.name)) {
          errors.push(tool.name);
          throw new DOMException("duplicate", "InvalidStateError");
        }
        registered.set(tool.name, tool);
        signal.addEventListener("abort", () => registered.delete(tool.name));
      },
    },
  });
  return { registered, errors };
};

type Result = {
  ok: boolean;
  tasks: { id: string; title: string; version: number }[];
  nextCursor: string | null;
  task: { id: string; title: string; version: number };
  error: { code: string; status?: number; nextAction: string; details?: { path: string }[] };
};

const setup = () => {
  const client = createQueryClient();
  const controller = new AbortController();
  cleanups.push(() => client.clear());
  const tools = roadmapTools({
    client,
    scope,
    selectedTaskId: getSelectedTaskId,
    lifecycle: controller.signal,
  });
  const run = (name: string, input: unknown = {}, signal?: AbortSignal) =>
    tools.find((tool) => tool.name === name)!.execute(input, { signal }) as Promise<Result>;
  return { client, controller, tools, run };
};

const newTask = (title: string, extra: object = {}) =>
  createTask(db, userId, workspaceId, roadmapId, { title, ...extra });
const storedTasks = () => db.select().from(tasks);
const writes = () => requests.filter((request) => !request.startsWith("GET "));

describe("登録と解除", () => {
  const Probe = ({ roadmap }: { roadmap: string }) => {
    useRoadmapTools({ workspaceId, projectId, roadmapId: roadmap });
    return null;
  };

  const mount = () => {
    const client = createQueryClient();
    const root = createRoot(document.createElement("div"));
    const render = (roadmap: string) =>
      root.render(
        <StrictMode>
          <QueryClientProvider client={client}>
            <Probe roadmap={roadmap} />
          </QueryClientProvider>
        </StrictMode>,
      );
    return { render, unmount: () => root.unmount() };
  };

  const context = async (registered: Map<string, WebMcpTool>) =>
    (await registered.get("get_current_context")!.execute({})) as { roadmapId: string };

  test("StrictModeでも4つを1回ずつ登録し、切り替えとアンマウントで解除する", async () => {
    const { registered, errors } = installModelContext();
    const page = mount();
    page.render(roadmapId);
    await waitFor(() => expect(registered.size).toBe(4));
    expect([...registered.keys()]).toEqual([
      "get_current_context",
      "list_tasks",
      "create_task",
      "update_task",
    ]);
    expect(errors).toEqual([]);
    const before = registered.get("create_task")!;

    const next = "0190a000-0000-7000-8000-000000000031";
    page.render(next);
    await waitFor(async () => expect((await context(registered)).roadmapId).toBe(next));
    expect(registered.size).toBe(4);
    expect(errors).toEqual([]);
    // 切り替え前に取得されていたツールは、書き込まない。
    expect(await before.execute({ title: "古い画面への書き込み" })).toMatchObject({
      ok: false,
      error: { code: "aborted" },
    });
    expect(writes()).toEqual([]);

    page.unmount();
    expect(registered.size).toBe(0);
  });

  test("ログアウトを始めた時点で解除し、失敗して画面に残れば登録し直す", async () => {
    const { registered } = installModelContext();
    const page = mount();
    cleanups.push(page.unmount);
    page.render(roadmapId);
    await waitFor(() => expect(registered.size).toBe(4));
    const before = registered.get("create_task")!;

    const resume = endAgentSession();
    expect(registered.size).toBe(0);
    expect(await before.execute({ title: "ログアウト後" })).toMatchObject({ ok: false });
    expect(writes()).toEqual([]);

    resume();
    await waitFor(() => expect(registered.size).toBe(4));
  });

  test("非対応のブラウザーでは何もしない", async () => {
    const page = mount();
    cleanups.push(page.unmount);
    expect(() => page.render(roadmapId)).not.toThrow();
  });
});

describe("ツール", () => {
  test("入力スキーマは対象を指定させない", () => {
    const { tools } = setup();
    for (const tool of tools) {
      const schema = tool.inputSchema as {
        additionalProperties: boolean;
        properties: Record<string, unknown>;
      };
      expect(schema.additionalProperties).toBe(false);
      expect(Object.keys(schema.properties)).not.toContain("workspaceId");
      expect(Object.keys(schema.properties)).not.toContain("roadmapId");
    }
    expect((tools[3].inputSchema as { required: string[] }).required).toEqual([
      "version",
      "taskId",
    ]);
  });

  test("編集画面で開いているタスクを返し、閉じればnullにする", async () => {
    const task = await newTask("選択するタスク");
    const { run } = setup();
    expect(await run("get_current_context")).toEqual({ ok: true, ...scope, taskId: null });
    const page = await renderPage(() => (
      <TaskEditor scope={scope} selection={{ taskId: task.id }} onClose={() => {}} />
    ));
    await screen.findByRole("dialog");
    expect(await run("get_current_context")).toMatchObject({ taskId: task.id });
    page.unmount();
    await waitFor(async () =>
      expect(await run("get_current_context")).toMatchObject({ taskId: null }),
    );
  });

  test("現在のロードマップだけを検索し、ページを続けて取得できる", async () => {
    await newTask("読書1", { description: "本文" });
    await newTask("読書2");
    await newTask("別の話題");
    const other = await createRoadmap(db, userId, workspaceId, projectId, { name: "別" });
    await createTask(db, userId, workspaceId, other.id, { title: "読書（別ロードマップ）" });
    const foreign = await createRoadmap(
      db,
      otherUserId,
      otherWorkspaceId,
      otherWorkspaceProjectId,
      { name: "他" },
    );
    await createTask(db, otherUserId, otherWorkspaceId, foreign.id, { title: "読書（他の人）" });

    const { run } = setup();
    const first = await run("list_tasks", { q: "読書", limit: 1 });
    expect(first.tasks).toMatchObject([{ title: "読書1", version: 1, dueDate: null }]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await run("list_tasks", { q: "読書", limit: 1, cursor: first.nextCursor });
    expect(second.tasks.map((task) => task.title)).toEqual(["読書2"]);
    expect(second.nextCursor).toBeNull();

    const rejected = await run("list_tasks", { roadmapId: foreign.id });
    expect(rejected.error.code).toBe("validation_failed");
  });

  test("作成と更新をAPIに保存し、画面のキャッシュに反映する", async () => {
    const { client, run } = setup();
    const options = roadmapTasksOptions(workspaceId, roadmapId);
    await client.fetchQuery(options);
    const stale = () => client.getQueryState(options.queryKey)!.isInvalidated;

    const created = await run("create_task", { title: "AIが追加", dueDate: "2027-01-10" });
    expect(created).toMatchObject({ ok: true, task: { title: "AIが追加", version: 1 } });
    expect(stale()).toBe(true);

    await client.fetchQuery({ ...options, staleTime: 0 });
    const updated = await run("update_task", {
      taskId: created.task.id,
      version: 1,
      status: "in_progress",
      dueDate: null,
    });
    expect(updated).toMatchObject({ ok: true, task: { status: "in_progress", version: 2 } });
    expect(stale()).toBe(true);
    expect(await storedTasks()).toMatchObject([
      { title: "AIが追加", status: "in_progress", dueDate: null, version: 2 },
    ]);
  });

  test("不正な入力は送らず、直す項目を返す", async () => {
    const task = await newTask("元", { startDate: "2027-01-10" });
    const { run } = setup();
    expect((await run("create_task", { title: "  " })).error).toMatchObject({
      code: "validation_failed",
      details: [{ path: "/title" }],
    });
    expect((await run("update_task", { taskId: task.id, title: "版なし" })).error).toMatchObject({
      code: "validation_failed",
      details: [{ path: "/version" }],
    });
    const range = await run("update_task", {
      taskId: task.id,
      version: 1,
      dueDate: "2027-01-01",
    });
    expect(range.error).toMatchObject({
      code: "validation_failed",
      details: [{ path: "/dueDate" }],
    });
    expect(writes()).toEqual([]);
  });

  test("古いversionは409の競合を返し、上書きも再送もしない", async () => {
    const task = await newTask("元");
    await updateTask(db, userId, workspaceId, roadmapId, task.id, {
      title: "先の変更",
      version: 1,
    });
    const { run } = setup();
    const result = await run("update_task", { taskId: task.id, version: 1, title: "AIの変更" });
    expect(result.error).toMatchObject({ code: "version_conflict", status: 409 });
    expect(result.error.nextAction).toContain("list_tasks");
    expect(writes()).toHaveLength(1);
    expect(await storedTasks()).toMatchObject([{ title: "先の変更", version: 2 }]);
  });

  test("別のロードマップのタスクは変更しない", async () => {
    const other = await createRoadmap(db, userId, workspaceId, projectId, { name: "別" });
    const task = await createTask(db, userId, workspaceId, other.id, { title: "別の画面" });
    const { run } = setup();
    const result = await run("update_task", { taskId: task.id, version: 1, title: "書き換え" });
    expect(result.error).toMatchObject({ code: "not_found", status: 404 });
    expect(writes()).toEqual([]);
    expect(await storedTasks()).toMatchObject([{ title: "別の画面", version: 1 }]);
  });

  test("権限がなければ変更しない", async () => {
    const task = await newTask("元");
    await db.delete(memberships).where(eq(memberships.userId, userId));
    const { run } = setup();
    for (const result of [
      await run("create_task", { title: "追加" }),
      await run("update_task", { taskId: task.id, version: 1, title: "変更" }),
    ]) {
      expect(result.ok).toBe(false);
      expect(["forbidden", "not_found"]).toContain(result.error.code);
    }
    expect(await storedTasks()).toMatchObject([{ title: "元", version: 1 }]);
  });

  test("未認証は構造化して返す", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ code: "unauthorized", message: "ログインが必要です" }, { status: 401 }),
    );
    const { run } = setup();
    expect((await run("create_task", { title: "追加" })).error).toMatchObject({
      code: "unauthorized",
      status: 401,
    });
  });

  test("応答を受け取れない書き込みは、確認せずに再実行しないよう返す", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    const { run } = setup();
    const result = await run("create_task", { title: "追加" });
    expect(result.error.code).toBe("network_error");
    expect(result.error.nextAction).toContain("実行し直さないで");
  });

  // 現在のタスクの取得中に中止されたら、更新を送らない。
  test.each(["画面の切り替え", "呼び出しの中止"])(
    "実行中の%sの後は、書き込みを始めない",
    async (reason) => {
      const task = await newTask("元");
      const { run, controller } = setup();
      const execution = new AbortController();
      const send = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
        const response = await send(input, init);
        (reason === "画面の切り替え" ? controller : execution).abort();
        return response;
      });
      const result = await run(
        "update_task",
        { taskId: task.id, version: 1, title: "変更" },
        execution.signal,
      );
      expect(result.error.code).toBe("aborted");
      expect(writes()).toEqual([]);
      expect(await storedTasks()).toMatchObject([{ title: "元", version: 1 }]);
    },
  );

  test("送信した後に画面が切り替わって応答を失ったら、変更していないとは返さない", async () => {
    const { run, controller } = setup();
    vi.stubGlobal("fetch", async () => {
      controller.abort();
      throw new TypeError("Failed to fetch");
    });
    const result = await run("create_task", { title: "送信済み" });
    expect(result.error.code).toBe("network_error");
    expect(result.error.nextAction).toContain("保存されたか分かりません");
  });
});
