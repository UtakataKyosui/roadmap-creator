import type {
  CommentCreate,
  LabelInput,
  MembershipRole,
  ProjectCreate,
  ProjectUpdate,
  RoadmapCreate,
  RoadmapUpdate,
} from "@roadmapper/api-contract/models";
import { CreateCommentBody } from "@roadmapper/api-contract/zod/comments/comments.zod";
import { CreateLabelBody } from "@roadmapper/api-contract/zod/labels/labels.zod";
import {
  CreateProjectBody,
  UpdateProjectBody,
} from "@roadmapper/api-contract/zod/projects/projects.zod";
import {
  CreateRoadmapBody,
  DuplicateRoadmapBody,
  UpdateRoadmapBody,
} from "@roadmapper/api-contract/zod/roadmaps/roadmaps.zod";
import { generateNKeysBetween } from "fractional-indexing";
import type * as Y from "yjs";
import type { ZodType, output } from "zod";
import { ja } from "zod/locales";
import { nowIso, uuidv7 } from "../ids";
import { can, type Permission } from "../permissions";
import { validateRoadmapPeriod } from "../roadmap";
import {
  bySortOrder,
  editableItems,
  insertItem,
  readItem,
  recordItems,
  type Collection,
  type EditableCollection,
  type Stored,
} from "./format";

/** 操作する人と、担当者に選べる人。 */
export type Editor = {
  readonly userId: string;
  readonly role: MembershipRole;
  readonly memberIds: ReadonlySet<string>;
};

/** 手元の変更であることを示す印。Driveや中継から届いた変更と見分ける。 */
export const LOCAL_EDIT = "local-edit";

/** 操作できない。文書は変わっていない。 */
export class DocumentEditError extends Error {
  readonly _tag = "DocumentEditError";
  readonly code: "forbidden" | "not_found" | "invalid";
  readonly details: ReadonlyArray<{ path: string; message: string }>;

  constructor(
    code: DocumentEditError["code"],
    message: string,
    details: DocumentEditError["details"] = [],
  ) {
    super(message);
    this.name = "DocumentEditError";
    this.code = code;
    this.details = details;
  }
}

export const invalid = (path: string, message: string) =>
  new DocumentEditError("invalid", message, [{ path, message }]);

const { localeError } = ja();

export const parseInput = <S extends ZodType>(schema: S, input: unknown): output<S> => {
  const result = schema.safeParse(input, { error: localeError });
  if (result.success) return result.data;
  const details = result.error.issues.map((issue) => ({
    path: issue.path.map((key) => `/${String(key)}`).join(""),
    message: issue.message,
  }));
  throw new DocumentEditError("invalid", "入力が不正です", details);
};

export const requirePermission = (editor: Editor, permission: Permission) => {
  if (!can(editor.role, permission)) {
    throw new DocumentEditError("forbidden", "この操作を行う権限がありません");
  }
};

export const requireItem = <C extends Collection>(doc: Y.Doc, collection: C, itemId: string) => {
  const item = readItem(doc, collection, itemId);
  if (!item) throw new DocumentEditError("not_found", "対象が見つかりません");
  return item;
};

/**
 * 値が変わる属性だけを書く。同じ値を書くと、他の人の同時の変更を打ち消すことがある。
 */
export const writeChanges = <C extends EditableCollection>(
  doc: Y.Doc,
  collection: C,
  itemId: string,
  changes: Partial<Omit<Stored<C>, "labels">>,
) => {
  const item = editableItems(doc, collection).get(itemId)!;
  const changed = Object.entries(changes).filter(
    ([key, value]) => value !== undefined && item.get(key) !== value,
  );
  if (changed.length === 0) return;
  for (const [key, value] of changed) item.set(key, value);
  item.set("updatedAt", nowIso());
};

const trimmedName = (name: string) => {
  const trimmed = name.trim();
  if (trimmed === "") throw invalid("/name", "名称を入力してください");
  return trimmed;
};

// アーカイブ済みなら、最初にアーカイブした日時を保つ。
const archivedAtFor = (archived: boolean | undefined, current: string | null) =>
  archived === undefined ? undefined : archived ? (current ?? nowIso()) : null;

const checkPeriod = (startDate: string | null, dueDate: string | null) => {
  const message = validateRoadmapPeriod({ startDate, dueDate });
  if (message) throw invalid("/dueDate", message);
};

export const createProject = (doc: Y.Doc, editor: Editor, body: ProjectCreate) => {
  requirePermission(editor, "manage");
  const name = trimmedName(parseInput(CreateProjectBody, body).name);
  const id = uuidv7();
  const now = nowIso();
  doc.transact(
    () =>
      insertItem(doc, "projects", id, { name, archivedAt: null, createdAt: now, updatedAt: now }),
    LOCAL_EDIT,
  );
  return id;
};

export const updateProject = (
  doc: Y.Doc,
  editor: Editor,
  projectId: string,
  body: Omit<ProjectUpdate, "version">,
) => {
  requirePermission(editor, "manage");
  const current = requireItem(doc, "projects", projectId);
  const input = parseInput(UpdateProjectBody.omit({ version: true }), body);
  const changes = {
    name: input.name === undefined ? undefined : trimmedName(input.name),
    archivedAt: archivedAtFor(input.archived, current.archivedAt),
  };
  doc.transact(() => writeChanges(doc, "projects", projectId, changes), LOCAL_EDIT);
};

export const createRoadmap = (
  doc: Y.Doc,
  editor: Editor,
  projectId: string,
  body: RoadmapCreate,
) => {
  requirePermission(editor, "edit");
  requireItem(doc, "projects", projectId);
  const input = parseInput(CreateRoadmapBody, body);
  const { description = null, startDate = null, dueDate = null } = input;
  checkPeriod(startDate, dueDate);
  const name = trimmedName(input.name);
  const id = uuidv7();
  const now = nowIso();
  doc.transact(
    () =>
      insertItem(doc, "roadmaps", id, {
        projectId,
        name,
        description,
        startDate,
        dueDate,
        archivedAt: null,
        createdBy: editor.userId,
        createdAt: now,
        updatedAt: now,
      }),
    LOCAL_EDIT,
  );
  return id;
};

export const updateRoadmap = (
  doc: Y.Doc,
  editor: Editor,
  roadmapId: string,
  body: Omit<RoadmapUpdate, "version">,
) => {
  requirePermission(editor, "edit");
  const current = requireItem(doc, "roadmaps", roadmapId);
  const { name, archived, ...input } = parseInput(UpdateRoadmapBody.omit({ version: true }), body);
  // 統合で日付が逆転していても、日付以外は直せるようにする。
  if (input.startDate !== undefined || input.dueDate !== undefined) {
    checkPeriod(
      input.startDate === undefined ? current.startDate : input.startDate,
      input.dueDate === undefined ? current.dueDate : input.dueDate,
    );
  }
  const changes = {
    ...input,
    name: name === undefined ? undefined : trimmedName(name),
    archivedAt: archivedAtFor(archived, current.archivedAt),
  };
  doc.transact(() => writeChanges(doc, "roadmaps", roadmapId, changes), LOCAL_EDIT);
};

/** タスクを、メモと出来事と一緒に消す。transactの中で呼ぶ。 */
export const removeTasks = (doc: Y.Doc, taskIds: ReadonlySet<string>) => {
  const tasks = editableItems(doc, "tasks");
  for (const id of taskIds) tasks.delete(id);
  for (const collection of ["comments", "events"] as const) {
    const items = recordItems(doc, collection);
    for (const [id, item] of items) if (taskIds.has(item.taskId)) items.delete(id);
  }
};

// 形式に合わず表示できない項目も残さないよう、親のIDだけで探す。
const childIds = (
  doc: Y.Doc,
  collection: "roadmaps" | "tasks",
  parentKey: "projectId" | "roadmapId",
  parentIds: ReadonlySet<unknown>,
) =>
  new Set(
    [...editableItems(doc, collection)]
      .filter(([, item]) => parentIds.has(item.get(parentKey)))
      .map(([id]) => id),
  );

const removeRoadmaps = (doc: Y.Doc, roadmapIds: ReadonlySet<string>) => {
  const roadmaps = editableItems(doc, "roadmaps");
  for (const id of roadmapIds) roadmaps.delete(id);
  removeTasks(doc, childIds(doc, "tasks", "roadmapId", roadmapIds));
};

/**
 * 属するロードマップとタスク、そのメモと出来事も消す。元に戻せない。ラベルは残す。
 * 同時に別の端末で足された項目は文書に残りうるが、親がないため読み取りのときに除く。
 */
export const deleteProject = (doc: Y.Doc, editor: Editor, projectId: string) => {
  requirePermission(editor, "manage");
  requireItem(doc, "projects", projectId);
  doc.transact(() => {
    editableItems(doc, "projects").delete(projectId);
    removeRoadmaps(doc, childIds(doc, "roadmaps", "projectId", new Set([projectId])));
  }, LOCAL_EDIT);
};

/** 属するタスク、そのメモと出来事も消す。元に戻せない。同時に足された項目はdeleteProjectと同じ。 */
export const deleteRoadmap = (doc: Y.Doc, editor: Editor, roadmapId: string) => {
  requirePermission(editor, "edit");
  requireItem(doc, "roadmaps", roadmapId);
  doc.transact(() => removeRoadmaps(doc, new Set([roadmapId])), LOCAL_EDIT);
};

/** タスクとラベルを写す。全件を未着手にし、担当者、日付、メモは写さない。 */
export const duplicateRoadmap = (
  doc: Y.Doc,
  editor: Editor,
  roadmapId: string,
  body: { name: string },
) => {
  requirePermission(editor, "edit");
  const source = requireItem(doc, "roadmaps", roadmapId);
  const name = trimmedName(parseInput(DuplicateRoadmapBody, body).name);
  const originals = [...editableItems(doc, "tasks")]
    .filter(([, task]) => task.get("roadmapId") === roadmapId)
    .flatMap(([id]) => {
      const task = readItem(doc, "tasks", id);
      return task ? [{ ...task, id }] : [];
    })
    .sort(bySortOrder);
  // 並び順は列ごとに採番されているため、全体の順で振り直す。
  const keys = generateNKeysBetween(null, null, originals.length);
  const copyId = uuidv7();
  const now = nowIso();
  const audit = { createdBy: editor.userId, createdAt: now, updatedAt: now };
  doc.transact(() => {
    insertItem(doc, "roadmaps", copyId, {
      projectId: source.projectId,
      name,
      description: source.description,
      startDate: null,
      dueDate: null,
      archivedAt: null,
      ...audit,
    });
    originals.forEach(({ title, description, priority, labels }, index) =>
      insertItem(doc, "tasks", uuidv7(), {
        roadmapId: copyId,
        title,
        description,
        status: "todo",
        priority,
        assigneeId: null,
        startDate: null,
        dueDate: null,
        labels,
        sortOrder: keys[index]!,
        ...audit,
      }),
    );
  }, LOCAL_EDIT);
  return copyId;
};

// 別の端末で同時に作ると、同じ名前が残ることがある。どちらも使えるので、そのまま表示する。
const parseLabel = (doc: Y.Doc, body: LabelInput, labelId?: string) => {
  const input = parseInput(CreateLabelBody, body);
  const name = input.name.trim();
  if (name === "") throw invalid("/name", "ラベル名を入力してください");
  for (const [id, label] of editableItems(doc, "labels")) {
    if (id !== labelId && label.get("name") === name) {
      throw invalid("/name", "同じ名前のラベルがあります");
    }
  }
  return { name, color: input.color };
};

export const createLabel = (doc: Y.Doc, editor: Editor, body: LabelInput) => {
  requirePermission(editor, "edit");
  const input = parseLabel(doc, body);
  const id = uuidv7();
  const now = nowIso();
  doc.transact(
    () => insertItem(doc, "labels", id, { ...input, createdAt: now, updatedAt: now }),
    LOCAL_EDIT,
  );
  return id;
};

export const updateLabel = (doc: Y.Doc, editor: Editor, labelId: string, body: LabelInput) => {
  requirePermission(editor, "edit");
  requireItem(doc, "labels", labelId);
  const input = parseLabel(doc, body, labelId);
  doc.transact(() => writeChanges(doc, "labels", labelId, input), LOCAL_EDIT);
};

/** タスクに残る参照は、読み取りのときに除く。 */
export const deleteLabel = (doc: Y.Doc, editor: Editor, labelId: string) => {
  requirePermission(editor, "edit");
  requireItem(doc, "labels", labelId);
  doc.transact(() => editableItems(doc, "labels").delete(labelId), LOCAL_EDIT);
};

/** 担当者への通知の元になる出来事。自分の操作は残さない。 */
export const recordEvent = (
  doc: Y.Doc,
  editor: Editor,
  event: Pick<Stored<"events">, "type" | "taskId"> & { recipientId: string | null },
) => {
  const { type, taskId, recipientId } = event;
  if (recipientId === null || recipientId === editor.userId) return;
  recordItems(doc, "events").set(uuidv7(), {
    type,
    taskId,
    recipientId,
    actorId: editor.userId,
    createdAt: nowIso(),
  });
};

export const createComment = (doc: Y.Doc, editor: Editor, taskId: string, input: CommentCreate) => {
  requirePermission(editor, "edit");
  const task = requireItem(doc, "tasks", taskId);
  const body = parseInput(CreateCommentBody, input).body.trim();
  if (body === "") throw invalid("/body", "メモを入力してください");
  const id = uuidv7();
  doc.transact(() => {
    recordItems(doc, "comments").set(id, {
      taskId,
      authorId: editor.userId,
      body,
      createdAt: nowIso(),
    });
    recordEvent(doc, editor, { type: "task_commented", taskId, recipientId: task.assigneeId });
  }, LOCAL_EDIT);
  return id;
};

/** 消せるのは投稿者だけ。 */
export const deleteComment = (doc: Y.Doc, editor: Editor, commentId: string) => {
  requirePermission(editor, "edit");
  if (requireItem(doc, "comments", commentId).authorId !== editor.userId) {
    throw new DocumentEditError("forbidden", "他の人のメモは削除できません");
  }
  doc.transact(() => recordItems(doc, "comments").delete(commentId), LOCAL_EDIT);
};
