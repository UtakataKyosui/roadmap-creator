import type { Task } from "@roadmapper/api-contract/models";
import {
  CreateTaskBody,
  ListTasksQueryParams,
  UpdateTaskBody,
} from "@roadmapper/api-contract/zod/tasks/tasks.zod";
import { z } from "zod";

// AI向けのタスクのツール（画面のWebMCPと、サーバーのリモートMCP）が共用する入力と応答。
// 入力は契約のZodスキーマから作り、知らない項目は黙って捨てずに拒否する。
// 並べ替え（before/afterTaskId）は受け付けない。
export const ListTasksToolInput = ListTasksQueryParams.strict();
export const CreateTaskToolInput = CreateTaskBody.strict();
export const UpdateTaskToolInput = UpdateTaskBody.omit({ beforeTaskId: true, afterTaskId: true })
  .extend({ taskId: z.uuid().describe("更新するタスクのid。list_tasksで取得する。") })
  .strict();

export const taskResult = (task: Omit<Task, "roadmapId" | "sortOrder">) => ({
  id: task.id,
  title: task.title,
  description: task.description,
  status: task.status,
  priority: task.priority,
  startDate: task.startDate,
  dueDate: task.dueDate,
  assigneeId: task.assigneeId,
  labelIds: task.labelIds,
  version: task.version,
});
