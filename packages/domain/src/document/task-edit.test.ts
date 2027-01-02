import type { TaskCreate, TaskUpdate } from "@roadmapper/api-contract/models";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import type * as Y from "yjs";
import { createComment, createLabel, createRoadmap } from "./edit";
import { editableItems } from "./format";
import { createTask, deleteTask, updateTask } from "./task-edit";
import {
  createDocument,
  exchange,
  member,
  memberId,
  missingId,
  owner,
  ownerId,
  read,
  rejection,
  replicaOf,
  viewer,
} from "./testing";

let doc: Y.Doc;
let roadmapId: string;

beforeEach(() => {
  const created = createDocument();
  doc = created.doc;
  roadmapId = createRoadmap(doc, member, created.projectId, { name: "基礎" });
});

const add = (title: string, body: Partial<TaskCreate> = {}, target = doc) =>
  createTask(target, member, roadmapId, { title, ...body });
const move = (id: string, body: Omit<TaskUpdate, "version">, target = doc) =>
  updateTask(target, member, id, body);
const task = (id: string) => read(doc).tasks.find((item) => item.id === id);
const titles = (status = "todo", target = doc) =>
  read(target)
    .tasks.filter((item) => item.status === status)
    .map(({ title }) => title);
const keys = (status = "todo") =>
  read(doc)
    .tasks.filter((item) => item.status === status)
    .map(({ sortOrder }) => sortOrder);

describe("タスク", () => {
  test("既定値で列の末尾に作る", () => {
    add("a");
    const id = add("b", { description: "本", assigneeId: ownerId, dueDate: "2026-01-02" });
    expect(titles()).toEqual(["a", "b"]);
    expect(task(id)).toMatchObject({
      status: "todo",
      priority: "medium",
      description: "本",
      assigneeId: ownerId,
      startDate: null,
      dueDate: "2026-01-02",
      labelIds: [],
      commentCount: 0,
      createdBy: memberId,
    });
  });

  test("渡した項目だけを変え、ラベルを付け替える", () => {
    const [a, b] = ["数学", "英語"].map((name) =>
      createLabel(doc, member, { name, color: "#aabbcc" }),
    );
    const id = add("a", { labelIds: [a!, a!], startDate: "2026-01-01" });
    updateTask(doc, member, id, {
      title: "x",
      labelIds: [b!],
      startDate: null,
      priority: "urgent",
    });
    expect(task(id)).toMatchObject({
      title: "x",
      labelIds: [b],
      startDate: null,
      priority: "urgent",
      status: "todo",
    });
  });

  test("不正な入力、別の所属、閲覧者を拒否する", () => {
    const id = add("a", { startDate: "2026-02-01" });
    const update = (body: object) => rejection(doc, () => updateTask(doc, member, id, body));
    expect(rejection(doc, () => add(" "))).toEqual(["/title"]);
    expect(
      rejection(doc, () => add("x", { assigneeId: missingId, labelIds: [missingId] })),
    ).toEqual(["/assigneeId", "/labelIds/0"]);
    expect(update({ title: " " })).toEqual(["/title"]);
    expect(update({ dueDate: "2026-01-01" })).toEqual(["/dueDate"]);
    expect(update({ assigneeId: missingId })).toEqual(["/assigneeId"]);
    expect(rejection(doc, () => createTask(doc, viewer, roadmapId, { title: "x" }))).toBe(
      "forbidden",
    );
    expect(rejection(doc, () => updateTask(doc, viewer, id, { title: "x" }))).toBe("forbidden");
    expect(rejection(doc, () => deleteTask(doc, viewer, id))).toBe("forbidden");
    expect(rejection(doc, () => createTask(doc, member, missingId, { title: "x" }))).toBe(
      "not_found",
    );
    expect(rejection(doc, () => deleteTask(doc, member, missingId))).toBe("not_found");
  });

  test("統合で日付が逆転していても、状態は変えられる", () => {
    const id = add("a");
    const item = editableItems(doc, "tasks").get(id)!;
    item.set("startDate", "2026-02-01");
    item.set("dueDate", "2026-01-01");
    updateTask(doc, member, id, { status: "done" });
    expect(task(id)?.status).toBe("done");
  });

  test("削除すると、メモと出来事も消える", () => {
    const id = add("a", { assigneeId: ownerId });
    const other = add("b", { assigneeId: ownerId });
    createComment(doc, member, id, { body: "メモ" });
    createComment(doc, member, other, { body: "残す" });
    deleteTask(doc, member, id);
    const content = read(doc);
    expect(content.tasks.map(({ title }) => title)).toEqual(["b"]);
    expect(content.comments.map(({ body }) => body)).toEqual(["残す"]);
    expect(doc.getMap("comments").size).toBe(1);
    expect(doc.getMap("events").size).toBe(2);
  });
});

describe("並べ替えと列間移動", () => {
  test("列内で直前・直後のタスクの間に入る", () => {
    const [a, b, c] = ["a", "b", "c"].map((title) => add(title));
    move(c!, { beforeTaskId: a, afterTaskId: b });
    expect(titles()).toEqual(["a", "c", "b"]);
    move(c!, { beforeTaskId: null, afterTaskId: a });
    expect(titles()).toEqual(["c", "a", "b"]);
    move(c!, { beforeTaskId: b, afterTaskId: null });
    expect(titles()).toEqual(["a", "b", "c"]);
    move(c!, { beforeTaskId: a });
    expect(titles()).toEqual(["a", "c", "b"]);
    move(c!, { afterTaskId: a });
    expect(titles()).toEqual(["c", "a", "b"]);
  });

  test("状態だけを変えると移動先の末尾に、位置も渡すとその場所に入る", () => {
    const a = add("a", { status: "review" });
    const [b, c] = ["b", "c"].map((title) => add(title));
    move(b!, { status: "review" });
    expect(titles("review")).toEqual(["a", "b"]);
    move(c!, { status: "review", beforeTaskId: null, afterTaskId: a });
    expect(titles("review")).toEqual(["c", "a", "b"]);
    expect(titles()).toEqual([]);
  });

  test("多数回の挿入でも順序が保たれる", () => {
    const a = add("a");
    let after = add("z");
    const inserted: string[] = [];
    for (let i = 0; i < 50; i++) {
      const id = add(`n${i}`, { status: "review" });
      move(id, { status: "todo", beforeTaskId: a, afterTaskId: after });
      after = id;
      inserted.unshift(`n${i}`);
    }
    expect(titles()).toEqual(["a", ...inserted, "z"]);
  });

  test("移動先の列にない、自分自身、隣り合わない、逆転した指定を拒否する", () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((title) => add(title));
    const other = add("x", { status: "done" });
    const reject = (body: Omit<TaskUpdate, "version">) => rejection(doc, () => move(d!, body));
    expect(reject({ beforeTaskId: other, afterTaskId: null })).toEqual(["/beforeTaskId"]);
    expect(reject({ beforeTaskId: null, afterTaskId: d })).toEqual(["/afterTaskId"]);
    expect(reject({ beforeTaskId: missingId })).toEqual(["/beforeTaskId"]);
    expect(reject({ beforeTaskId: a, afterTaskId: c })).toEqual(["/beforeTaskId"]);
    expect(reject({ beforeTaskId: null, afterTaskId: c })).toEqual(["/beforeTaskId"]);
    expect(reject({ beforeTaskId: b, afterTaskId: a })).toEqual(["/beforeTaskId"]);
    expect(reject({ beforeTaskId: null, afterTaskId: null })).toEqual(["/beforeTaskId"]);
    expect(titles()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("並び順のキーの重なり", () => {
  // 別の端末で同時に末尾へ作ると、同じキーになる。
  const withSameKeys = () => {
    add("first");
    const replicas = [replicaOf(doc), replicaOf(doc)];
    add("p");
    replicas.forEach((replica, index) => add(`q${index}`, {}, replica));
    for (const replica of replicas) exchange(doc, replica);
    add("last");
    expect(new Set(keys()).size).toBe(keys().length - 2);
    return read(doc).tasks.map(({ id, title }) => ({ id, title }));
  };

  test("重なっていても、どの端末でも同じ順に並ぶ", () => {
    withSameKeys();
    expect(titles()).toEqual(titles("todo", replicaOf(doc)));
  });

  test.each([1, 2, 3, 4])("重なった列の%i番目に入れられ、ほかの順は変わらない", (position) => {
    const column = withSameKeys();
    const moved = add("moved", { status: "review" });
    move(moved, {
      status: "todo",
      beforeTaskId: column[position - 1]!.id,
      afterTaskId: column[position]!.id,
    });
    expect(titles()).toEqual(column.map(({ title }) => title).toSpliced(position, 0, "moved"));
  });

  test("採番できないキーがあれば、列を振り直して入れる", () => {
    const [a, b] = ["a", "b"].map((title) => add(title));
    editableItems(doc, "tasks").get(a!)!.set("sortOrder", "!");
    const c = add("c", { status: "done" });
    move(c, { status: "todo", beforeTaskId: a, afterTaskId: b });
    expect(titles()).toEqual(["a", "c", "b"]);
    expect(new Set(keys()).size).toBe(3);
  });
});

describe("担当者", () => {
  test("担当者が替わったときだけ、本人以外へ出来事を残す", () => {
    const recipients = () => read(doc).events.map(({ recipientId }) => recipientId);
    const id = add("a", { assigneeId: memberId });
    expect(recipients()).toEqual([]);
    updateTask(doc, member, id, { assigneeId: ownerId });
    updateTask(doc, member, id, { assigneeId: ownerId, title: "b" });
    expect(recipients()).toEqual([ownerId]);
    updateTask(doc, owner, id, { assigneeId: null });
    expect(recipients()).toEqual([ownerId]);
  });
});
