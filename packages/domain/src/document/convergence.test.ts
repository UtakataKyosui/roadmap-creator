import { describe, expect, test } from "vite-plus/test";
import * as Y from "yjs";
import { TASK_STATUSES } from "../task";
import { createComment, createLabel, createRoadmap, deleteLabel, updateRoadmap } from "./edit";
import { createTask, deleteTask, updateTask } from "./task-edit";
import { createDocument, exchange, member, owner, ownerId, read, replicaOf } from "./testing";

// 失敗を再現できるよう、種を決めた乱数を使う（mulberry32）。
const randomFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
  return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
};

const setup = () => {
  const { doc, projectId } = createDocument();
  const roadmapId = createRoadmap(doc, owner, projectId, { name: "基礎" });
  const labelId = createLabel(doc, owner, { name: "数学", color: "#aabbcc" });
  const taskId = createTask(doc, owner, roadmapId, { title: "a" });
  return { doc, roadmapId, labelId, taskId };
};

describe("同時の変更", () => {
  test("別の属性の変更は、両方残る", () => {
    const { doc, taskId, roadmapId, labelId } = setup();
    const other = replicaOf(doc);
    updateTask(doc, owner, taskId, { title: "改題" });
    updateRoadmap(doc, owner, roadmapId, { name: "応用" });
    updateTask(other, member, taskId, { status: "done", labelIds: [labelId] });
    updateRoadmap(other, member, roadmapId, { description: "説明" });
    exchange(doc, other);
    expect(read(doc)).toEqual(read(other));
    expect(read(doc)).toMatchObject({
      roadmaps: [{ name: "応用", description: "説明" }],
      tasks: [{ title: "改題", status: "done", labelIds: [labelId] }],
    });
  });

  test("同じ属性の変更は、どちらか1つに揃う", () => {
    const { doc, taskId } = setup();
    const other = replicaOf(doc);
    updateTask(doc, owner, taskId, { title: "x" });
    updateTask(other, member, taskId, { title: "y" });
    exchange(doc, other);
    expect(read(doc)).toEqual(read(other));
    expect(["x", "y"]).toContain(read(doc).tasks[0]?.title);
  });

  test("別々のラベルを付けると、両方残る", () => {
    const { doc, taskId, labelId } = setup();
    const second = createLabel(doc, owner, { name: "英語", color: "#aabbcc" });
    const other = replicaOf(doc);
    updateTask(doc, owner, taskId, { labelIds: [labelId] });
    updateTask(other, member, taskId, { labelIds: [second] });
    exchange(doc, other);
    expect(read(doc).tasks[0]?.labelIds).toEqual([labelId, second].sort());
  });

  test("削除と変更が重なったら、削除が勝つ", () => {
    const { doc, taskId } = setup();
    const other = replicaOf(doc);
    deleteTask(doc, owner, taskId);
    updateTask(other, member, taskId, { title: "x" });
    createComment(other, member, taskId, { body: "メモ" });
    exchange(doc, other);
    expect(read(doc)).toEqual(read(other));
    expect(read(doc)).toMatchObject({ tasks: [], comments: [], events: [] });
  });

  test("消したラベルを同時に付けても、タスクに残らない", () => {
    const { doc, taskId, labelId } = setup();
    const other = replicaOf(doc);
    deleteLabel(doc, owner, labelId);
    updateTask(other, member, taskId, { labelIds: [labelId] });
    exchange(doc, other);
    expect(read(other)).toMatchObject({ labels: [], tasks: [{ labelIds: [] }] });
  });
});

const editAtRandom = (doc: Y.Doc, roadmapId: string, random: () => number, step: string) => {
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
  const { tasks, labels } = read(doc);
  const task = pick(tasks);
  const action = Math.floor(random() * 8);
  if (!task || action === 0) {
    createTask(doc, member, roadmapId, { title: step, status: pick(TASK_STATUSES) });
  } else if (action === 1) {
    deleteTask(doc, member, task.id);
  } else if (action === 2) {
    updateTask(doc, member, task.id, { title: step });
  } else if (action === 3) {
    updateTask(doc, member, task.id, { assigneeId: random() < 0.5 ? ownerId : null });
  } else if (action === 4) {
    createComment(doc, member, task.id, { body: step });
  } else if (action === 5) {
    const label = pick(labels);
    if (label && random() < 0.3) deleteLabel(doc, member, label.id);
    else createLabel(doc, member, { name: step, color: "#aabbcc" });
    const next = pick(read(doc).labels);
    updateTask(doc, member, task.id, { labelIds: next ? [next.id] : [] });
  } else {
    const status = pick(TASK_STATUSES)!;
    const column = tasks.filter((item) => item.status === status && item.id !== task.id);
    const position = Math.floor(random() * (column.length + 1));
    updateTask(doc, member, task.id, {
      status,
      beforeTaskId: column[position - 1]?.id ?? null,
      afterTaskId: column[position]?.id ?? null,
    });
    // 動かした人の画面では、選んだ場所に入る。
    const moved = read(doc).tasks.filter((item) => item.status === status);
    expect(moved.map(({ id }) => id)).toEqual(
      column.map(({ id }) => id).toSpliced(position, 0, task.id),
    );
  }
};

test.each(Array.from({ length: 20 }, (_, seed) => seed))(
  "3台の変更が、順番の入れ替えや重複があっても同じ内容に揃う（種%i）",
  (seed) => {
    const random = randomFrom(seed);
    const { doc, roadmapId } = setup();
    const replicas = [doc, replicaOf(doc), replicaOf(doc)];
    const inboxes = replicas.map((): Uint8Array[] => []);
    replicas.forEach((replica, from) =>
      replica.on("update", (update, _origin, _doc, transaction) => {
        if (!transaction.local) return;
        inboxes.forEach((inbox, to) => {
          if (to === from) return;
          inbox.push(update);
          if (random() < 0.1) inbox.push(update);
        });
      }),
    );
    const receive = (index: number) => {
      const inbox = inboxes[index]!;
      const [update] = inbox.splice(Math.floor(random() * inbox.length), 1);
      if (update) Y.applyUpdate(replicas[index]!, update);
    };

    for (let step = 0; step < 60; step++) {
      const index = Math.floor(random() * replicas.length);
      editAtRandom(replicas[index]!, roadmapId, random, `${seed}-${step}`);
      if (random() < 0.5) receive(Math.floor(random() * replicas.length));
    }
    replicas.forEach((_, index) => {
      while (inboxes[index]!.length > 0) receive(index);
    });

    const [first, ...others] = replicas.map(read);
    expect(first!.unreadable).toEqual([]);
    for (const content of others) expect(content).toEqual(first);
  },
);
