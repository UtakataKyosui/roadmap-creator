import type { Notification, NotificationSettings } from "@roadmapper/api-contract/models";
import type * as Y from "yjs";
import { addDays } from "../calendar-date";
import { nowIso } from "../ids";
import { can } from "../permissions";
import { LOCAL_EDIT, type Editor } from "./edit";
import { assertReadable, byCreatedAt, recordItems } from "./format";
import type { OpenWorkspace } from "./my-tasks";

// 本人だけの文書。通知の既読（read: 出来事のID → 日時）と、受け取りの設定（settings）を持つ。

const EVENT_RETENTION_DAYS = 90;

// 日時の先頭10文字はUTCの日付。
const retentionStart = (now: string) => addDays(now.slice(0, 10), -EVENT_RETENTION_DAYS);

const readAtOf = (personal: Y.Doc) => personal.getMap<string>("read");

export const getNotificationSettings = (personal: Y.Doc, userId: string): NotificationSettings => {
  assertReadable(personal, "personal", userId);
  const settings = personal.getMap("settings");
  return {
    taskAssigned: settings.get("taskAssigned") !== false,
    taskCommented: settings.get("taskCommented") !== false,
  };
};

/** 変えた項目だけを書き、別の端末で同時に変えた項目を打ち消さない。 */
export const updateNotificationSettings = (
  personal: Y.Doc,
  userId: string,
  next: NotificationSettings,
) => {
  const current = getNotificationSettings(personal, userId);
  personal.transact(() => {
    for (const key of ["taskAssigned", "taskCommented"] as const) {
      if (current[key] !== next[key]) personal.getMap("settings").set(key, next[key]);
    }
  }, LOCAL_EDIT);
};

/** 最初に既読にした日時を残す。 */
export const markNotificationRead = (personal: Y.Doc, notificationId: string) => {
  const read = readAtOf(personal);
  if (read.has(notificationId)) return;
  personal.transact(() => read.set(notificationId, nowIso()), LOCAL_EDIT);
};

/** 自分宛ての通知を新しい順に返す。受け取らない設定の種類は、過去の分も含めて出さない。 */
export const listNotifications = (
  workspaces: readonly OpenWorkspace[],
  personal: Y.Doc,
  userId: string,
  nameOf: (userId: string) => string | undefined,
  now = nowIso(),
): { items: Notification[]; unreadCount: number } => {
  const settings = getNotificationSettings(personal, userId);
  const enabled = { task_assigned: settings.taskAssigned, task_commented: settings.taskCommented };
  const read = readAtOf(personal);
  const oldest = retentionStart(now);
  const items = workspaces
    .flatMap(({ id: workspaceId, name: workspaceName, content }) => {
      const tasks = new Map(content.tasks.map((task) => [task.id, task]));
      const roadmaps = new Map(content.roadmaps.map((roadmap) => [roadmap.id, roadmap]));
      return content.events.flatMap((event): Notification[] => {
        const task = tasks.get(event.taskId);
        const roadmap = task && roadmaps.get(task.roadmapId);
        if (event.recipientId !== userId || !enabled[event.type] || !roadmap) return [];
        if (event.createdAt < oldest) return [];
        return [
          {
            id: event.id,
            type: event.type,
            actorName: nameOf(event.actorId) ?? "以前のメンバー",
            taskId: task.id,
            taskTitle: task.title,
            roadmapId: roadmap.id,
            roadmapName: roadmap.name,
            projectId: roadmap.projectId,
            workspaceId,
            workspaceName,
            readAt: read.get(event.id) ?? null,
            createdAt: event.createdAt,
          },
        ];
      });
    })
    .sort((a, b) => byCreatedAt(b, a));
  return { items, unreadCount: items.filter(({ readAt }) => readAt === null).length };
};

/** 90日を過ぎた出来事を消す。どの端末で何度行っても、結果は同じになる。編集できない人の端末では何もしない。 */
export const pruneEvents = (doc: Y.Doc, editor: Editor, now = nowIso()) => {
  if (!can(editor.role, "edit")) return;
  const events = recordItems(doc, "events");
  const expired = [...events].filter(([, event]) => event.createdAt < retentionStart(now));
  if (expired.length === 0) return;
  doc.transact(() => expired.forEach(([id]) => events.delete(id)), LOCAL_EDIT);
};

/** 既読は出来事より後に付くので、90日を過ぎた既読の出来事はもう残っていない。 */
export const pruneReadMarks = (personal: Y.Doc, now = nowIso()) => {
  const read = readAtOf(personal);
  const expired = [...read].filter(([, readAt]) => readAt < retentionStart(now));
  if (expired.length === 0) return;
  personal.transact(() => expired.forEach(([id]) => read.delete(id)), LOCAL_EDIT);
};
