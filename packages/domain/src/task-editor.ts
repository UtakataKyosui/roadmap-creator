import type { Task, TaskCreate, TaskStatus, TaskUpdate } from "@roadmapper/api-contract/models";
import { CreateTaskInput } from "./validation";

export const initialTaskInput = (status: TaskStatus = "todo"): TaskCreate => ({
  title: "",
  description: null,
  assigneeId: null,
  startDate: null,
  dueDate: null,
  status,
  priority: "medium",
  labelIds: [],
});

export const taskInput = (task: Task): TaskCreate => ({
  title: task.title,
  description: task.description,
  assigneeId: task.assigneeId,
  startDate: task.startDate,
  dueDate: task.dueDate,
  status: task.status,
  priority: task.priority,
  labelIds: [...task.labelIds],
});

// ラベルは集合なので、順序をそろえて比べる。
const comparable = (input: TaskCreate): TaskCreate => ({
  ...input,
  labelIds: input.labelIds && [...input.labelIds].sort(),
});

const changedEntries = (original: TaskCreate, input: TaskCreate) => {
  const before = comparable(original);
  const after = comparable(input);
  return Object.entries(input).filter(([key]) => {
    const field = key as keyof TaskCreate;
    return JSON.stringify(after[field]) !== JSON.stringify(before[field]);
  });
};

export const isTaskInputChanged = (original: TaskCreate, input: TaskCreate) =>
  changedEntries(original, input).length > 0;

// 削除されたラベルを選択から外す。開いたままの画面が、見えないラベルを比べたり送ったりしないようにする。
// 一覧を取得できていないときは、何も外さない。
export const withKnownLabels = <T extends { labelIds?: string[] }>(
  input: T,
  known: ReadonlySet<string> | undefined,
): T =>
  known && input.labelIds
    ? { ...input, labelIds: input.labelIds.filter((id) => known.has(id)) }
    : input;

// レスポンスから監査情報を送らず、変更された入力だけをPATCHする。
export const taskPatch = (current: Task, input: TaskCreate): TaskUpdate => ({
  version: current.version,
  ...Object.fromEntries(changedEntries(taskInput(current), input)),
});

export const validateTaskInput = (input: TaskCreate) => CreateTaskInput.safeParse(input);
