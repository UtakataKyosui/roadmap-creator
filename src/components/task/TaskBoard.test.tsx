// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/dom";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { eq } from "drizzle-orm";
import { act, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { TaskBoard } from "@/components/task/TaskBoard";
import { roadmapTasksOptions } from "@/api/roadmap-tasks";
import { createTask, updateTask } from "@/server/tasks";
import { createTestDb, seedTestDb } from "@/server/testing/test-db";
import { connectApi, renderPage } from "@/testing/ui-harness";
import { memberships, tasks } from "../../../db/schema";
import { devFixtures } from "../../../db/dev-fixtures";

// ボードの移動（ドラッグ、上下のボタン、ステータスのメニュー）の振る舞いを固定するテスト。

// jsdomはレイアウトを計算しないため、dnd-kitの出来事を直接呼ぶ。実際のドラッグはブラウザーで確かめる。
type DndProvider = ComponentProps<
  typeof import("../../../packages/kanban-ui/node_modules/@dnd-kit/react").DragDropProvider
>;
const dnd = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock(
  "../../../packages/kanban-ui/node_modules/@dnd-kit/react/index.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../packages/kanban-ui/node_modules/@dnd-kit/react")
      >();
    return {
      ...actual,
      DragDropProvider: (props: DndProvider) => {
        dnd.current = props;
        return <actual.DragDropProvider {...props} />;
      },
    };
  },
);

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

vi.setConfig({ testTimeout: 30_000 });

const { userId, workspaceId, roadmapId } = devFixtures;

let db: ReturnType<typeof createTestDb>["db"];
let disconnect: () => void;
let unmount: (() => void) | undefined;
// 送ったPATCH（パスのタスクIDと本文）。
let patches: { taskId: string; body: unknown }[];
// PATCHの応答を差し替える。1回使うと元に戻る。
let intercept: ((send: () => Promise<Response>) => Promise<Response>) | undefined;

beforeEach(async () => {
  const testDb = createTestDb();
  seedTestDb(testDb.sqlite);
  db = testDb.db;
  holder.db = db;
  disconnect = await connectApi();
  patches = [];
  intercept = undefined;
  const send = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) => {
    if (init.method !== "PATCH") return send(input, init);
    patches.push({
      taskId: input.split("/").at(-1)!,
      body: JSON.parse(init.body as string) as unknown,
    });
    const respond = intercept;
    intercept = undefined;
    return respond ? respond(() => send(input, init)) : send(input, init);
  });
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
  disconnect();
});

const add = (title: string, status: "todo" | "in_progress" = "todo") =>
  createTask(db, userId, workspaceId, roadmapId, { title, status, priority: "medium" });

let client: QueryClient;
const Page = () => {
  client = useQueryClient();
  return <TaskBoard scope={{ workspaceId, roadmapId }} initialToday="2026-01-01" />;
};
const render = async () => {
  const page = await renderPage(Page);
  unmount = page.unmount;
};

const column = (name: string) => screen.getByRole("region", { name });
const titles = (name: string) =>
  [...column(name).querySelectorAll("[data-task-title]")].map((node) => node.textContent);
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const handle = (title: string) => button(`「${title}」を移動`);
const announced = () =>
  screen.getAllByRole("status").find((node) => node.className === "sr-only")!.textContent;
const provider = () => dnd.current as Record<string, (event: unknown) => void>;
const operation = (id: string, target: unknown) => ({
  operation: {
    source: { id },
    target,
    activatorEvent: null,
    position: { current: { x: 0, y: 0 } },
  },
  canceled: false,
});
// 落とす相手。列の余白か、カード（上半分）。
const onColumn = (columnId: string) => ({ id: columnId, type: "column", data: { columnId } });
const onCard = (id: string) => ({ id, type: "card", data: {} });
const dragStart = (id: string) => act(async () => provider().onDragStart(operation(id, null)));
const dragOver = (id: string, target: unknown) =>
  act(async () => provider().onDragOver(operation(id, target)));
const drop = (id: string, target: unknown) =>
  act(async () => provider().onDragEnd(operation(id, target)));
const saving = () => document.querySelector('[data-slot="kanban-status"][data-state="saving"]');
// 保存と、その後の再取得が終わって、次の操作を受け付けるまで待つ。
const saved = () =>
  waitFor(() => {
    expect(saving()).toBeNull();
    const add = within(column("未着手")).getByRole("button", { name: "ステップを追加" });
    expect(add.getAttribute("aria-disabled")).toBe("false");
  });
const handleLocked = (title: string) => handle(title).getAttribute("aria-disabled") === "true";

const setup = async () => {
  const a = await add("甲");
  const b = await add("乙");
  const c = await add("丙");
  const d = await add("丁", "in_progress");
  await render();
  await screen.findByRole("button", { name: "甲" });
  return { a, b, c, d };
};

describe("ボタンとメニューでの移動", () => {
  test("上下のボタンで並べ替え、結果を読み上げて同じボタンへフォーカスを戻す", async () => {
    const { a, b, c } = await setup();
    await userEvent.click(button("「丙」を上へ"));
    await waitFor(() => expect(announced()).toBe("「丙」を未着手の2番目へ移動しました。"));
    await saved();
    expect(titles("未着手")).toEqual(["甲", "丙", "乙"]);
    expect(patches).toEqual([
      {
        taskId: c.id,
        body: { version: 1, status: "todo", beforeTaskId: a.id, afterTaskId: b.id },
      },
    ]);
    await waitFor(() => expect(document.activeElement).toBe(button("「丙」を上へ")));

    await userEvent.click(button("「甲」を下へ"));
    await waitFor(() => expect(announced()).toBe("「甲」を未着手の2番目へ移動しました。"));
    await saved();
    expect(titles("未着手")).toEqual(["丙", "甲", "乙"]);
    expect(patches[1]).toEqual({
      taskId: a.id,
      body: { version: 1, status: "todo", beforeTaskId: c.id, afterTaskId: b.id },
    });
    await waitFor(() => expect(document.activeElement).toBe(button("「甲」を下へ")));
  });

  test("端では何も送らない", async () => {
    await setup();
    expect(button("「甲」を上へ").getAttribute("aria-disabled")).toBe("true");
    expect(button("「丙」を下へ").getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(button("「甲」を上へ"));
    await userEvent.click(button("「丙」を下へ"));
    expect(patches).toEqual([]);
  });

  test("ステータスのメニューで、移動先の列の末尾へ移す", async () => {
    const { a, d } = await setup();
    await userEvent.click(button("「甲」のステータス：未着手"));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "進行中" }));
    await waitFor(() => expect(announced()).toBe("「甲」を進行中の2番目へ移動しました。"));
    await saved();
    expect(titles("進行中")).toEqual(["丁", "甲"]);
    expect(patches).toEqual([
      {
        taskId: a.id,
        body: { version: 1, status: "in_progress", beforeTaskId: d.id, afterTaskId: null },
      },
    ]);
    await waitFor(() => expect(document.activeElement).toBe(button("「甲」のステータス：進行中")));
  });
});

describe("ドラッグでの移動", () => {
  test("列に落とすと末尾へ移す", async () => {
    const { a, d } = await setup();
    await dragStart(a.id);
    await dragOver(a.id, onColumn("in_progress"));
    // 落とす前から、移動後の並びを見せる。
    expect(titles("進行中")).toEqual(["丁", "甲"]);
    expect(patches).toEqual([]);
    await drop(a.id, onColumn("in_progress"));
    await waitFor(() => expect(announced()).toBe("「甲」を進行中の2番目へ移動しました。"));
    await saved();
    expect(titles("進行中")).toEqual(["丁", "甲"]);
    expect(patches).toEqual([
      {
        taskId: a.id,
        body: { version: 1, status: "in_progress", beforeTaskId: d.id, afterTaskId: null },
      },
    ]);
  });

  test("カードに落とすと、そのカードの位置へ移す", async () => {
    const { a, b, c } = await setup();
    await dragStart(c.id);
    await dragOver(c.id, onCard(b.id));
    await drop(c.id, onCard(b.id));
    await waitFor(() => expect(announced()).toBe("「丙」を未着手の2番目へ移動しました。"));
    await saved();
    expect(patches).toEqual([
      {
        taskId: c.id,
        body: { version: 1, status: "todo", beforeTaskId: a.id, afterTaskId: b.id },
      },
    ]);
  });

  test("自分自身に落としても、ドラッグを終えた後に落としても、何もしない", async () => {
    const { a, d } = await setup();
    await dragStart(a.id);
    await dragOver(a.id, onCard(a.id));
    await drop(a.id, onCard(a.id));
    await drop(a.id, onColumn("in_progress"));
    await drop(a.id, onCard(d.id));
    expect(titles("未着手")).toEqual(["甲", "乙", "丙"]);
    expect(patches).toEqual([]);
  });
});

describe("移動中と失敗", () => {
  test("移動中は次の移動を受け付けない", async () => {
    const { a } = await setup();
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    intercept = async (send) => {
      await waiting;
      return send();
    };
    await userEvent.click(button("「丙」を上へ"));
    await waitFor(() => expect(saving()?.textContent).toBe("「丙」の移動を保存中…"));
    // 応答を待つ間も、移動後の並びを表示する。
    expect(titles("未着手")).toEqual(["甲", "丙", "乙"]);
    expect(button("「甲」を下へ").getAttribute("aria-disabled")).toBe("true");
    expect(handleLocked("甲")).toBe(true);
    await userEvent.click(button("「甲」を下へ"));
    await dragStart(a.id);
    await dragOver(a.id, onColumn("in_progress"));
    expect(titles("未着手")).toEqual(["甲", "丙", "乙"]);
    await drop(a.id, onColumn("in_progress"));
    await userEvent.click(within(column("未着手")).getByRole("button", { name: "ステップを追加" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(patches).toHaveLength(1);

    release();
    await saved();
    expect(handleLocked("甲")).toBe(false);
  });

  test("失敗したら元の並びに戻し、再試行は最新の一覧から移動先を決める", async () => {
    const { b, c } = await setup();
    let latest = "";
    intercept = async () => {
      // 応答の前に、他の利用者が列の末尾に追加する。
      await db.delete(tasks).where(eq(tasks.title, "甲"));
      latest = (await add("戊")).id;
      return new Response("{}", { status: 500 });
    };
    await userEvent.click(button("「丙」を上へ"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("サーバーでエラーが発生しました。");
    await saved();
    await waitFor(() => expect(titles("未着手")).toEqual(["乙", "丙", "戊"]));
    expect(announced()).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(button("「丙」を上へ")));

    await userEvent.click(within(alert).getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(announced()).toBe("「丙」を未着手の2番目へ移動しました。"));
    await saved();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(patches[1]).toEqual({
      taskId: c.id,
      body: { version: 1, status: "todo", beforeTaskId: b.id, afterTaskId: latest },
    });
  });

  test("消えたタスクの再試行は、何も送らずに失敗の表示を消す", async () => {
    await setup();
    intercept = async () => {
      await db.delete(tasks).where(eq(tasks.title, "丙"));
      return new Response("{}", { status: 500 });
    };
    await userEvent.click(button("「丙」を上へ"));
    const alert = await screen.findByRole("alert");
    await saved();
    await waitFor(() => expect(titles("未着手")).toEqual(["甲", "乙"]));
    // 消えたタスクも、題名で示す。
    expect(alert.textContent).toContain("「丙」の移動を保存できませんでした。");
    await userEvent.click(within(alert).getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await saved();
    expect(patches).toHaveLength(1);
  });

  test("ステータスのメニューの移動も、保存中と失敗を同じように表示する", async () => {
    await setup();
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    intercept = async () => {
      await waiting;
      return new Response("{}", { status: 500 });
    };
    await userEvent.click(button("「甲」のステータス：未着手"));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "進行中" }));
    await waitFor(() => expect(saving()?.textContent).toBe("「甲」の移動を保存中…"));
    expect(titles("進行中")).toEqual(["丁", "甲"]);
    release();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("サーバーでエラーが発生しました。");
    await saved();
    expect(titles("未着手")).toEqual(["甲", "乙", "丙"]);
    await waitFor(() => expect(document.activeElement).toBe(button("「甲」のステータス：未着手")));
  });

  test("保存の後の再取得に失敗しても、保存した並びを出して伝える", async () => {
    await setup();
    const send = globalThis.fetch;
    intercept = async (patch) => {
      const response = await patch();
      vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) =>
        init.method === "GET" && input.includes("/tasks?")
          ? Promise.resolve(new Response("{}", { status: 404 }))
          : send(input, init),
      );
      return response;
    };
    await userEvent.click(button("「丙」を上へ"));
    await saved();
    await waitFor(() => expect(announced()).toBe("「丙」を未着手の2番目へ移動しました。"));
    expect(titles("未着手")).toEqual(["甲", "丙", "乙"]);
    expect(screen.queryByRole("alert")?.textContent ?? "").not.toContain("保存できませんでした");
  });

  test("応答を待つ間に届いた新しい内容を、保存の応答で古い内容に戻さない", async () => {
    const { b, c } = await setup();
    let shown = false;
    const send = globalThis.fetch;
    intercept = async (patch) => {
      const response = await patch();
      // 応答が届く前に、別の人が動かし、その内容を再取得する。
      await updateTask(db, userId, workspaceId, roadmapId, c.id, {
        version: 2,
        status: "todo",
        beforeTaskId: b.id,
        afterTaskId: null,
      });
      await client.refetchQueries(roadmapTasksOptions(workspaceId, roadmapId));
      // 応答を待つ間も、新しい並びを出す。
      await waitFor(() => expect(titles("未着手")).toEqual(["甲", "乙", "丙"]));
      shown = true;
      expect(saving()).not.toBeNull();
      // 保存の後の再取得は失敗する。
      vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) =>
        init.method === "GET" && input.includes("/tasks?")
          ? Promise.resolve(new Response("{}", { status: 404 }))
          : send(input, init),
      );
      return response;
    };
    await userEvent.click(button("「丙」を上へ"));
    await saved();
    expect(shown).toBe(true);
    expect(titles("未着手")).toEqual(["甲", "乙", "丙"]);
  });

  test("成功した移動は、再取得を待つ間も、再取得の後も、元の並びに戻らない", async () => {
    await setup();
    const orders: string[] = [];
    const observer = new MutationObserver(() => orders.push(titles("未着手").join("")));
    observer.observe(document.body, { childList: true, subtree: true });
    await userEvent.click(button("「丙」を上へ"));
    await saved();
    await waitFor(() => expect(announced()).toBe("「丙」を未着手の2番目へ移動しました。"));
    observer.disconnect();
    expect(orders).toContain("甲丙乙");
    expect(orders.slice(orders.indexOf("甲丙乙")).filter((order) => order !== "甲丙乙")).toEqual(
      [],
    );
  });
});

test("閲覧者には、移動の操作を出さない", async () => {
  await add("甲");
  await db.update(memberships).set({ role: "viewer" }).where(eq(memberships.userId, userId));
  await render();
  await screen.findByRole("button", { name: "甲" });
  await waitFor(() => expect(screen.queryByRole("button", { name: "「甲」を下へ" })).toBeNull());
  expect(screen.queryByRole("button", { name: /ステータス：/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "ステップを追加" })).toBeNull();
  expect(screen.queryByRole("button", { name: "「甲」を移動" })).toBeNull();
  expect(document.querySelector('[aria-label="「甲」を移動"]')).toBeNull();
});
