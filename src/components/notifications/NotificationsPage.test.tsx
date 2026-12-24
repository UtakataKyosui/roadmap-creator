// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { TaskBoard } from "@/components/task/TaskBoard";
import { createTask } from "@/server/tasks";
import { createTestDb, otherUserId, seedTestDb } from "@/server/testing/test-db";
import { connectApi, renderPage } from "@/testing/ui-harness";
import { memberships, notifications } from "../../../db/schema";
import { devFixtures } from "../../../db/dev-fixtures";
import { NotificationsPage } from "./NotificationsPage";

const holder = vi.hoisted(() => ({ db: {} as object }));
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
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeaders: () => new Headers() }));

const { userId, workspaceId, roadmapId, projectId } = devFixtures;
let db: ReturnType<typeof createTestDb>["db"];
let disconnect: () => void;
let unmount: (() => void) | undefined;

beforeEach(async () => {
  const testDb = createTestDb();
  seedTestDb(testDb.sqlite);
  db = testDb.db;
  holder.db = db;
  disconnect = await connectApi();
  await db.insert(memberships).values({
    id: "0190a000-0000-7000-8000-000000000099",
    workspaceId,
    userId: otherUserId,
    role: "member",
    createdAt: "t",
    updatedAt: "t",
  });
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
  disconnect();
});

const assignToMe = (title: string) =>
  createTask(db, otherUserId, workspaceId, roadmapId, {
    title,
    status: "todo",
    priority: "medium",
    assigneeId: userId,
  });

test("通知がなければ、その旨を表示する", async () => {
  ({ unmount } = await renderPage(() => <NotificationsPage />, "/notifications"));
  await screen.findByText("通知はありません");
  expect(screen.getByRole("link", { name: "通知" })).toBeDefined();
});

test("未読数を表示し、対象タスクへのリンクから開ける。既読にすると未読数が減る", async () => {
  await assignToMe("一つ目");
  const task = await assignToMe("二つ目");
  ({ unmount } = await renderPage(() => <NotificationsPage />, "/notifications"));

  await screen.findByRole("link", { name: "通知（未読2件）" });
  const link = await screen.findByRole("link", { name: /「二つ目」の担当者/ });
  expect(link.getAttribute("href")).toBe(
    `/w/${workspaceId}/p/${projectId}/r/${roadmapId}/board?task=${task.id}`,
  );
  await userEvent.click(screen.getAllByRole("button", { name: "既読にする" })[0]);
  await screen.findByRole("link", { name: "通知（未読1件）" });
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: "既読にする" })).toHaveLength(1),
  );
  // 通知を開くと既読になる。
  await userEvent.click(screen.getByRole("link", { name: /「一つ目」の担当者/ }));
  await waitFor(async () =>
    expect((await db.select().from(notifications)).every((row) => row.readAt)).toBe(true),
  );
});

test("ボードは、指定されたタスクの編集画面を開き、閉じると指定を外す", async () => {
  const task = await assignToMe("開くタスク");
  const onClose = vi.fn();
  ({ unmount } = await renderPage(() => (
    <TaskBoard
      scope={{ workspaceId, roadmapId }}
      initialToday="2026-01-10"
      linkedTaskId={task.id}
      onLinkedTaskClose={onClose}
    />
  )));

  await waitFor(() =>
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "学ぶこと・取り組むこと（必須）" })
        .value,
    ).toBe("開くタスク"),
  );
  await userEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});
