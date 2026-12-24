import { beforeEach, describe, expect, test } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { ListCommentsResponse } from "@roadmapper/api-contract/zod/comments/comments.zod";
import { createComment, deleteComment, listComments } from "./comments";
import { createRoadmap } from "./roadmaps";
import { createTask, getTask, updateTask } from "./tasks";
import { createTestDb, otherUserId, otherWorkspaceId, seedTestDb } from "./testing/test-db";

const { userId, workspaceId, projectId, roadmapId } = devFixtures;
const memberId = "0190a000-0000-7000-8000-000000000003";
const missingId = "0190a000-0000-7000-8000-0000000000ff";

let db: ReturnType<typeof createTestDb>["db"];
let path: { workspaceId: string; roadmapId: string; taskId: string };

beforeEach(async () => {
  const testDb = createTestDb();
  db = testDb.db;
  seedTestDb(testDb.sqlite);
  const now = "2026-01-01T00:00:00.000Z";
  testDb.sqlite
    .prepare("INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)")
    .run(memberId, "メンバー", "member@example.test", now, now);
  testDb.sqlite
    .prepare(
      "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    )
    .run("0190a000-0000-7000-8000-0000000000c1", workspaceId, memberId, "member", now, now);
  const task = await createTask(db, userId, workspaceId, roadmapId, { title: "読む" });
  path = { workspaceId, roadmapId, taskId: task.id };
});

const bodies = async (actorId = userId) =>
  (await listComments(db, actorId, path)).map((comment) => comment.body);

describe("学習メモ", () => {
  test("投稿者と日時つきで残り、他のメンバーも古い順に読める", async () => {
    const first = await createComment(db, userId, path, { body: "  1章を読んだ\n難しい  " });
    await createComment(db, memberId, path, { body: "2章" });
    expect(first).toMatchObject({ authorId: userId, taskId: path.taskId });
    expect(first?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const listed = await listComments(db, memberId, path);
    expect(ListCommentsResponse.safeParse(listed).success).toBe(true);
    expect(listed.map((c) => [c.authorId, c.body])).toEqual([
      [userId, "1章を読んだ\n難しい"],
      [memberId, "2章"],
    ]);
  });

  test("件数はタスクのcommentCountと一致し、編集中のタスクを競合させない", async () => {
    const created = await createComment(db, userId, path, { body: "a" });
    await createComment(db, memberId, path, { body: "b" });
    const read = () => getTask(db, userId, workspaceId, roadmapId, path.taskId);
    expect((await read()).commentCount).toBe(2);
    await updateTask(db, userId, workspaceId, roadmapId, path.taskId, { version: 1, title: "x" });
    await deleteComment(db, userId, path, created!.id);
    expect((await read()).commentCount).toBe(1);
  });

  test("自分のメモだけを削除でき、ownerでも他の人のメモは403になる", async () => {
    const mine = await createComment(db, userId, path, { body: "owner" });
    const theirs = await createComment(db, memberId, path, { body: "member" });
    await expect(deleteComment(db, userId, path, theirs!.id)).rejects.toMatchObject({
      status: 403,
    });
    await expect(deleteComment(db, memberId, path, mine!.id)).rejects.toMatchObject({
      status: 403,
    });
    expect(await bodies()).toEqual(["owner", "member"]);
    await deleteComment(db, userId, path, mine!.id);
    expect(await bodies()).toEqual(["member"]);
    await expect(deleteComment(db, userId, path, mine!.id)).rejects.toMatchObject({ status: 404 });
  });

  test("空白だけ、上限超過、不正な形は422になる", async () => {
    for (const body of ["", " \n ", "x".repeat(5001), 1, undefined]) {
      await expect(createComment(db, userId, path, { body })).rejects.toMatchObject({
        status: 422,
      });
    }
    await createComment(db, userId, path, { body: "x".repeat(5000) });
    expect(await bodies()).toHaveLength(1);
  });

  test("メンバー以外は403、別のロードマップや存在しないタスクを経由すると404になる", async () => {
    const mine = await createComment(db, userId, path, { body: "a" });
    const other = await createRoadmap(db, userId, workspaceId, projectId, { name: "別" });
    const operations = (actorId: string, target: typeof path) => [
      listComments(db, actorId, target),
      createComment(db, actorId, target, { body: "x" }),
      deleteComment(db, actorId, target, mine!.id),
    ];
    for (const run of operations(otherUserId, path))
      await expect(run).rejects.toMatchObject({ status: 403 });
    for (const target of [
      { ...path, roadmapId: other!.id },
      { ...path, taskId: missingId },
    ])
      for (const run of operations(userId, target))
        await expect(run).rejects.toMatchObject({ status: 404 });
    for (const run of operations(userId, { ...path, workspaceId: otherWorkspaceId }))
      await expect(run).rejects.toMatchObject({ status: 403 });
    expect(await bodies()).toEqual(["a"]);
  });

  test("同じロードマップの別のタスクのメモは、一覧に出ず、削除も404になる", async () => {
    const mine = await createComment(db, userId, path, { body: "a" });
    const task = await createTask(db, userId, workspaceId, roadmapId, { title: "書く" });
    const other = { ...path, taskId: task.id };
    expect(await listComments(db, userId, other)).toEqual([]);
    await expect(deleteComment(db, userId, other, mine!.id)).rejects.toMatchObject({ status: 404 });
    expect(await bodies()).toEqual(["a"]);
  });
});
