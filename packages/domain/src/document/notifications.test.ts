import { beforeEach, describe, expect, test } from "vite-plus/test";
import type * as Y from "yjs";
import { addDays } from "../calendar-date";
import { nowIso } from "../ids";
import { createComment, createRoadmap } from "./edit";
import { createPersonalDocument } from "./format";
import {
  getNotificationSettings,
  listNotifications,
  markNotificationRead,
  pruneEvents,
  pruneReadMarks,
  updateNotificationSettings,
} from "./notifications";
import { createTask, deleteTask, updateTask } from "./task-edit";
import {
  createDocument,
  exchange,
  member,
  memberId,
  owner,
  ownerId,
  read,
  replicaOf,
  viewer,
  workspaceId,
} from "./testing";

let doc: Y.Doc;
let projectId: string;
let roadmapId: string;
let personal: Y.Doc;

beforeEach(() => {
  ({ doc, projectId } = createDocument());
  roadmapId = createRoadmap(doc, owner, projectId, { name: "基礎" });
  personal = createPersonalDocument(ownerId);
});

const daysLater = (days: number) => `${addDays(nowIso().slice(0, 10), days)}T12:00:00.000Z`;
const list = (now?: string, userId = ownerId, mine = personal) =>
  listNotifications(
    [{ id: workspaceId, name: "学習", content: read(doc) }],
    mine,
    userId,
    (id) => (id === memberId ? "花子" : undefined),
    now,
  );

describe("通知", () => {
  test("割り当てとコメントを、自分宛てだけ新しい順に返す", () => {
    const taskId = createTask(doc, member, roadmapId, { title: "a", assigneeId: ownerId });
    createComment(doc, member, taskId, { body: "メモ" });
    const { items, unreadCount } = list();
    expect(items).toMatchObject([
      { type: "task_commented", actorName: "花子", taskId, taskTitle: "a" },
      { type: "task_assigned", roadmapId, roadmapName: "基礎", projectId, workspaceName: "学習" },
    ]);
    expect(unreadCount).toBe(2);
    expect(list(undefined, memberId, createPersonalDocument(memberId)).items).toEqual([]);
  });

  test("自分の操作と、担当者のいないタスクへのコメントは通知しない", () => {
    const mine = createTask(doc, owner, roadmapId, { title: "a", assigneeId: ownerId });
    createComment(doc, owner, mine, { body: "メモ" });
    createComment(doc, member, createTask(doc, member, roadmapId, { title: "b" }), { body: "x" });
    expect(list().items).toEqual([]);
  });

  test("今の題名を表示し、消したタスクの通知は出さない", () => {
    const taskId = createTask(doc, member, roadmapId, { title: "a", assigneeId: ownerId });
    updateTask(doc, member, taskId, { title: "改題" });
    expect(list().items[0]?.taskTitle).toBe("改題");
    deleteTask(doc, member, taskId);
    expect(list().items).toEqual([]);
  });

  test("既読は最初の日時を残し、別の端末にも伝わる", () => {
    createTask(doc, member, roadmapId, { title: "a", assigneeId: ownerId });
    const [item] = list().items;
    markNotificationRead(personal, item!.id);
    const { readAt } = list().items[0]!;
    expect(readAt).toEqual(expect.any(String));
    markNotificationRead(personal, item!.id);
    expect(list()).toMatchObject({ items: [{ readAt }], unreadCount: 0 });
    expect(list(undefined, ownerId, replicaOf(personal)).unreadCount).toBe(0);
  });

  test("受け取らない種類は出さない。別々の設定の変更は両方残る", () => {
    const taskId = createTask(doc, member, roadmapId, { title: "a", assigneeId: ownerId });
    createComment(doc, member, taskId, { body: "メモ" });
    expect(getNotificationSettings(personal, ownerId)).toEqual({
      taskAssigned: true,
      taskCommented: true,
    });
    const other = replicaOf(personal);
    updateNotificationSettings(personal, ownerId, { taskAssigned: false, taskCommented: true });
    expect(list().items.map(({ type }) => type)).toEqual(["task_commented"]);
    updateNotificationSettings(other, ownerId, { taskAssigned: true, taskCommented: false });
    exchange(personal, other);
    expect(getNotificationSettings(other, ownerId)).toEqual({
      taskAssigned: false,
      taskCommented: false,
    });
  });

  test("別の人の個人用の文書は使わない", () => {
    expect(() => list(undefined, memberId)).toThrow();
  });
});

describe("90日の整理", () => {
  test("90日までは残し、過ぎたら表示せず消す", () => {
    createTask(doc, member, roadmapId, { title: "a", assigneeId: ownerId });
    markNotificationRead(personal, list().items[0]!.id);
    expect(list(daysLater(90)).items).toHaveLength(1);
    pruneEvents(doc, owner, daysLater(90));
    pruneReadMarks(personal, daysLater(90));
    expect([doc.getMap("events").size, personal.getMap("read").size]).toEqual([1, 1]);

    expect(list(daysLater(91)).items).toEqual([]);
    pruneEvents(doc, viewer, daysLater(91));
    expect(doc.getMap("events").size).toBe(1);
    pruneEvents(doc, owner, daysLater(91));
    pruneReadMarks(personal, daysLater(91));
    expect([doc.getMap("events").size, personal.getMap("read").size]).toEqual([0, 0]);
  });

  test("複数の端末が同時に整理しても、同じ内容になる", () => {
    createTask(doc, member, roadmapId, { title: "a", assigneeId: ownerId });
    const other = replicaOf(doc);
    pruneEvents(doc, owner, daysLater(91));
    pruneEvents(other, member, daysLater(91));
    exchange(doc, other);
    expect(read(doc)).toEqual(read(other));
  });
});
