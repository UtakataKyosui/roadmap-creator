import type { TaskCreate, TaskStatus, TaskUpdate } from "@roadmapper/api-contract/models";
import { generateNKeysBetween } from "fractional-indexing";
import type * as Y from "yjs";
import { nowIso, uuidv7 } from "../ids";
import { CreateTaskInput, updateTaskInputFor } from "../validation";
import {
  DocumentEditError,
  invalid,
  LOCAL_EDIT,
  parseInput,
  recordEvent,
  requireItem,
  requirePermission,
  writeChanges,
  type Editor,
} from "./edit";
import { bySortOrder, editableItems, insertItem, readItem, recordItems } from "./format";

type Sibling = { id: string; sortOrder: string };

// 同じロードマップ、同じ状態の列を、画面と同じ順に返す。画面に出せない項目は数えない。
const columnOf = (doc: Y.Doc, roadmapId: string, status: TaskStatus, excludeId?: string) => {
  const column: Sibling[] = [];
  for (const [id, item] of editableItems(doc, "tasks")) {
    if (id === excludeId || item.get("roadmapId") !== roadmapId || item.get("status") !== status) {
      continue;
    }
    const task = readItem(doc, "tasks", id);
    if (task) column.push({ id, sortOrder: task.sortOrder });
  }
  return column.sort(bySortOrder);
};

// 移動先の直前・直後のタスクから、列の何番目に入れるかを決める。
const positionFor = (
  column: readonly Sibling[],
  before: string | null | undefined,
  after: string | null | undefined,
) => {
  const indexOf = (id: string, path: string) => {
    const index = column.findIndex((task) => task.id === id);
    if (index < 0) throw invalid(path, "移動先の列にあるタスクを指定してください");
    return index;
  };
  const afterBefore =
    before === undefined ? undefined : before === null ? 0 : indexOf(before, "/beforeTaskId") + 1;
  const beforeAfter =
    after === undefined
      ? undefined
      : after === null
        ? column.length
        : indexOf(after, "/afterTaskId");
  if (afterBefore !== undefined && beforeAfter !== undefined && afterBefore !== beforeAfter) {
    throw invalid("/beforeTaskId", "指定した直前・直後のタスクは隣り合っていません");
  }
  return afterBefore ?? beforeAfter ?? column.length;
};

/**
 * 列のposition番目に入れるキーを決める。
 * 同時の操作で前後のキーが重なっていると間に入れられないため、重なったタスクも振り直す。
 */
const keysForInsert = (column: readonly Sibling[], position: number) => {
  const lower = column[position - 1]?.sortOrder ?? null;
  let end = position;
  while (lower !== null && end < column.length && column[end]!.sortOrder <= lower) end += 1;
  const upper = column[end]?.sortOrder ?? null;
  try {
    const [key, ...rest] = generateNKeysBetween(lower, upper, 1 + end - position);
    return {
      key: key!,
      renumbered: rest.map((sortOrder, index) => ({
        id: column[position + index]!.id,
        sortOrder,
      })),
    };
  } catch {
    // 採番の規則に合わないキーがあれば、列全体を振り直す。
    const keys = generateNKeysBetween(null, null, column.length + 1);
    const [key] = keys.splice(position, 1);
    return {
      key: key!,
      renumbered: column.map(({ id }, index) => ({ id, sortOrder: keys[index]! })),
    };
  }
};

const applyRenumbering = (doc: Y.Doc, renumbered: readonly Sibling[]) => {
  for (const { id, sortOrder } of renumbered) {
    editableItems(doc, "tasks").get(id)!.set("sortOrder", sortOrder);
  }
};

const MAX_LABELS = 50;

const checkReferences = (
  doc: Y.Doc,
  editor: Editor,
  { assigneeId, labelIds = [] }: { assigneeId?: string | null; labelIds?: readonly string[] },
) => {
  const details: { path: string; message: string }[] = [];
  if (assigneeId && !editor.memberIds.has(assigneeId)) {
    details.push({ path: "/assigneeId", message: "同じWorkspaceのメンバーではありません" });
  }
  if (labelIds.length > MAX_LABELS) {
    details.push({ path: "/labelIds", message: `ラベルは${MAX_LABELS}個まで付けられます` });
  }
  labelIds.forEach((labelId, index) => {
    if (!readItem(doc, "labels", labelId)) {
      details.push({
        path: `/labelIds/${index}`,
        message: "同じWorkspaceのラベルではありません",
      });
    }
  });
  if (details.length > 0) throw new DocumentEditError("invalid", "入力が不正です", details);
};

/** 列の末尾に作る。 */
export const createTask = (doc: Y.Doc, editor: Editor, roadmapId: string, body: TaskCreate) => {
  requirePermission(editor, "edit");
  requireItem(doc, "roadmaps", roadmapId);
  const input = parseInput(CreateTaskInput, body);
  const labelIds = [...new Set(input.labelIds)];
  checkReferences(doc, editor, { assigneeId: input.assigneeId, labelIds });
  const column = columnOf(doc, roadmapId, input.status);
  const { key, renumbered } = keysForInsert(column, column.length);
  const assigneeId = input.assigneeId ?? null;
  const id = uuidv7();
  const now = nowIso();
  doc.transact(() => {
    applyRenumbering(doc, renumbered);
    insertItem(doc, "tasks", id, {
      roadmapId,
      title: input.title,
      description: input.description ?? null,
      status: input.status,
      priority: input.priority,
      assigneeId,
      startDate: input.startDate ?? null,
      dueDate: input.dueDate ?? null,
      labels: Object.fromEntries(labelIds.map((labelId) => [labelId, true as const])),
      sortOrder: key,
      createdBy: editor.userId,
      createdAt: now,
      updatedAt: now,
    });
    recordEvent(doc, editor, { type: "task_assigned", taskId: id, recipientId: assigneeId });
  }, LOCAL_EDIT);
  return id;
};

/** 渡した項目だけを変える。状態だけを変えると、移動先の列の末尾に入る。 */
export const updateTask = (
  doc: Y.Doc,
  editor: Editor,
  taskId: string,
  body: Omit<TaskUpdate, "version">,
) => {
  requirePermission(editor, "edit");
  const current = requireItem(doc, "tasks", taskId);
  // 統合で日付が逆転していても、日付以外は直せるようにする。
  const touchesDates = body.startDate !== undefined || body.dueDate !== undefined;
  const {
    version: _version,
    labelIds,
    beforeTaskId,
    afterTaskId,
    ...changes
  } = parseInput(updateTaskInputFor(touchesDates ? current : {}), { ...body, version: 1 });
  checkReferences(doc, editor, { assigneeId: changes.assigneeId, labelIds });

  const status = changes.status ?? current.status;
  const moves =
    status !== current.status || beforeTaskId !== undefined || afterTaskId !== undefined;
  const column = moves ? columnOf(doc, current.roadmapId, status, taskId) : [];
  const placement = moves
    ? keysForInsert(column, positionFor(column, beforeTaskId, afterTaskId))
    : undefined;

  doc.transact(() => {
    if (placement) applyRenumbering(doc, placement.renumbered);
    writeChanges(doc, "tasks", taskId, { ...changes, sortOrder: placement?.key });
    if (labelIds) {
      const task = editableItems(doc, "tasks").get(taskId)!;
      const labels = task.get("labels") as Y.Map<true>;
      const next = new Set(labelIds);
      const removed = [...labels.keys()].filter((labelId) => !next.has(labelId));
      const added = [...next].filter((labelId) => !labels.has(labelId));
      for (const labelId of removed) labels.delete(labelId);
      for (const labelId of added) labels.set(labelId, true);
      if (removed.length + added.length > 0) task.set("updatedAt", nowIso());
    }
    if (changes.assigneeId && changes.assigneeId !== current.assigneeId) {
      recordEvent(doc, editor, {
        type: "task_assigned",
        taskId,
        recipientId: changes.assigneeId,
      });
    }
  }, LOCAL_EDIT);
};

/** タスクのメモと出来事も消す。 */
export const deleteTask = (doc: Y.Doc, editor: Editor, taskId: string) => {
  requirePermission(editor, "edit");
  requireItem(doc, "tasks", taskId);
  doc.transact(() => {
    editableItems(doc, "tasks").delete(taskId);
    for (const collection of ["comments", "events"] as const) {
      const items = recordItems(doc, collection);
      for (const [id, item] of items) if (item.taskId === taskId) items.delete(id);
    }
  }, LOCAL_EDIT);
};
