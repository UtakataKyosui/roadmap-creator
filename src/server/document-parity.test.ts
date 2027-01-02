import type { ListMyTasksParams } from "@roadmapper/api-contract/models";
import {
  createWorkspaceDocument,
  insertItem,
  readWorkspace,
} from "@roadmapper/domain/document/format";
import { listMyTasks as listFromDocument } from "@roadmapper/domain/document/my-tasks";
import { TASK_PRIORITIES, TASK_STATUSES } from "@roadmapper/domain/task";
import { beforeAll, expect, test } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { labels, projects, roadmaps, tasks } from "../../db/schema";
import { createLabel } from "./labels";
import { listMyTasks as listFromDatabase } from "./my-tasks";
import { createRoadmap, updateRoadmap } from "./roadmaps";
import { createTask, taskColumns } from "./tasks";
import { createTestDb, otherUserId, seedTestDb } from "./testing/test-db";

// 文書から求めるマイタスクが、D1のSQLと同じ結果になることを確かめる。

const { userId, workspaceId, projectId } = devFixtures;
const today = "2026-06-10";
const titles = [
  "Design review",
  "design",
  "設計レビュー",
  "100%達成",
  "1000達成",
  "ÄPFEL",
  "äpfel",
];
const dueDates = [null, "2026-06-01", "2026-06-09", today, "2026-06-16", "2026-06-17"];

let db: ReturnType<typeof createTestDb>["db"];
let workspaces: Parameters<typeof listFromDocument>[0];
let user: Parameters<typeof listFromDocument>[1];

beforeAll(async () => {
  const created = createTestDb();
  db = created.db;
  seedTestDb(created.sqlite);
  created.sqlite.prepare("DELETE FROM tasks").run();
  const roadmapIds: string[] = [];
  for (const name of ["基礎", "応用", "保管"]) {
    roadmapIds.push((await createRoadmap(db, userId, workspaceId, projectId, { name }))!.id);
  }
  await updateRoadmap(db, userId, workspaceId, roadmapIds[2]!, { version: 1, archived: true });
  const label = await createLabel(db, userId, workspaceId, { name: "比較", color: "#aabbcc" });
  for (let i = 0; i < 84; i++) {
    await createTask(db, userId, workspaceId, roadmapIds[i % 10 === 9 ? 2 : i % 2]!, {
      title: titles[i % titles.length],
      description: i % 5 === 0 ? "Design NOTE" : null,
      status: TASK_STATUSES[i % TASK_STATUSES.length],
      priority: TASK_PRIORITIES[(i * 7) % TASK_PRIORITIES.length],
      dueDate: dueDates[(i * 5) % 11] ?? null,
      assigneeId: i % 9 === 8 ? null : userId,
      labelIds: i % 3 === 0 ? [label!.id] : [],
    });
  }
  // 同じ日時が並ぶときの順も比べる。
  created.sqlite.exec(
    "UPDATE tasks SET created_at = '2026-01-0' || (1 + rowid % 5) || 'T00:00:00.000Z', updated_at = '2026-02-0' || (1 + rowid % 3) || 'T00:00:00.000Z'",
  );

  const doc = createWorkspaceDocument(workspaceId);
  doc.getMap("projects").clear();
  for (const { id, ...project } of await db.select().from(projects)) {
    if (project.workspaceId === workspaceId) insertItem(doc, "projects", id, project);
  }
  for (const { id, ...roadmap } of await db.select().from(roadmaps)) {
    if (roadmap.workspaceId === workspaceId) insertItem(doc, "roadmaps", id, roadmap);
  }
  for (const { id, ...item } of await db.select().from(labels)) {
    if (item.workspaceId === workspaceId) insertItem(doc, "labels", id, item);
  }
  for (const { id, labelIds, ...task } of await db.select(taskColumns).from(tasks)) {
    insertItem(doc, "tasks", id, {
      ...task,
      labels: Object.fromEntries(labelIds.map((labelId) => [labelId, true as const])),
    });
  }
  const content = readWorkspace(doc, workspaceId, new Set([userId, otherUserId]));
  expect(content.unreadable).toEqual([]);
  workspaces = [{ id: workspaceId, name: "開発用", content }];
  const page = await listFromDatabase(db, userId, new URLSearchParams({ today }));
  user = page.items[0]!.assignee;
});

const compare = async (params: Omit<ListMyTasksParams, "today">) => {
  const search = new URLSearchParams({ today });
  for (const [key, value] of Object.entries(params)) {
    for (const item of [value].flat()) search.append(key, String(item));
  }
  const expected = await listFromDatabase(db, userId, search);
  const actual = listFromDocument(workspaces, user, { today, ...params });
  // versionとコメントは、この文書に写していない。
  const comparable = (page: typeof actual) => ({
    ...page,
    items: page.items.map(({ task: { version: _v, commentCount: _c, ...task }, ...item }) => ({
      ...item,
      task,
    })),
  });
  expect(comparable(actual)).toEqual(comparable(expected));
  return actual.totalCount;
};

test.each(["dueDate", "priority", "createdAt", "updatedAt"] as const)(
  "%sの昇順・降順と、ページの切り替えが一致する",
  async (sort) => {
    for (const direction of ["asc", "desc"] as const) {
      expect(await compare({ sort, direction, pageSize: 100 })).toBeGreaterThan(50);
      for (const page of [1, 2, 9]) await compare({ sort, direction, page, pageSize: 20 });
    }
  },
);

test("絞り込みとその組み合わせが一致する", async () => {
  const dues = ["overdue", "today", "thisWeek", "noDueDate"] as const;
  for (const due of dues) expect(await compare({ due: [due] })).toBeGreaterThan(0);
  for (const status of TASK_STATUSES)
    expect(await compare({ status: [status] })).toBeGreaterThan(0);
  for (const q of ["design", "DESIGN", "設計", "100%", "note", "Ä", "ä"]) {
    expect(await compare({ q })).toBeGreaterThan(0);
  }
  expect(await compare({ q: "存在しない" })).toBe(0);
  await compare({ due: ["overdue", "noDueDate"], status: ["todo", "review"], q: "design" });
});
