import { beforeEach, describe, expect, test } from "vite-plus/test";
import type * as Y from "yjs";
import {
  createComment,
  createLabel,
  createProject,
  createRoadmap,
  deleteComment,
  deleteLabel,
  deleteProject,
  deleteRoadmap,
  duplicateRoadmap,
  updateLabel,
  updateProject,
  updateRoadmap,
} from "./edit";
import { editableItems, recordItems } from "./format";
import { createTask, deleteTask, updateTask } from "./task-edit";
import {
  createDocument,
  member,
  memberId,
  missingId,
  owner,
  ownerId,
  read,
  rejection,
  viewer,
} from "./testing";

let doc: Y.Doc;
let projectId: string;
let roadmapId: string;

beforeEach(() => {
  ({ doc, projectId } = createDocument());
  roadmapId = createRoadmap(doc, member, projectId, { name: "基礎" });
});

const project = (id = projectId) => read(doc).projects.find((item) => item.id === id);
const roadmap = (id = roadmapId) => read(doc).roadmaps.find((item) => item.id === id);
const tasksOf = (id: string) => read(doc).tasks.filter((task) => task.roadmapId === id);
const label = (name: string) => createLabel(doc, member, { name, color: "#aabbcc" });

describe("プロジェクト", () => {
  test("作成し、名前を変え、アーカイブして復元する", () => {
    const id = createProject(doc, owner, { name: " 新規 " });
    expect(project(id)).toMatchObject({ name: "新規", archivedAt: null });
    updateProject(doc, owner, id, { name: "改名", archived: true });
    const archivedAt = project(id)?.archivedAt;
    expect(archivedAt).toEqual(expect.any(String));
    updateProject(doc, owner, id, { archived: true });
    expect(project(id)).toMatchObject({ name: "改名", archivedAt });
    updateProject(doc, owner, id, { archived: false });
    expect(project(id)?.archivedAt).toBeNull();
  });

  test("管理者以外の操作と、不正な名前を拒否する", () => {
    expect(rejection(doc, () => createProject(doc, member, { name: "x" }))).toBe("forbidden");
    expect(rejection(doc, () => updateProject(doc, member, projectId, { name: "x" }))).toBe(
      "forbidden",
    );
    expect(rejection(doc, () => createProject(doc, owner, { name: " " }))).toEqual(["/name"]);
    expect(rejection(doc, () => createProject(doc, owner, { name: "x".repeat(101) }))).toEqual([
      "/name",
    ]);
    expect(rejection(doc, () => updateProject(doc, owner, missingId, {}))).toBe("not_found");
  });
});

describe("ロードマップ", () => {
  test("渡した項目だけを変える", () => {
    updateRoadmap(doc, member, roadmapId, { description: "説明", startDate: "2026-01-01" });
    updateRoadmap(doc, member, roadmapId, { name: " 応用 ", archived: true });
    expect(roadmap()).toMatchObject({
      name: "応用",
      description: "説明",
      startDate: "2026-01-01",
      archivedAt: expect.any(String),
      createdBy: memberId,
    });
    updateRoadmap(doc, member, roadmapId, { startDate: null, archived: false });
    expect(roadmap()).toMatchObject({ startDate: null, archivedAt: null });
  });

  test("値が変わらない更新は、何も書かない", () => {
    const before = roadmap();
    expect(rejection(doc, () => updateRoadmap(doc, member, roadmapId, { name: "基礎" }))).toBe(
      "accepted",
    );
    expect(roadmap()).toEqual(before);
  });

  test("閲覧者、逆転した期間、存在しない親を拒否する", () => {
    expect(rejection(doc, () => createRoadmap(doc, viewer, projectId, { name: "x" }))).toBe(
      "forbidden",
    );
    expect(rejection(doc, () => updateRoadmap(doc, viewer, roadmapId, { name: "x" }))).toBe(
      "forbidden",
    );
    expect(rejection(doc, () => createRoadmap(doc, member, missingId, { name: "x" }))).toBe(
      "not_found",
    );
    const reversed = { startDate: "2026-02-01", dueDate: "2026-01-01" };
    expect(
      rejection(doc, () => createRoadmap(doc, member, projectId, { name: "x", ...reversed })),
    ).toEqual(["/dueDate"]);
    updateRoadmap(doc, member, roadmapId, { startDate: "2026-02-01" });
    expect(
      rejection(doc, () => updateRoadmap(doc, member, roadmapId, { dueDate: "2026-01-01" })),
    ).toEqual(["/dueDate"]);
  });

  test("統合で期間が逆転していても、名前は変えられる", () => {
    const item = editableItems(doc, "roadmaps").get(roadmapId)!;
    item.set("startDate", "2026-02-01");
    item.set("dueDate", "2026-01-01");
    updateRoadmap(doc, member, roadmapId, { name: "応用" });
    expect(roadmap()).toMatchObject({
      name: "応用",
      startDate: "2026-02-01",
      dueDate: "2026-01-01",
    });
  });
});

describe("プロジェクトとロードマップの削除", () => {
  const COLLECTIONS = ["projects", "roadmaps", "labels", "tasks"] as const;
  // 読み取りで隠れるだけでなく、文書から消えたことを確かめる。
  const stored = () => ({
    ...Object.fromEntries(COLLECTIONS.map((key) => [key, [...editableItems(doc, key).keys()]])),
    comments: [...recordItems(doc, "comments").values()].map(({ body }) => body),
    events: [...recordItems(doc, "events").values()].map(({ taskId }) => taskId),
  });
  // 担当者へのメモなので、割り当てとメモの出来事が1件ずつ残る。
  const fill = (id: string, name: string) => {
    const taskId = createTask(doc, member, id, { title: name, assigneeId: ownerId });
    createComment(doc, member, taskId, { body: name });
    return taskId;
  };

  test("ロードマップは、中のタスク、メモ、出来事だけを一緒に消す", () => {
    const labelId = label("数学");
    const kept = createRoadmap(doc, member, projectId, { name: "応用" });
    fill(roadmapId, "消す");
    const keptTask = fill(kept, "残す");
    let updates = 0;
    doc.on("update", () => updates++);
    deleteRoadmap(doc, member, roadmapId);
    expect(stored()).toEqual({
      projects: [projectId],
      roadmaps: [kept],
      labels: [labelId],
      tasks: [keptTask],
      comments: ["残す"],
      events: [keptTask, keptTask],
    });
    // 途中だけが届いて、中身のない状態が見えないようにする。
    expect(updates).toBe(1);
  });

  test("プロジェクトは、アーカイブしたものも含めて中を消し、ほかのプロジェクトは残す", () => {
    const other = createProject(doc, owner, { name: "別" });
    const kept = createRoadmap(doc, member, other, { name: "応用" });
    const archived = createRoadmap(doc, member, projectId, { name: "過去" });
    fill(roadmapId, "消す1");
    fill(archived, "消す2");
    updateRoadmap(doc, member, archived, { archived: true });
    const keptTask = fill(kept, "残す");
    deleteProject(doc, owner, projectId);
    expect(stored()).toMatchObject({
      projects: [other],
      roadmaps: [kept],
      tasks: [keptTask],
      comments: ["残す"],
      events: [keptTask, keptTask],
    });
  });

  test("形式に合わず表示できない中の項目も消す", () => {
    const taskId = fill(roadmapId, "x");
    editableItems(doc, "tasks").get(taskId)!.set("status", "unknown");
    editableItems(doc, "roadmaps").get(roadmapId)!.set("name", "");
    deleteProject(doc, owner, projectId);
    expect(stored()).toMatchObject({ roadmaps: [], tasks: [], comments: [], events: [] });
  });

  test("最後の1件も消せる", () => {
    deleteProject(doc, owner, projectId);
    expect(read(doc)).toMatchObject({ projects: [], roadmaps: [], unreadable: [] });
  });

  test("権限のない人と、存在しない対象を拒否する", () => {
    expect(rejection(doc, () => deleteProject(doc, member, projectId))).toBe("forbidden");
    expect(rejection(doc, () => deleteRoadmap(doc, viewer, roadmapId))).toBe("forbidden");
    expect(rejection(doc, () => deleteProject(doc, owner, missingId))).toBe("not_found");
    expect(rejection(doc, () => deleteRoadmap(doc, member, missingId))).toBe("not_found");
  });
});

describe("ロードマップの複製", () => {
  test("全体の順を保って未着手で写し、担当者、日付、メモは写さない", () => {
    const labelId = label("数学");
    updateRoadmap(doc, member, roadmapId, { description: "説明", dueDate: "2026-02-01" });
    const first = createTask(doc, member, roadmapId, {
      title: "1",
      description: "本",
      priority: "high",
      labelIds: [labelId],
    });
    // 列ごとに採番するため、列をまたぐと同じキーが並ぶ。
    createTask(doc, member, roadmapId, {
      title: "2",
      status: "done",
      assigneeId: ownerId,
      dueDate: "2026-01-02",
    });
    createTask(doc, member, roadmapId, { title: "3", status: "review" });
    createComment(doc, member, first, { body: "メモ" });
    const source = tasksOf(roadmapId);

    const copyId = duplicateRoadmap(doc, owner, roadmapId, { name: " 写し " });
    expect(roadmap(copyId)).toMatchObject({
      projectId,
      name: "写し",
      description: "説明",
      dueDate: null,
      createdBy: ownerId,
    });
    const copied = tasksOf(copyId);
    const kept = (tasks: typeof source) =>
      tasks.map(({ title, description, priority, labelIds }) => ({
        title,
        description,
        priority,
        labelIds,
      }));
    expect(kept(copied)).toEqual(kept(source));
    for (const task of copied) {
      expect(task).toMatchObject({
        status: "todo",
        assigneeId: null,
        dueDate: null,
        commentCount: 0,
      });
    }
    expect(new Set(copied.map((task) => task.sortOrder)).size).toBe(3);

    updateTask(doc, member, copied[0]!.id, { title: "x", labelIds: [] });
    deleteTask(doc, member, copied[1]!.id);
    expect(tasksOf(roadmapId)).toEqual(source);
  });

  test("空のロードマップも写せ、不正な名前と閲覧者を拒否する", () => {
    expect(tasksOf(duplicateRoadmap(doc, member, roadmapId, { name: "x" }))).toEqual([]);
    expect(rejection(doc, () => duplicateRoadmap(doc, member, roadmapId, { name: " " }))).toEqual([
      "/name",
    ]);
    expect(rejection(doc, () => duplicateRoadmap(doc, viewer, roadmapId, { name: "x" }))).toBe(
      "forbidden",
    );
    expect(rejection(doc, () => duplicateRoadmap(doc, member, missingId, { name: "x" }))).toBe(
      "not_found",
    );
  });
});

describe("ラベル", () => {
  test("作成、変更、削除し、消したラベルはタスクから外れる", () => {
    const labelId = label(" 数学 ");
    createTask(doc, member, roadmapId, { title: "a", labelIds: [labelId] });
    updateLabel(doc, member, labelId, { name: "数学", color: "#000000" });
    expect(read(doc).labels).toMatchObject([{ name: "数学", color: "#000000" }]);
    deleteLabel(doc, member, labelId);
    expect(read(doc).labels).toEqual([]);
    expect(tasksOf(roadmapId)[0]?.labelIds).toEqual([]);
  });

  test("同じ名前、不正な色、閲覧者、存在しないラベルを拒否する", () => {
    label("数学");
    const other = label("英語");
    const color = "#aabbcc";
    expect(rejection(doc, () => label(" 数学"))).toEqual(["/name"]);
    expect(rejection(doc, () => updateLabel(doc, member, other, { name: "数学", color }))).toEqual([
      "/name",
    ]);
    expect(
      rejection(doc, () => updateLabel(doc, member, other, { name: "英語", color: "red" })),
    ).toEqual(["/color"]);
    expect(rejection(doc, () => createLabel(doc, viewer, { name: "x", color }))).toBe("forbidden");
    expect(rejection(doc, () => deleteLabel(doc, viewer, other))).toBe("forbidden");
    expect(rejection(doc, () => deleteLabel(doc, member, missingId))).toBe("not_found");
  });
});

describe("コメント", () => {
  test("投稿順に並び、投稿者だけが消せる", () => {
    const taskId = createTask(doc, member, roadmapId, { title: "a" });
    const first = createComment(doc, member, taskId, { body: " 1 " });
    createComment(doc, owner, taskId, { body: "2" });
    expect(read(doc).comments).toMatchObject([
      { body: "1", authorId: memberId, taskId },
      { body: "2", authorId: ownerId, taskId },
    ]);
    expect(tasksOf(roadmapId)[0]?.commentCount).toBe(2);
    expect(rejection(doc, () => deleteComment(doc, owner, first))).toBe("forbidden");
    deleteComment(doc, member, first);
    expect(read(doc).comments.map(({ body }) => body)).toEqual(["2"]);
  });

  test("空のメモ、閲覧者、存在しないタスクを拒否する", () => {
    const taskId = createTask(doc, member, roadmapId, { title: "a" });
    expect(rejection(doc, () => createComment(doc, member, taskId, { body: " " }))).toEqual([
      "/body",
    ]);
    expect(
      rejection(doc, () => createComment(doc, member, taskId, { body: "x".repeat(5001) })),
    ).toEqual(["/body"]);
    expect(rejection(doc, () => createComment(doc, viewer, taskId, { body: "x" }))).toBe(
      "forbidden",
    );
    expect(rejection(doc, () => createComment(doc, member, missingId, { body: "x" }))).toBe(
      "not_found",
    );
  });
});
