import type {
  Comment,
  Label,
  NotificationType,
  Project,
  Roadmap,
  Task,
} from "@roadmapper/api-contract/models";
import { createCommentBodyBodyMax } from "@roadmapper/api-contract/zod/comments/comments.zod";
import {
  createLabelBodyColorRegExp,
  createLabelBodyNameMax,
} from "@roadmapper/api-contract/zod/labels/labels.zod";
import { createProjectBodyNameMax } from "@roadmapper/api-contract/zod/projects/projects.zod";
import {
  createRoadmapBodyDescriptionMax,
  createRoadmapBodyNameMax,
} from "@roadmapper/api-contract/zod/roadmaps/roadmaps.zod";
import {
  createTaskBodyDescriptionMax,
  createTaskBodyTitleMax,
} from "@roadmapper/api-contract/zod/tasks/tasks.zod";
import { Data } from "effect";
import * as Y from "yjs";
import { z } from "zod";
import { nowIso, uuidv7 } from "../ids";
import { TASK_PRIORITIES, TASK_STATUSES } from "../task";

// ワークスペースの内容を持つYjsの文書。
//
//   meta      形式の版、文書の種類、対象のID
//   projects / roadmaps / labels / tasks
//             IDをキーにしたY.Map。項目は属性ごとに持ち、別の属性への同時の変更を両方残す。
//   comments / events
//             IDをキーにした値。作った後は変えず、消すだけ。

/** 読み書きできる形式の版。互換性のない変更をしたら上げる。 */
export const DOCUMENT_FORMAT = 1;

export type DocumentKind = "workspace" | "personal";

/** 文書を読めない。保存もしてはならない。 */
export class DocumentUnreadableError extends Data.TaggedError("DocumentUnreadableError")<{
  /**
   * broken=壊れている、newer=新しいアプリが作った、mismatch=別の対象の文書、
   * incomplete=手元の文書に、前提となる変更がまだ届いていない（揃えば読み書きできる）
   */
  readonly reason: "broken" | "newer" | "mismatch" | "incomplete";
  readonly cause?: unknown;
}> {}

const id = z.uuid();
const timestamp = z.iso.datetime();
const date = z.iso.date().nullable();
const audit = { createdAt: timestamp, updatedAt: timestamp };

const projectSchema = z.object({
  name: z.string().min(1).max(createProjectBodyNameMax),
  archivedAt: timestamp.nullable(),
  ...audit,
});
const roadmapSchema = z.object({
  projectId: id,
  name: z.string().min(1).max(createRoadmapBodyNameMax),
  description: z.string().max(createRoadmapBodyDescriptionMax).nullable(),
  startDate: date,
  dueDate: date,
  archivedAt: timestamp.nullable(),
  createdBy: id,
  ...audit,
});
const labelSchema = z.object({
  name: z.string().min(1).max(createLabelBodyNameMax),
  color: z.string().regex(createLabelBodyColorRegExp),
  ...audit,
});
const taskSchema = z.object({
  roadmapId: id,
  title: z.string().min(1).max(createTaskBodyTitleMax),
  description: z.string().max(createTaskBodyDescriptionMax).nullable(),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  assigneeId: id.nullable(),
  startDate: date,
  dueDate: date,
  // ラベルごとに持ち、別々のラベルを同時に付けても両方残す。
  labels: z.record(id, z.literal(true)),
  sortOrder: z.string().min(1),
  createdBy: id,
  ...audit,
});
const commentSchema = z.object({
  taskId: id,
  authorId: id,
  body: z.string().min(1).max(createCommentBodyBodyMax),
  createdAt: timestamp,
});
const eventSchema = z.object({
  type: z.enum(["task_assigned", "task_commented"] satisfies NotificationType[]),
  taskId: id,
  actorId: id,
  recipientId: id,
  createdAt: timestamp,
});

const schemas = {
  projects: projectSchema,
  roadmaps: roadmapSchema,
  labels: labelSchema,
  tasks: taskSchema,
  comments: commentSchema,
  events: eventSchema,
};

export type Collection = keyof typeof schemas;
export type Stored<C extends Collection> = z.output<(typeof schemas)[C]>;
/** 属性ごとに持つ種類。 */
export type EditableCollection = "projects" | "roadmaps" | "labels" | "tasks";
type RecordCollection = Exclude<Collection, EditableCollection>;

export const editableItems = (doc: Y.Doc, collection: EditableCollection) =>
  doc.getMap<Y.Map<unknown>>(collection);

export const recordItems = <C extends RecordCollection>(doc: Y.Doc, collection: C) =>
  doc.getMap<Stored<C>>(collection);

export const insertItem = <C extends EditableCollection>(
  doc: Y.Doc,
  collection: C,
  itemId: string,
  values: Stored<C>,
) => {
  const item = new Y.Map<unknown>();
  for (const [key, value] of Object.entries(values)) {
    item.set(key, key === "labels" ? new Y.Map(Object.entries(value as object)) : value);
  }
  editableItems(doc, collection).set(itemId, item);
};

const parseStored = <C extends Collection>(collection: C, value: unknown) => {
  const raw: unknown = value instanceof Y.Map ? value.toJSON() : value;
  return schemas[collection].safeParse(raw).data as Stored<C> | undefined;
};

/** 1件を読む。ないか、形式に合わなければundefined。 */
export const readItem = <C extends Collection>(doc: Y.Doc, collection: C, itemId: string) =>
  parseStored(collection, doc.getMap(collection).get(itemId));

const initialize = (doc: Y.Doc, kind: DocumentKind, targetId: string) => {
  const meta = doc.getMap("meta");
  meta.set("format", DOCUMENT_FORMAT);
  meta.set("kind", kind);
  meta.set("id", targetId);
};

/** 作成者だけが呼ぶ。ほかの人は、空の文書に作成者の内容が届くのを待つ。 */
export const createWorkspaceDocument = (workspaceId: string, now = nowIso()) => {
  const doc = new Y.Doc();
  doc.transact(() => {
    initialize(doc, "workspace", workspaceId);
    insertItem(doc, "projects", uuidv7(), {
      name: "マイプロジェクト",
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  });
  return doc;
};

export const createPersonalDocument = (userId: string) => {
  const doc = new Y.Doc();
  doc.transact(() => initialize(doc, "personal", userId));
  return doc;
};

/**
 * 前提となる変更を待っているか。変更が前後して届くと、Yjsは削除だけを先に適用して残りを保留する。
 * その間は項目が一時的に欠けて見え、保存すると他の端末が読めないファイルになる。
 */
export const isIncomplete = (doc: Y.Doc) =>
  doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/** まだ何も届いていない文書か。内容が空のワークスペースとは区別する。 */
export const isUninitialized = (doc: Y.Doc) => doc.getMap("meta").size === 0;

/** 読めない文書ならDocumentUnreadableErrorを投げる。読み取りと保存の前に呼ぶ。 */
export const assertReadable = (doc: Y.Doc, kind: DocumentKind, targetId: string) => {
  const meta = doc.getMap("meta");
  const format = meta.get("format");
  if (typeof format !== "number" || !Number.isInteger(format) || format < 1) {
    throw new DocumentUnreadableError({ reason: "broken" });
  }
  if (format > DOCUMENT_FORMAT) throw new DocumentUnreadableError({ reason: "newer" });
  if (meta.get("kind") !== kind || meta.get("id") !== targetId) {
    throw new DocumentUnreadableError({ reason: "mismatch" });
  }
};

export type TaskEvent = Stored<"events"> & { id: string };

export type WorkspaceContent = {
  projects: Project[];
  roadmaps: Roadmap[];
  labels: Label[];
  tasks: Task[];
  comments: Comment[];
  events: TaskEvent[];
  /** 形式に合わず、表示できなかった項目。文書からは消さない。 */
  unreadable: { collection: Collection; id: string }[];
};

// 統合で決まるため、画面に版は要らない。APIの型に合わせるための値。
const version = 1;

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const byCreatedAt = (
  a: { createdAt: string; id: string },
  b: { createdAt: string; id: string },
) => compareText(a.createdAt, b.createdAt) || compareText(a.id, b.id);

export const bySortOrder = (
  a: { sortOrder: string; id: string },
  b: { sortOrder: string; id: string },
) => compareText(a.sortOrder, b.sortOrder) || compareText(a.id, b.id);

/**
 * 文書を画面で使う形にする。
 * 同時の変更を統合すると、消えた親やラベルを指す項目が残りうるため、ここで取り除く。
 * 担当者は、今のメンバーでなければ未担当にする。
 */
export const readWorkspace = (
  doc: Y.Doc,
  workspaceId: string,
  memberIds: ReadonlySet<string>,
): WorkspaceContent => {
  assertReadable(doc, "workspace", workspaceId);
  const unreadable: WorkspaceContent["unreadable"] = [];
  const read = <C extends Collection>(collection: C) => {
    const items: (Stored<C> & { id: string })[] = [];
    for (const [itemId, value] of doc.getMap(collection)) {
      const item = z.uuid().safeParse(itemId).success ? parseStored(collection, value) : undefined;
      if (item) items.push({ ...item, id: itemId });
      else unreadable.push({ collection, id: itemId });
    }
    return items;
  };
  const idsOf = (items: { id: string }[]) => new Set(items.map((item) => item.id));

  const projects = read("projects").sort(byCreatedAt);
  const projectIds = idsOf(projects);
  const roadmaps = read("roadmaps")
    .filter((roadmap) => projectIds.has(roadmap.projectId))
    .sort(byCreatedAt);
  const roadmapIds = idsOf(roadmaps);
  const labels = read("labels").sort(
    (a, b) => compareText(a.name, b.name) || compareText(a.id, b.id),
  );
  const labelIds = idsOf(labels);
  const storedTasks = read("tasks").filter((task) => roadmapIds.has(task.roadmapId));
  const taskIds = idsOf(storedTasks);
  const comments = read("comments")
    .filter((comment) => taskIds.has(comment.taskId))
    .sort(byCreatedAt);
  const commentCounts = new Map<string, number>();
  for (const { taskId } of comments) {
    commentCounts.set(taskId, (commentCounts.get(taskId) ?? 0) + 1);
  }

  return {
    projects: projects.map((project) => ({ ...project, workspaceId, version })),
    roadmaps: roadmaps.map((roadmap) => ({ ...roadmap, workspaceId, version })),
    labels: labels.map((label) => ({ ...label, workspaceId })),
    tasks: storedTasks.sort(bySortOrder).map(({ labels: taskLabels, ...task }) => ({
      ...task,
      workspaceId,
      assigneeId:
        task.assigneeId !== null && memberIds.has(task.assigneeId) ? task.assigneeId : null,
      labelIds: Object.keys(taskLabels)
        .filter((labelId) => labelIds.has(labelId))
        .sort(),
      commentCount: commentCounts.get(task.id) ?? 0,
      version,
    })),
    comments: comments.map((comment) => ({ ...comment, updatedAt: comment.createdAt })),
    events: read("events")
      .filter((event) => taskIds.has(event.taskId))
      .sort(byCreatedAt),
    unreadable,
  };
};
