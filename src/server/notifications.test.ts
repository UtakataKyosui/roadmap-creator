import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import { comments, memberships, notifications, tasks, users, workspaces } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import { createComment, deleteComment } from "./comments";
import {
  getNotificationSettings,
  listNotifications,
  markNotificationRead,
  updateNotificationSettings,
} from "./notifications";
import { createTask, deleteTask, updateTask } from "./tasks";
import { createTestDb, otherUserId, seedTestDb } from "./testing/test-db";

const { userId, workspaceId, roadmapId, projectId } = devFixtures;
// userIdが操作し、同じWorkspaceのotherUserIdが受け取る。
const other = otherUserId;
let db: ReturnType<typeof createTestDb>["db"];
const options: { failOn?: RegExp; beforeQuery?: (sql: string) => Promise<void> } = {};

beforeEach(async () => {
  options.failOn = undefined;
  options.beforeQuery = undefined;
  const testDb = createTestDb(options);
  seedTestDb(testDb.sqlite);
  db = testDb.db;
  await db.insert(memberships).values({
    id: "0190a000-0000-7000-8000-000000000099",
    workspaceId,
    userId: other,
    role: "member",
    createdAt: "t",
    updatedAt: "t",
  });
});

const newTask = (assigneeId?: string | null, actor: string = userId) =>
  createTask(db, actor, workspaceId, roadmapId, {
    title: "調査",
    status: "todo",
    priority: "medium",
    ...(assigneeId !== undefined && { assigneeId }),
  });
const update = (taskId: string, body: Record<string, unknown>) =>
  updateTask(db, userId, workspaceId, roadmapId, taskId, body);
const comment = (taskId: string, actor: string = userId) =>
  createComment(db, actor, { workspaceId, roadmapId, taskId }, { body: "メモ" });
const list = (actor = other, search = "") =>
  listNotifications(db, actor, new URLSearchParams(search));
const rows = () => db.select().from(notifications);

describe("通知の作成", () => {
  test("担当者にして作成すると、担当者にだけ通知する", async () => {
    const task = await newTask(other);
    expect(await rows()).toMatchObject([
      { userId: other, actorId: userId, type: "task_assigned", taskId: task.id, readAt: null },
    ]);
    await expect(list()).resolves.toMatchObject({
      unreadCount: 1,
      items: [
        {
          type: "task_assigned",
          actorName: "開発ユーザー",
          taskTitle: "調査",
          roadmapName: "はじめてのロードマップ",
          workspaceName: "開発用",
          projectId,
        },
      ],
      nextCursor: null,
    });
    await expect(list(userId)).resolves.toMatchObject({ unreadCount: 0, items: [] });
  });

  test("担当者が替わったときだけ通知する", async () => {
    const task = await newTask();
    await update(task.id, { assigneeId: other, version: 1 });
    // 同じ担当者のままの保存と、担当を外す保存では通知しない。
    await update(task.id, { assigneeId: other, title: "改名", version: 2 });
    await update(task.id, { assigneeId: null, version: 3 });
    expect(await rows()).toHaveLength(1);
    // 外してから付け直すのは、別の出来事。ラベルの付け替えと同時でも作る。
    await update(task.id, { assigneeId: other, labelIds: [devFixtures.labelId], version: 4 });
    expect(await rows()).toHaveLength(2);
  });

  test("学習メモは担当者へ通知し、自分の操作は通知しない", async () => {
    const mine = await newTask(userId);
    await comment(mine.id);
    await update(mine.id, { assigneeId: userId, version: 1 });
    const unassigned = await newTask();
    await comment(unassigned.id);
    expect(await rows()).toHaveLength(0);

    await comment(mine.id, other);
    expect(await rows()).toMatchObject([{ userId, actorId: other, type: "task_commented" }]);
  });

  test("versionが古くて更新されなければ、通知も作らない", async () => {
    const task = await newTask();
    await update(task.id, { title: "先の変更", version: 1 });
    await expect(update(task.id, { assigneeId: other, version: 1 })).rejects.toMatchObject({
      status: 409,
    });
    expect(await rows()).toHaveLength(0);
  });

  test("読み取りの後に版が進んでも、更新されなければ通知は作らない", async () => {
    const task = await newTask();
    options.beforeQuery = async (sql) => {
      // ラベルなしの更新はbatchになり、文ごとには割り込めないため、担当者の確認の読み取りで割り込む。
      if (!/from "memberships"/.test(sql) || !/"memberships"\."user_id" = \?/.test(sql)) return;
      options.beforeQuery = undefined;
      await db.update(tasks).set({ version: 2 }).where(eq(tasks.id, task.id));
    };
    await expect(update(task.id, { assigneeId: other, version: 1 })).rejects.toMatchObject({
      status: 409,
    });
    expect(await rows()).toHaveLength(0);
  });

  test.each([
    ["作成", () => newTask(other)],
    ["担当の変更", async () => update((await newTask()).id, { assigneeId: other, version: 1 })],
    ["学習メモ", async () => comment((await newTask(userId)).id, other)],
  ])("%sで通知を作れなければ、元の操作も保存しない", async (_, operate) => {
    options.failOn = /insert into "notifications"/;
    await expect(operate()).rejects.toThrow();
    const saved = await db.select().from(tasks);
    expect(saved.filter((task) => task.assigneeId === other)).toHaveLength(0);
    expect(await db.select().from(comments)).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });
});

describe("受け取り設定", () => {
  test("初期値はすべて有効で、保存すると再取得できる", async () => {
    await expect(getNotificationSettings(db, other)).resolves.toEqual({
      taskAssigned: true,
      taskCommented: true,
    });
    for (const value of [
      { taskAssigned: false, taskCommented: true },
      { taskAssigned: true, taskCommented: false },
    ]) {
      await updateNotificationSettings(db, other, value);
      await expect(getNotificationSettings(db, other)).resolves.toEqual(value);
    }
    await expect(getNotificationSettings(db, userId)).resolves.toEqual({
      taskAssigned: true,
      taskCommented: true,
    });
    await expect(updateNotificationSettings(db, other, {})).rejects.toMatchObject({ status: 422 });
  });

  test("無効にした種類は次の出来事から作らず、作成済みの通知は残る", async () => {
    const task = await newTask(other);
    await updateNotificationSettings(db, other, { taskAssigned: false, taskCommented: true });
    await newTask(other);
    await update((await newTask()).id, { assigneeId: other, version: 1 });
    await comment(task.id);
    expect((await rows()).map((row) => row.type).sort()).toEqual([
      "task_assigned",
      "task_commented",
    ]);

    await updateNotificationSettings(db, other, { taskAssigned: true, taskCommented: false });
    await comment(task.id);
    expect(await rows()).toHaveLength(2);
    await newTask(other);
    expect(await rows()).toHaveLength(3);
  });
});

describe("一覧と既読", () => {
  test("新しい順にページを分けて返し、未読数は全体を数える", async () => {
    const task = await newTask(other);
    await comment(task.id);
    await comment(task.id);
    const first = await list(other, "limit=2");
    expect(first.items.map((item) => item.type)).toEqual(["task_commented", "task_commented"]);
    expect(first.unreadCount).toBe(3);
    const rest = await list(other, `limit=2&cursor=${first.nextCursor}`);
    expect(rest.items.map((item) => item.type)).toEqual(["task_assigned"]);
    expect(rest.nextCursor).toBeNull();
    for (const bad of ["limit=0", "limit=51", "cursor=x"]) {
      await expect(list(other, bad)).rejects.toMatchObject({ status: 422 });
    }
  });

  test("本人だけが既読にでき、最初に読んだ日時を残す", async () => {
    await newTask(other);
    const [{ id }] = await rows();
    await expect(markNotificationRead(db, userId, id)).rejects.toMatchObject({ status: 404 });
    expect((await rows())[0].readAt).toBeNull();

    await markNotificationRead(db, other, id);
    const [{ readAt }] = await rows();
    expect(readAt).not.toBeNull();
    await markNotificationRead(db, other, id);
    expect((await rows())[0].readAt).toBe(readAt);
    await expect(list()).resolves.toMatchObject({ unreadCount: 0 });
  });

  test("所属を失ったWorkspaceの通知は、返さず変更もできない", async () => {
    await newTask(other);
    const [{ id }] = await rows();
    await db.update(tasks).set({ assigneeId: null });
    await db.delete(memberships).where(eq(memberships.userId, other));
    await expect(list()).resolves.toMatchObject({ items: [], unreadCount: 0 });
    await expect(markNotificationRead(db, other, id)).rejects.toMatchObject({ status: 404 });
  });

  test.each([
    ["タスク", (taskId: string) => deleteTask(db, userId, workspaceId, roadmapId, taskId)],
    ["ワークスペース", () => db.delete(workspaces).where(eq(workspaces.id, workspaceId))],
  ])("%sを削除すると通知も消える", async (_, remove) => {
    const task = await newTask(other);
    await remove(task.id);
    expect(await rows()).toHaveLength(0);
  });

  test("利用者を削除すると、その人の通知と設定も消える", async () => {
    // 担当や作成者の参照が残らないように、通知の行を直接作る。
    const task = await newTask();
    const guest = "0190a000-0000-7000-8000-0000000000aa";
    await db
      .insert(users)
      .values({ id: guest, name: "客", email: "g@example.com", createdAt: "t", updatedAt: "t" });
    await db.insert(notifications).values({
      id: "0190a000-0000-7000-8000-0000000000ab",
      userId: guest,
      type: "task_assigned",
      workspaceId,
      taskId: task.id,
      actorId: userId,
      eventKey: "k",
      createdAt: "t",
    });
    await updateNotificationSettings(db, guest, { taskAssigned: false, taskCommented: false });
    await db.delete(users).where(eq(users.id, guest));
    expect(await rows()).toHaveLength(0);
    await expect(getNotificationSettings(db, guest)).resolves.toMatchObject({ taskAssigned: true });
  });

  test("学習メモを削除しても、通知は残る", async () => {
    const task = await newTask(other);
    const memo = await comment(task.id);
    await deleteComment(db, userId, { workspaceId, roadmapId, taskId: task.id }, memo.id);
    expect(await rows()).toHaveLength(2);
  });
});
