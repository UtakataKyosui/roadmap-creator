import { and, asc, eq } from "drizzle-orm";
import { CreateCommentBody } from "@roadmapper/api-contract/zod/comments/comments.zod";
import { comments } from "../../db/schema";
import { assertIds, requirePermission } from "./access";
import type { Db } from "./db";
import { forbidden, notFound, parseInput, validationFailed } from "./errors";
import { nowIso, uuidv7 } from "./ids";
import { notifyTask } from "./notifications";
import { getTask } from "./tasks";

type TaskPath = { workspaceId: string; roadmapId: string; taskId: string };

// メンバーであることと、タスクが指定のロードマップにあることを確かめる。書き込みはrequireWritableTaskを使う。
const requireTask = (db: Db, actorId: string, { workspaceId, roadmapId, taskId }: TaskPath) =>
  getTask(db, actorId, workspaceId, roadmapId, taskId);

const requireWritableTask = async (db: Db, actorId: string, path: TaskPath) => {
  await requireTask(db, actorId, path);
  await requirePermission(db, path.workspaceId, actorId, "edit");
};

export const listComments = async (db: Db, actorId: string, path: TaskPath) => {
  await requireTask(db, actorId, path);
  return db
    .select()
    .from(comments)
    .where(eq(comments.taskId, path.taskId))
    .orderBy(asc(comments.createdAt), asc(comments.id));
};

export const createComment = async (db: Db, actorId: string, path: TaskPath, input: unknown) => {
  await requireWritableTask(db, actorId, path);
  const body = parseInput(CreateCommentBody, input).body.trim();
  // OpenAPIのminLengthは空白のみを許すため、サーバー側で拒否する。
  if (body === "") throw validationFailed([{ path: "/body", message: "メモを入力してください" }]);
  const now = nowIso();
  const id = uuidv7();
  const [[created]] = await db.batch([
    db
      .insert(comments)
      .values({
        id,
        taskId: path.taskId,
        authorId: actorId,
        body,
        createdAt: now,
        updatedAt: now,
      })
      .returning(),
    // 担当者へ知らせる。
    notifyTask(db, {
      type: "task_commented",
      actorId,
      taskId: path.taskId,
      eventKey: `comment:${id}`,
    }),
  ]);
  return created;
};

// 削除できるのは投稿者だけ。ownerやadminでも、他の人のメモは消せない。
export const deleteComment = async (db: Db, actorId: string, path: TaskPath, commentId: string) => {
  assertIds(commentId);
  await requireWritableTask(db, actorId, path);
  const target = and(eq(comments.id, commentId), eq(comments.taskId, path.taskId));
  const deleted = await db
    .delete(comments)
    .where(and(target, eq(comments.authorId, actorId)))
    .returning({ id: comments.id });
  if (deleted.length > 0) return;
  const [existing] = await db.select({ id: comments.id }).from(comments).where(target);
  throw existing ? forbidden() : notFound();
};
