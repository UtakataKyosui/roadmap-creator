import { type SQL, and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import {
  ListNotificationsQueryParams,
  UpdateNotificationSettingsBody,
} from "@roadmapper/api-contract/zod/notifications/notifications.zod";
import type { NotificationType } from "@roadmapper/api-contract/models";
import {
  memberships,
  notificationSettings,
  notifications,
  roadmaps,
  tasks,
  users,
  workspaces,
} from "../../db/schema";
import { assertIds } from "./access";
import type { Db } from "./db";
import { notFound, parseInput, validationFailed } from "./errors";
import { isUuid, nowIso, uuidv7 } from "./ids";

// 通知の種類ごとの、受け取り設定の列。
const enabledColumn = {
  task_assigned: notificationSettings.taskAssigned,
  task_commented: notificationSettings.taskCommented,
} satisfies Record<NotificationType, unknown>;

// タスクについての通知を作る文。元の操作と同じbatchに入れ、片方だけが残らないようにする。
// 受け取る人・条件・受け取り設定は、batch（トランザクション）の中のDBの値で判定する。
// 自分の操作と、受け取りを無効にした種類は作らない。
export const notifyTask = (
  db: Db,
  event: {
    type: NotificationType;
    actorId: string;
    taskId: string;
    // 受け取る人。省略はタスクの担当者。
    recipientId?: string;
    eventKey: string;
    when?: SQL;
  },
) => {
  const recipient = event.recipientId ? sql`${event.recipientId}` : sql`${tasks.assigneeId}`;
  return db
    .insert(notifications)
    .select(
      // 列の順はスキーマの定義順。担当者がいなければ、<> の比較で行がなくなる。
      sql`select ${uuidv7()}, ${recipient}, ${event.type}, ${tasks.workspaceId}, ${tasks.id}, ${event.actorId}, ${event.eventKey}, null, ${nowIso()} from ${tasks} where ${tasks.id} = ${event.taskId} and ${recipient} <> ${event.actorId} and not exists (select 1 from ${notificationSettings} where ${notificationSettings.userId} = ${recipient} and ${enabledColumn[event.type]} = 0)${event.when ? sql` and ${event.when}` : sql``}`,
    )
    .onConflictDoNothing();
};

// 所属を失ったWorkspaceの通知は、取得も変更もできない。
const memberOfNotification = (actorId: string) =>
  and(eq(memberships.workspaceId, notifications.workspaceId), eq(memberships.userId, actorId));

export const listNotifications = async (db: Db, actorId: string, search: URLSearchParams) => {
  const query = parseInput(ListNotificationsQueryParams, {
    limit: search.has("limit") ? Number(search.get("limit")) : undefined,
    cursor: search.get("cursor") ?? undefined,
  });
  if (query.cursor !== undefined && !isUuid(query.cursor)) {
    throw validationFailed([{ path: "/cursor", message: "cursorが不正です" }]);
  }
  const mine = eq(notifications.userId, actorId);
  const [rows, [unread]] = await Promise.all([
    db
      .select({
        id: notifications.id,
        type: notifications.type,
        actorName: users.name,
        taskId: tasks.id,
        taskTitle: tasks.title,
        roadmapId: roadmaps.id,
        roadmapName: roadmaps.name,
        projectId: roadmaps.projectId,
        workspaceId: workspaces.id,
        workspaceName: workspaces.name,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .innerJoin(memberships, memberOfNotification(actorId))
      .innerJoin(tasks, eq(tasks.id, notifications.taskId))
      .innerJoin(roadmaps, eq(roadmaps.id, tasks.roadmapId))
      .innerJoin(workspaces, eq(workspaces.id, notifications.workspaceId))
      .innerJoin(users, eq(users.id, notifications.actorId))
      .where(and(mine, query.cursor ? lt(notifications.id, query.cursor) : undefined))
      .orderBy(desc(notifications.id))
      .limit(query.limit + 1),
    db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(notifications)
      .innerJoin(memberships, memberOfNotification(actorId))
      .where(and(mine, isNull(notifications.readAt))),
  ]);
  const items = rows.slice(0, query.limit);
  return {
    items,
    unreadCount: unread.count,
    nextCursor: rows.length > query.limit ? items[items.length - 1].id : null,
  };
};

export const markNotificationRead = async (db: Db, actorId: string, notificationId: string) => {
  assertIds(notificationId);
  const updated = await db
    .update(notifications)
    // 最初に既読にした日時を残す。
    .set({ readAt: sql`coalesce(${notifications.readAt}, ${nowIso()})` })
    .where(
      and(
        eq(notifications.id, notificationId),
        eq(notifications.userId, actorId),
        sql`exists (select 1 from ${memberships} where ${memberships.workspaceId} = ${notifications.workspaceId} and ${memberships.userId} = ${actorId})`,
      ),
    )
    .returning({ id: notifications.id });
  if (updated.length === 0) throw notFound();
};

export const getNotificationSettings = async (db: Db, actorId: string) => {
  const [row] = await db
    .select({
      taskAssigned: notificationSettings.taskAssigned,
      taskCommented: notificationSettings.taskCommented,
    })
    .from(notificationSettings)
    .where(eq(notificationSettings.userId, actorId));
  return row ?? { taskAssigned: true, taskCommented: true };
};

export const updateNotificationSettings = async (db: Db, actorId: string, body: unknown) => {
  const input = parseInput(UpdateNotificationSettingsBody, body);
  const values = { ...input, updatedAt: nowIso() };
  await db
    .insert(notificationSettings)
    .values({ userId: actorId, ...values })
    .onConflictDoUpdate({ target: notificationSettings.userId, set: values });
  return input;
};
