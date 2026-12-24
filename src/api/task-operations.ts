import type { QueryClient } from "@tanstack/react-query";
import type { Task, TaskCreate, TaskUpdate } from "@roadmapper/api-contract/models";
import { CreateTaskInput, updateTaskInputFor } from "@roadmapper/domain/validation";
import type { ZodType, output } from "zod";
import { ja } from "zod/locales";
import { invalidateTasks } from "./cache";
import { createTask, updateTask } from "./generated/endpoints/tasks/tasks";

// 画面とWebMCPが共用するタスクの操作。入力検証 → 生成クライアント → キャッシュ更新。
// 認証・権限・versionの競合はサーバーが判定し、失敗は ApiError などのまま投げる。

export type TaskScope = { workspaceId: string; roadmapId: string };

export class TaskInputError extends Error {
  readonly details: { path: string; message: string }[];

  constructor(details: TaskInputError["details"]) {
    super("入力が不正です");
    this.name = "TaskInputError";
    this.details = details;
  }
}

const { localeError } = ja();

export const parseTaskInput = <S extends ZodType>(schema: S, data: unknown): output<S> => {
  const result = schema.safeParse(data, { error: localeError });
  if (result.success) return result.data;
  throw new TaskInputError(
    result.error.issues.map((issue) => ({
      path: issue.path.map((segment) => `/${String(segment)}`).join(""),
      message: issue.message,
    })),
  );
};

// signalは、まだ送っていない書き込みを止める。送信した後は、結果を捨てないために中断しない。
export const createTaskOperation = async (
  client: QueryClient,
  { workspaceId, roadmapId }: TaskScope,
  input: TaskCreate,
  signal?: AbortSignal,
) => {
  const data = parseTaskInput(CreateTaskInput, input);
  signal?.throwIfAborted();
  const response = await createTask(workspaceId, roadmapId, data);
  const task = response.data as Task;
  await invalidateTasks(client, workspaceId, roadmapId);
  return task;
};

// currentは変更前のタスク。片方の日付だけを変えるときの期間の検証に使う。
export const updateTaskOperation = async (
  client: QueryClient,
  { workspaceId, roadmapId }: TaskScope,
  current: Pick<Task, "id" | "startDate" | "dueDate">,
  input: TaskUpdate,
  signal?: AbortSignal,
) => {
  const data = parseTaskInput(updateTaskInputFor(current), input);
  signal?.throwIfAborted();
  const response = await updateTask(workspaceId, roadmapId, current.id, data);
  const task = response.data as Task;
  await invalidateTasks(client, workspaceId, roadmapId, current.id);
  return task;
};
