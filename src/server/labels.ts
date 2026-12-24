import { and, eq } from "drizzle-orm";
import type { ZodType } from "zod";
import { CreateLabelBody, UpdateLabelBody } from "@roadmapper/api-contract/zod/labels/labels.zod";
import { labels } from "../../db/schema";
import { assertIds, requirePermission } from "./access";
import type { Db } from "./db";
import { notFound, parseInput, validationFailed } from "./errors";
import { nowIso, uuidv7 } from "./ids";

// ラベルは学習内容を分けるための道具なので、編集できるメンバー（viewer以外）なら管理できる。
const parseLabel = (schema: ZodType<{ name: string; color: string }>, body: unknown) => {
  const input = parseInput(schema, body);
  const name = input.name.trim();
  if (!name) throw validationFailed([{ path: "/name", message: "ラベル名を入力してください" }]);
  return { name, color: input.color };
};

const isNameTaken = (error: unknown): boolean =>
  error instanceof Error &&
  (/UNIQUE constraint failed: labels\.workspace_id, labels\.name/.test(error.message) ||
    isNameTaken(error.cause));

// 同名は事前に調べず一意索引に任せる。同時の作成・改名でも、同じ422になる。
const rejectTakenName = async <T>(write: () => PromiseLike<T>) => {
  try {
    return await write();
  } catch (error) {
    if (!isNameTaken(error)) throw error;
    throw validationFailed([{ path: "/name", message: "同じ名前のラベルがあります" }]);
  }
};

const inWorkspace = (workspaceId: string, labelId: string) =>
  and(eq(labels.id, labelId), eq(labels.workspaceId, workspaceId));

export const createLabel = async (db: Db, actorId: string, workspaceId: string, body: unknown) => {
  assertIds(workspaceId);
  await requirePermission(db, workspaceId, actorId, "edit");
  const input = parseLabel(CreateLabelBody, body);
  const now = nowIso();
  const [created] = await rejectTakenName(() =>
    db
      .insert(labels)
      .values({ id: uuidv7(), workspaceId, ...input, createdAt: now, updatedAt: now })
      .returning(),
  );
  return created;
};

export const updateLabel = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  labelId: string,
  body: unknown,
) => {
  assertIds(workspaceId, labelId);
  await requirePermission(db, workspaceId, actorId, "edit");
  const input = parseLabel(UpdateLabelBody, body);
  const [updated] = await rejectTakenName(() =>
    db
      .update(labels)
      .set({ ...input, updatedAt: nowIso() })
      .where(inWorkspace(workspaceId, labelId))
      .returning(),
  );
  if (!updated) throw notFound();
  return updated;
};

export const deleteLabel = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  labelId: string,
) => {
  assertIds(workspaceId, labelId);
  await requirePermission(db, workspaceId, actorId, "edit");
  // タスクとの紐づけは外部キーの連鎖削除で消える。
  const [deleted] = await db
    .delete(labels)
    .where(inWorkspace(workspaceId, labelId))
    .returning({ id: labels.id });
  if (!deleted) throw notFound();
};
