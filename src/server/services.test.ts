import { beforeEach, describe, expect, test } from "vite-plus/test";
import { parseResponse } from "@roadmapper/domain/validation";
import { GetRoadmapResponse } from "@roadmapper/api-contract/zod/roadmaps/roadmaps.zod";
import {
  CreateTaskResponse,
  ListTasksResponse,
  UpdateTaskResponse,
} from "@roadmapper/api-contract/zod/tasks/tasks.zod";
import { devFixtures } from "../../db/dev-fixtures";
import {
  createRoadmap,
  duplicateRoadmap,
  getRoadmap,
  listRoadmaps,
  updateRoadmap,
} from "./roadmaps";
import { createTask, deleteTask, getTask, listTasks, updateTask } from "./tasks";
import { handle } from "./http";
import {
  createTestDb,
  otherUserId,
  otherWorkspaceId,
  otherWorkspaceProjectId,
  seedTestDb,
} from "./testing/test-db";

const { userId, workspaceId, projectId } = devFixtures;
const labelA = "0190a000-0000-7000-8000-0000000000a1";
const labelB = "0190a000-0000-7000-8000-0000000000a2";
const foreignLabel = "0190a000-0000-7000-8000-0000000000b1";
const missingId = "0190a000-0000-7000-8000-0000000000ff";

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];
let roadmapId: string;

beforeEach(async () => {
  ({ db, sqlite } = createTestDb());
  seedTestDb(sqlite);
  const now = "2026-01-01T00:00:00.000Z";
  for (const [id, ws, name] of [
    [labelA, workspaceId, "A"],
    [labelB, workspaceId, "B"],
    [foreignLabel, otherWorkspaceId, "他"],
  ]) {
    sqlite
      .prepare(
        "INSERT INTO labels (id,workspace_id,name,color,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      )
      .run(id, ws, name, "#112233", now, now);
  }
  roadmapId = (
    (await createRoadmap(db, userId, workspaceId, projectId, { name: "基礎" })) as { id: string }
  ).id;
});

const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error: { status?: number }) => error.status ?? 500,
  );

const details = (promise: Promise<unknown>) =>
  promise.then(
    () => [],
    (error: { details?: { path: string }[] }) => (error.details ?? []).map((d) => d.path),
  );

describe("ロードマップ", () => {
  test("作成時の期間を保存し、部分更新・未設定化でも日付の前後関係を守る", async () => {
    const created = await createRoadmap(db, userId, workspaceId, projectId, {
      name: "期間あり",
      startDate: "2026-10-01",
      dueDate: "2026-10-31",
    });
    expect(await getRoadmap(db, userId, workspaceId, created.id)).toMatchObject({
      startDate: "2026-10-01",
      dueDate: "2026-10-31",
    });
    expect(
      (await listRoadmaps(db, userId, workspaceId, projectId)).find((r) => r.id === created.id),
    ).toMatchObject({ startDate: "2026-10-01", dueDate: "2026-10-31" });
    expect(
      await status(
        updateRoadmap(db, userId, workspaceId, created.id, { version: 1, startDate: "2026-11-01" }),
      ),
    ).toBe(422);
    expect(
      await status(
        updateRoadmap(db, userId, workspaceId, created.id, { version: 1, dueDate: "2026-09-30" }),
      ),
    ).toBe(422);
    const updated = await updateRoadmap(db, userId, workspaceId, created.id, {
      version: 1,
      dueDate: "2026-11-01",
    });
    expect(updated).toMatchObject({ startDate: "2026-10-01", dueDate: "2026-11-01", version: 2 });
    expect(
      await status(
        updateRoadmap(db, userId, workspaceId, created.id, { version: 1, dueDate: "2026-12-01" }),
      ),
    ).toBe(409);
    const cleared = await updateRoadmap(db, userId, workspaceId, created.id, {
      version: 2,
      startDate: null,
      dueDate: null,
    });
    expect(cleared).toMatchObject({ startDate: null, dueDate: null, version: 3 });
  });

  test("期間の逆転・実在しない日付を拒否し、同日・片方だけ・期間なしを受け入れる", async () => {
    for (const period of [
      { startDate: "2026-11-01", dueDate: "2026-10-31" },
      { dueDate: "2026-02-30" },
      { startDate: "not-a-date" },
    ]) {
      expect(
        await status(
          createRoadmap(db, userId, workspaceId, projectId, { name: "不正な期間", ...period }),
        ),
      ).toBe(422);
      expect(
        await status(updateRoadmap(db, userId, workspaceId, roadmapId, { version: 1, ...period })),
      ).toBe(422);
    }
    for (const period of [
      { startDate: "2026-10-01", dueDate: "2026-10-01" },
      { dueDate: "2026-10-31" },
      { startDate: "2026-10-01" },
      {},
    ]) {
      expect(
        await status(
          createRoadmap(db, userId, workspaceId, projectId, { name: "正しい期間", ...period }),
        ),
      ).toBe(200);
    }
  });

  test("空白名称は拒否し、前後の空白を除いて作成・改名する", async () => {
    expect(await status(createRoadmap(db, userId, workspaceId, projectId, { name: "　 " }))).toBe(
      422,
    );
    const created = await createRoadmap(db, userId, workspaceId, projectId, { name: "  整理  " });
    expect(created.name).toBe("整理");
    expect(
      await status(updateRoadmap(db, userId, workspaceId, created.id, { version: 1, name: " " })),
    ).toBe(422);
    expect((await getRoadmap(db, userId, workspaceId, created.id)).version).toBe(1);
    expect(
      (await updateRoadmap(db, userId, workspaceId, created.id, { version: 1, name: " 改名 " }))
        .name,
    ).toBe("改名");
  });
  test("作成→取得→更新→再取得で保存内容が残り、サーバーが管理する項目が設定される", async () => {
    const created = await createRoadmap(db, userId, workspaceId, projectId, {
      name: "新しい",
      description: "説明",
      id: "client-supplied",
      createdBy: otherUserId,
    });
    expect(created).toMatchObject({
      workspaceId,
      projectId,
      name: "新しい",
      description: "説明",
      createdBy: userId,
      version: 1,
      archivedAt: null,
    });
    expect(created.id).not.toBe("client-supplied");
    expect(new Date(created.createdAt).toISOString()).toBe(created.createdAt);

    const updated = await updateRoadmap(db, userId, workspaceId, created.id, {
      version: 1,
      name: "改名",
      description: null,
    });
    expect(updated).toMatchObject({ name: "改名", description: null, version: 2 });

    const fetched = await getRoadmap(db, userId, workspaceId, created.id);
    expect(fetched).toEqual(updated);
    expect((await listRoadmaps(db, userId, workspaceId, projectId)).map((r) => r.id)).toContain(
      created.id,
    );
  });

  test("古いversionでの更新は409で、内容を上書きしない", async () => {
    const before = await getRoadmap(db, userId, workspaceId, roadmapId);
    await updateRoadmap(db, userId, workspaceId, roadmapId, { version: 1, name: "先に更新" });
    expect(
      await status(
        updateRoadmap(db, userId, workspaceId, roadmapId, { version: 1, name: "後から" }),
      ),
    ).toBe(409);
    const after = await getRoadmap(db, userId, workspaceId, roadmapId);
    expect(after.name).toBe("先に更新");
    expect(after.version).toBe(before.version + 1);
  });

  test("入力が不正なら422で項目ごとの理由を返す", async () => {
    const promise = createRoadmap(db, userId, workspaceId, projectId, { name: "" });
    expect(await details(promise)).toEqual(["/name"]);
    expect(await status(createRoadmap(db, userId, workspaceId, projectId, "x"))).toBe(422);
    expect(
      await status(updateRoadmap(db, userId, workspaceId, roadmapId, { name: "version無し" })),
    ).toBe(422);
  });

  test("説明は改行を保って保存・消去でき、2000字を超えると項目のエラーになる", async () => {
    const description = "狙い\n\n教材: 参考書";
    const created = await createRoadmap(db, userId, workspaceId, projectId, {
      name: "説明つき",
      description,
    });
    expect(created.description).toBe(description);
    const cleared = await updateRoadmap(db, userId, workspaceId, created.id, {
      version: 1,
      description: null,
    });
    expect(cleared.description).toBeNull();
    const long = "あ".repeat(2001);
    expect(
      await details(
        createRoadmap(db, userId, workspaceId, projectId, { name: "長い", description: long }),
      ),
    ).toEqual(["/description"]);
    expect(
      await details(
        updateRoadmap(db, userId, workspaceId, created.id, { version: 2, description: long }),
      ),
    ).toEqual(["/description"]);
  });

  test("存在しないIDは404、UUIDでないIDも404", async () => {
    expect(await status(getRoadmap(db, userId, workspaceId, missingId))).toBe(404);
    expect(await status(getRoadmap(db, userId, workspaceId, "abc"))).toBe(404);
    expect(await status(updateRoadmap(db, userId, workspaceId, missingId, { version: 1 }))).toBe(
      404,
    );
    expect(await status(listRoadmaps(db, userId, workspaceId, missingId))).toBe(404);
    expect(await status(getRoadmap(db, userId, missingId, roadmapId))).toBe(404);
  });

  test("Workspaceのメンバーでなければ403、別Workspaceのプロジェクトは404", async () => {
    expect(await status(getRoadmap(db, otherUserId, workspaceId, roadmapId))).toBe(403);
    expect(
      await status(createRoadmap(db, otherUserId, workspaceId, projectId, { name: "x" })),
    ).toBe(403);
    expect(
      await status(createRoadmap(db, userId, workspaceId, otherWorkspaceProjectId, { name: "x" })),
    ).toBe(404);
    expect(await status(getRoadmap(db, userId, otherWorkspaceId, roadmapId))).toBe(403);
  });
});

const makeTask = (body: Record<string, unknown>) =>
  createTask(db, userId, workspaceId, roadmapId, body);
const titles = async (query = "") =>
  (await listTasks(db, userId, workspaceId, roadmapId, new URLSearchParams(query))).items.map(
    (t) => t.title,
  );

describe("ロードマップの複製", () => {
  const add = (title: string, body: object = {}) =>
    createTask(db, userId, workspaceId, roadmapId, { title, ...body });
  const list = async (id: string) =>
    (await listTasks(db, userId, workspaceId, id, new URLSearchParams("limit=200"))).items;
  const duplicate = (body: unknown = { name: " 花子用 " }) =>
    duplicateRoadmap(db, userId, workspaceId, roadmapId, body);

  test("同じ順序で全件が未着手になり、担当者・日付・メモは写さない", async () => {
    await updateRoadmap(db, userId, workspaceId, roadmapId, {
      version: 1,
      description: "説明",
      startDate: "2026-01-01",
      dueDate: "2026-02-01",
    });
    // 列ごとに採番されるため、列をまたぐと同じsortOrderが並ぶ。
    const first = await add("1", {
      description: "本",
      priority: "high",
      labelIds: [labelA, labelB],
    });
    await add("2", {
      status: "done",
      assigneeId: userId,
      startDate: "2026-01-01",
      dueDate: "2026-01-02",
    });
    await add("3", { status: "in_progress", labelIds: [labelB] });
    await add("4");
    const now = "2026-01-01T00:00:00.000Z";
    sqlite
      .prepare(
        "INSERT INTO comments (id,task_id,author_id,body,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      )
      .run(missingId, first.id, userId, "メモ", now, now);

    const copy = await duplicate();
    expect(copy).toMatchObject({
      projectId,
      name: "花子用",
      description: "説明",
      startDate: null,
      dueDate: null,
      version: 1,
      createdBy: userId,
    });
    const source = await list(roadmapId);
    const copied = await list(copy!.id);
    expect(copied.map((t) => t.title)).toEqual(source.map((t) => t.title));
    expect(copied.map((t) => [t.description, t.priority, t.labelIds])).toEqual(
      source.map((t) => [t.description, t.priority, t.labelIds]),
    );
    for (const task of copied) {
      expect(task).toMatchObject({
        status: "todo",
        assigneeId: null,
        startDate: null,
        dueDate: null,
        commentCount: 0,
        version: 1,
      });
      expect(source.map((t) => t.id)).not.toContain(task.id);
    }
    expect(new Set(copied.map((t) => t.sortOrder)).size).toBe(4);
  });

  test("複製先の更新と削除は元に影響しない", async () => {
    await add("1", { labelIds: [labelA] });
    await add("2");
    const before = await list(roadmapId);
    const copy = await duplicate();
    const [a, b] = await list(copy!.id);
    await updateTask(db, userId, workspaceId, copy!.id, a!.id, {
      version: 1,
      title: "x",
      status: "done",
      labelIds: [],
    });
    await deleteTask(db, userId, workspaceId, copy!.id, b!.id);
    expect(await list(roadmapId)).toEqual(before);
  });

  test("150件でも順序を保ち、空のロードマップも複製できる", async () => {
    const empty = await duplicate();
    expect(await list(empty!.id)).toEqual([]);
    for (let i = 0; i < 150; i++) await add(`${i}`);
    const copy = await duplicate();
    expect((await list(copy!.id)).map((t) => t.title)).toEqual(
      Array.from({ length: 150 }, (_, i) => `${i}`),
    );
  });

  test.each([/insert into "tasks"/, /insert into "task_labels"/])(
    "途中（%s）で失敗すると何も残らない",
    async (failOn) => {
      const failing = createTestDb({ failOn });
      seedTestDb(failing.sqlite);
      const count = () => failing.sqlite.prepare("SELECT count(*) AS n FROM roadmaps").get();
      const before = count();
      await expect(
        duplicateRoadmap(failing.db, userId, workspaceId, devFixtures.roadmapId, { name: "x" }),
      ).rejects.toThrow();
      expect(count()).toEqual(before);
    },
  );

  test("名称の検証と権限の確認をする", async () => {
    expect(await status(duplicate({ name: " " }))).toBe(422);
    expect(await status(duplicate({ name: "x".repeat(101) }))).toBe(422);
    expect(await status(duplicate({}))).toBe(422);
    const body = { name: "x" };
    expect(await status(duplicateRoadmap(db, otherUserId, workspaceId, roadmapId, body))).toBe(403);
    expect(await status(duplicateRoadmap(db, userId, workspaceId, missingId, body))).toBe(404);
  });
});

describe("タスクの作成と取得", () => {
  test("作成→取得で保存内容が残り、IDと作成者と日時と順序はサーバーが決める", async () => {
    const created = await makeTask({
      title: "基礎を学ぶ",
      priority: "high",
      startDate: "2026-02-01",
      dueDate: "2026-02-10",
      labelIds: [labelB, labelA, labelA],
      id: "client",
      createdBy: otherUserId,
      sortOrder: "zzz",
      version: 9,
    });
    expect(created).toMatchObject({
      roadmapId,
      workspaceId,
      title: "基礎を学ぶ",
      description: null,
      status: "todo",
      priority: "high",
      assigneeId: null,
      startDate: "2026-02-01",
      dueDate: "2026-02-10",
      labelIds: [labelA, labelB],
      commentCount: 0,
      createdBy: userId,
      version: 1,
    });
    expect(created.id).not.toBe("client");
    expect(created.sortOrder).not.toBe("zzz");
    expect(await getTask(db, userId, workspaceId, roadmapId, created.id)).toEqual(created);
  });

  test("sortOrderは同じstatus列の末尾に採番される", async () => {
    const a = await makeTask({ title: "a" });
    const b = await makeTask({ title: "b" });
    const c = await makeTask({ title: "c", status: "done" });
    expect(a.sortOrder < b.sortOrder).toBe(true);
    expect(c.sortOrder).toBe(a.sortOrder);
    expect(await titles()).toEqual(["a", "c", "b"]);
  });

  test("commentCountはコメントの件数から算出される", async () => {
    const task = await makeTask({ title: "t" });
    sqlite
      .prepare(
        "INSERT INTO comments (id,task_id,author_id,body,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      )
      .run("0190a000-0000-7000-8000-0000000000c1", task.id, userId, "メモ", "t", "t");
    expect((await getTask(db, userId, workspaceId, roadmapId, task.id)).commentCount).toBe(1);
  });

  test("入力検証: 必須・日付の前後・別Workspaceの担当者とラベル", async () => {
    expect(await details(makeTask({ title: "" }))).toEqual(["/title"]);
    expect(await details(makeTask({ title: "x", status: "bogus" }))).toEqual(["/status"]);
    expect(
      await details(makeTask({ title: "x", startDate: "2026-03-01", dueDate: "2026-02-01" })),
    ).toEqual(["/dueDate"]);
    expect(await details(makeTask({ title: "x", assigneeId: otherUserId }))).toEqual([
      "/assigneeId",
    ]);
    expect(await details(makeTask({ title: "x", labelIds: [labelA, foreignLabel] }))).toEqual([
      "/labelIds/1",
    ]);
    expect(
      await details(
        makeTask({
          title: "x",
          labelIds: Array.from(
            { length: 51 },
            (_, i) => `0190a000-0000-7000-8000-${String(i).padStart(12, "0")}`,
          ),
        }),
      ),
    ).toEqual(["/labelIds"]);
    expect(await titles()).toEqual([]);
  });

  test("存在しないロードマップは404、メンバーでなければ403", async () => {
    expect(await status(createTask(db, userId, workspaceId, missingId, { title: "x" }))).toBe(404);
    expect(await status(createTask(db, otherUserId, workspaceId, roadmapId, { title: "x" }))).toBe(
      403,
    );
    expect(await status(getTask(db, userId, workspaceId, roadmapId, missingId))).toBe(404);
  });
});

describe("タスクの更新", () => {
  test("部分更新: 省略は据え置き、nullは未設定化し、versionが進む", async () => {
    const task = await makeTask({
      title: "t",
      description: "d",
      dueDate: "2026-02-10",
      assigneeId: userId,
      labelIds: [labelA],
    });
    const updated = await updateTask(db, userId, workspaceId, roadmapId, task.id, {
      version: 1,
      description: null,
      priority: "urgent",
    });
    expect(updated).toMatchObject({
      title: "t",
      description: null,
      priority: "urgent",
      dueDate: "2026-02-10",
      assigneeId: userId,
      labelIds: [labelA],
      version: 2,
    });
    expect(updated.sortOrder).toBe(task.sortOrder);
    expect(await getTask(db, userId, workspaceId, roadmapId, task.id)).toEqual(updated);
  });

  test("日付は片方だけの更新でも現在値と合わせて検証する", async () => {
    const task = await makeTask({ title: "t", dueDate: "2026-02-10" });
    expect(
      await details(
        updateTask(db, userId, workspaceId, roadmapId, task.id, {
          version: 1,
          startDate: "2026-03-01",
        }),
      ),
    ).toEqual(["/dueDate"]);
  });

  test("ラベルは差し替えられ、別Workspaceのラベルは422", async () => {
    const task = await makeTask({ title: "t", labelIds: [labelA] });
    const updated = await updateTask(db, userId, workspaceId, roadmapId, task.id, {
      version: 1,
      labelIds: [labelB],
    });
    expect(updated.labelIds).toEqual([labelB]);
    expect(
      (await updateTask(db, userId, workspaceId, roadmapId, task.id, { version: 2, labelIds: [] }))
        .labelIds,
    ).toEqual([]);
    expect(
      await details(
        updateTask(db, userId, workspaceId, roadmapId, task.id, {
          version: 3,
          labelIds: [foreignLabel],
        }),
      ),
    ).toEqual(["/labelIds/0"]);
  });

  test("古いversionなら409で、ラベルも変更されない", async () => {
    const task = await makeTask({ title: "t", labelIds: [labelA] });
    await updateTask(db, userId, workspaceId, roadmapId, task.id, {
      version: 1,
      title: "先に更新",
    });
    // 先の更新でversionは2。versionが一致する値(2)へ進んだ後でも、古い値(1)での更新は無効。
    expect(
      await status(
        updateTask(db, userId, workspaceId, roadmapId, task.id, {
          version: 1,
          title: "後から",
          labelIds: [labelB],
        }),
      ),
    ).toBe(409);
    const after = await getTask(db, userId, workspaceId, roadmapId, task.id);
    expect(after).toMatchObject({ title: "先に更新", labelIds: [labelA], version: 2 });
  });

  test("古いversionなら、日付が今の値に合わなくても409", async () => {
    const task = await makeTask({ title: "t" });
    const update = (version: number, patch: object) =>
      updateTask(db, userId, workspaceId, roadmapId, task.id, { version, ...patch });
    await update(1, { dueDate: "2026-01-10" });
    expect(await status(update(1, { startDate: "2026-02-01" }))).toBe(409);
    expect(await status(update(2, { startDate: "2026-02-01" }))).toBe(422);
  });

  test("存在しないタスクは404", async () => {
    expect(
      await status(updateTask(db, userId, workspaceId, roadmapId, missingId, { version: 1 })),
    ).toBe(404);
  });
});

describe("並べ替えと列間移動", () => {
  test("ステータスと並び順を1回で更新できる", async () => {
    const a = await makeTask({ title: "a" });
    const b = await makeTask({ title: "b" });
    const moved = await updateTask(db, userId, workspaceId, roadmapId, a.id, {
      version: 1,
      status: "done",
      beforeTaskId: null,
      afterTaskId: null,
    });
    expect(moved).toMatchObject({ status: "done", version: 2 });
    expect(await titles("status=done")).toEqual(["a"]);
    expect(await titles("status=todo")).toEqual(["b"]);
    expect((await getTask(db, userId, workspaceId, roadmapId, b.id)).version).toBe(1);
  });

  test("列内で直前・直後のタスクの間に入る", async () => {
    const a = await makeTask({ title: "a" });
    const b = await makeTask({ title: "b" });
    const c = await makeTask({ title: "c" });
    await updateTask(db, userId, workspaceId, roadmapId, c.id, {
      version: 1,
      beforeTaskId: a.id,
      afterTaskId: b.id,
    });
    expect(await titles()).toEqual(["a", "c", "b"]);
    await updateTask(db, userId, workspaceId, roadmapId, c.id, {
      version: 2,
      beforeTaskId: null,
      afterTaskId: a.id,
    });
    expect(await titles()).toEqual(["c", "a", "b"]);
    await updateTask(db, userId, workspaceId, roadmapId, c.id, {
      version: 3,
      beforeTaskId: b.id,
      afterTaskId: null,
    });
    expect(await titles()).toEqual(["a", "b", "c"]);
  });

  test("片方だけ指定したときは、その隣の位置に入る", async () => {
    const a = await makeTask({ title: "a" });
    const b = await makeTask({ title: "b" });
    const c = await makeTask({ title: "c" });
    await updateTask(db, userId, workspaceId, roadmapId, c.id, { version: 1, beforeTaskId: a.id });
    expect(await titles()).toEqual(["a", "c", "b"]);
    await updateTask(db, userId, workspaceId, roadmapId, c.id, { version: 2, afterTaskId: b.id });
    expect(await titles()).toEqual(["a", "c", "b"]);
  });

  test("ステータスだけ変えると移動先の列の末尾に入る", async () => {
    const a = await makeTask({ title: "a", status: "review" });
    const b = await makeTask({ title: "b" });
    await updateTask(db, userId, workspaceId, roadmapId, b.id, { version: 1, status: "review" });
    expect(await titles("status=review")).toEqual(["a", "b"]);
    expect(a.sortOrder < (await getTask(db, userId, workspaceId, roadmapId, b.id)).sortOrder).toBe(
      true,
    );
  });

  test("多数回の挿入でも順序が保たれる", async () => {
    const a = await makeTask({ title: "a" });
    const z = await makeTask({ title: "z" });
    let after = z.id;
    const inserted: string[] = [];
    for (let i = 0; i < 12; i++) {
      const t = await makeTask({ title: `n${i}`, status: "review" });
      await updateTask(db, userId, workspaceId, roadmapId, t.id, {
        version: 1,
        status: "todo",
        beforeTaskId: a.id,
        afterTaskId: after,
      });
      after = t.id;
      inserted.push(`n${i}`);
    }
    expect(await titles()).toEqual(["a", ...inserted.toReversed(), "z"]);
  });

  test("同じ列への同時の作成・移動でもsortOrderは重複せず、間へ移動できる", async () => {
    const movers = await Promise.all(
      ["m1", "m2", "m3"].map((title) => makeTask({ title, status: "review" })),
    );
    const created = await Promise.all(["a", "b", "c"].map((title) => makeTask({ title })));
    await Promise.all(
      movers.map((task, i) =>
        updateTask(db, userId, workspaceId, roadmapId, task.id, {
          version: 1,
          status: "todo",
          // ラベルの付け替えを伴う更新（batch）も再試行できる。
          ...(i === 0 && { labelIds: [labelA] }),
        }),
      ),
    );
    const { items } = await listTasks(
      db,
      userId,
      workspaceId,
      roadmapId,
      new URLSearchParams("status=todo"),
    );
    expect(items).toHaveLength(6);
    expect(new Set(items.map((task) => task.sortOrder)).size).toBe(6);
    expect(
      items.every((task) => task.version === (created.some((c) => c.id === task.id) ? 1 : 2)),
    ).toBe(true);
    expect(items.find((task) => task.id === movers[0].id)?.labelIds).toEqual([labelA]);

    const moved = await makeTask({ title: "between", status: "done" });
    await updateTask(db, userId, workspaceId, roadmapId, moved.id, {
      version: 1,
      status: "todo",
      beforeTaskId: items[0].id,
      afterTaskId: items[1].id,
    });
    expect((await titles("status=todo"))[1]).toBe("between");
  });

  test("採番の再試行を使い切ると422になり、何も書き込まない", async () => {
    // どのキーで書き込んでも重複する状況を、書き込みの失敗で再現する。
    sqlite.exec(
      "CREATE TRIGGER taken BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: tasks.roadmap_id, tasks.status, tasks.sort_order'); END",
    );
    expect(await details(makeTask({ title: "x" }))).toEqual(["/status"]);
    expect(await titles()).toEqual([]);
  });

  test("移動先の列にないタスクや、自分自身の指定は422", async () => {
    const a = await makeTask({ title: "a" });
    const b = await makeTask({ title: "b", status: "done" });
    expect(
      await details(
        updateTask(db, userId, workspaceId, roadmapId, a.id, {
          version: 1,
          beforeTaskId: b.id,
          afterTaskId: null,
        }),
      ),
    ).toEqual(["/beforeTaskId"]);
    expect(
      await details(
        updateTask(db, userId, workspaceId, roadmapId, a.id, {
          version: 1,
          beforeTaskId: null,
          afterTaskId: a.id,
        }),
      ),
    ).toEqual(["/afterTaskId"]);
    expect(
      await details(
        updateTask(db, userId, workspaceId, roadmapId, a.id, {
          version: 1,
          beforeTaskId: missingId,
          afterTaskId: null,
        }),
      ),
    ).toEqual(["/beforeTaskId"]);
    expect((await getTask(db, userId, workspaceId, roadmapId, a.id)).version).toBe(1);
  });

  test("間に別のタスクがある直前・直後の指定は422", async () => {
    const a = await makeTask({ title: "a" });
    await makeTask({ title: "b" });
    const c = await makeTask({ title: "c" });
    const d = await makeTask({ title: "d" });
    expect(
      await details(
        updateTask(db, userId, workspaceId, roadmapId, d.id, {
          version: 1,
          beforeTaskId: a.id,
          afterTaskId: c.id,
        }),
      ),
    ).toEqual(["/beforeTaskId"]);
    expect(
      await details(
        updateTask(db, userId, workspaceId, roadmapId, d.id, {
          version: 1,
          beforeTaskId: null,
          afterTaskId: c.id,
        }),
      ),
    ).toEqual(["/beforeTaskId"]);
    expect(await titles()).toEqual(["a", "b", "c", "d"]);
  });

  test("順序が逆転した指定や、列が空でないのに先頭かつ末尾の指定は422", async () => {
    const a = await makeTask({ title: "a" });
    const b = await makeTask({ title: "b" });
    const c = await makeTask({ title: "c" });
    expect(
      await status(
        updateTask(db, userId, workspaceId, roadmapId, c.id, {
          version: 1,
          beforeTaskId: b.id,
          afterTaskId: a.id,
        }),
      ),
    ).toBe(422);
    expect(
      await status(
        updateTask(db, userId, workspaceId, roadmapId, c.id, {
          version: 1,
          beforeTaskId: null,
          afterTaskId: null,
        }),
      ),
    ).toBe(422);
  });
});

describe("タスク一覧", () => {
  beforeEach(async () => {
    await makeTask({
      title: "設計",
      priority: "low",
      dueDate: "2026-03-01",
      labelIds: [labelA],
      description: "100%_完了",
    });
    await makeTask({
      title: "実装",
      priority: "urgent",
      dueDate: "2026-02-01",
      status: "in_progress",
      assigneeId: userId,
      labelIds: [labelB],
    });
    await makeTask({ title: "テスト", priority: "high", status: "in_progress" });
  });

  test("既定はsortOrder昇順で、statusの複数指定はORになる", async () => {
    expect(await titles("status=in_progress&status=todo")).toEqual(["設計", "実装", "テスト"]);
    expect(await titles("status=in_progress")).toEqual(["実装", "テスト"]);
  });

  test("担当者・ラベル・検索語で絞り込む", async () => {
    expect(await titles(`assigneeId=${userId}`)).toEqual(["実装"]);
    expect(await titles(`labelId=${labelA}&labelId=${labelB}`)).toEqual(["設計", "実装"]);
    expect(await titles("q=実")).toEqual(["実装"]);
    expect(await titles("q=100%25_")).toEqual(["設計"]);
    expect(await titles("q=%25")).toEqual(["設計"]);

    // D1のLIKEの上限（50バイト）を超える長さでも検索できる。
    const long = "あ%_\\".repeat(50);
    await makeTask({ title: "Long", description: `前${long}後` });
    expect(await titles(new URLSearchParams({ q: long }).toString())).toEqual(["Long"]);
    expect(await titles("q=lONG")).toEqual(["Long"]);
  });

  test("並べ替え: 期限日は未設定を末尾に、優先度は緊急が最大", async () => {
    expect(await titles("sort=dueDate")).toEqual(["実装", "設計", "テスト"]);
    expect(await titles("sort=dueDate&direction=desc")).toEqual(["設計", "実装", "テスト"]);
    expect(await titles("sort=priority&direction=desc")).toEqual(["実装", "テスト", "設計"]);
  });

  test("cursorで続きを取得し、最後のページのnextCursorはnull", async () => {
    const first = await listTasks(
      db,
      userId,
      workspaceId,
      roadmapId,
      new URLSearchParams("limit=2"),
    );
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await listTasks(
      db,
      userId,
      workspaceId,
      roadmapId,
      new URLSearchParams(`limit=2&cursor=${first.nextCursor}`),
    );
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items].map((t) => t.title)).toEqual(await titles());
  });

  test("同じ条件を大量に並べても失敗しない", async () => {
    expect(await titles(`${"status=todo&".repeat(300)}labelId=${labelA}`)).toEqual(["設計"]);
  });

  test("不正なクエリは422", async () => {
    for (const query of [
      "limit=0",
      "limit=201",
      "limit=abc",
      "sort=nope",
      "status=bogus",
      "assigneeId=x",
      "cursor=!!",
      "labelId=x",
    ]) {
      expect(
        await status(listTasks(db, userId, workspaceId, roadmapId, new URLSearchParams(query))),
      ).toBe(422);
    }
  });

  test("別のロードマップのタスクは含まれない", async () => {
    const other = (await createRoadmap(db, userId, workspaceId, projectId, { name: "別" })) as {
      id: string;
    };
    expect(
      (await listTasks(db, userId, workspaceId, other.id, new URLSearchParams())).items,
    ).toEqual([]);
    expect(
      await status(listTasks(db, otherUserId, workspaceId, roadmapId, new URLSearchParams())),
    ).toBe(403);
  });
});

describe("タスクの削除", () => {
  const count = (table: string) =>
    (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

  test("削除すると取得できなくなり、コメントとラベルの紐づけも消える。ほかのタスクは残る", async () => {
    const target = await makeTask({ title: "消す", labelIds: [labelA] });
    const keep = await makeTask({ title: "残す", labelIds: [labelA] });
    sqlite
      .prepare(
        "INSERT INTO comments (id,task_id,author_id,body,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      )
      .run("0190a000-0000-7000-8000-0000000000c1", target.id, userId, "メモ", "t", "t");
    sqlite
      .prepare(
        "INSERT INTO comments (id,task_id,author_id,body,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      )
      .run("0190a000-0000-7000-8000-0000000000c2", keep.id, userId, "メモ", "t", "t");

    expect(await deleteTask(db, userId, workspaceId, roadmapId, target.id)).toBeUndefined();

    expect(await status(getTask(db, userId, workspaceId, roadmapId, target.id))).toBe(404);
    expect(await titles()).toEqual(["残す"]);
    expect(count("comments")).toBe(1);
    expect(count("task_labels")).toBe(1);
  });

  test("もう一度削除すると404、メンバーでなければ403で削除されない", async () => {
    const task = await makeTask({ title: "t" });
    expect(await status(deleteTask(db, otherUserId, workspaceId, roadmapId, task.id))).toBe(403);
    expect(await titles()).toEqual(["t"]);
    await deleteTask(db, userId, workspaceId, roadmapId, task.id);
    expect(await status(deleteTask(db, userId, workspaceId, roadmapId, task.id))).toBe(404);
    expect(await status(deleteTask(db, userId, workspaceId, roadmapId, "abc"))).toBe(404);
  });

  test("別のロードマップのタスクは削除できない", async () => {
    const other = (await createRoadmap(db, userId, workspaceId, projectId, { name: "別" })) as {
      id: string;
    };
    const task = await makeTask({ title: "t" });
    expect(await status(deleteTask(db, userId, workspaceId, other.id, task.id))).toBe(404);
    expect(await titles()).toEqual(["t"]);
  });
});

describe("認可と所属範囲", () => {
  const memberId = "0190a000-0000-7000-8000-000000000003";
  const body = { name: "x" };
  type Ids = { workspaceId: string; projectId: string; roadmapId: string; taskId: string };
  let own: Ids;
  let foreign: Ids;

  beforeEach(async () => {
    const now = "2026-01-01T00:00:00.000Z";
    sqlite
      .prepare("INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)")
      .run(memberId, "メンバー", "member@example.test", now, now);
    sqlite
      .prepare(
        "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      )
      .run("0190a000-0000-7000-8000-0000000000c1", workspaceId, memberId, "member", now, now);
    own = { workspaceId, projectId, roadmapId, taskId: (await makeTask({ title: "自分" })).id };
    const roadmap = (await createRoadmap(
      db,
      otherUserId,
      otherWorkspaceId,
      otherWorkspaceProjectId,
      body,
    ))!;
    const task = await createTask(db, otherUserId, otherWorkspaceId, roadmap.id, { title: "他" });
    foreign = {
      workspaceId: otherWorkspaceId,
      projectId: otherWorkspaceProjectId,
      roadmapId: roadmap.id,
      taskId: task.id,
    };
  });

  const snapshot = () =>
    ["roadmaps", "tasks", "task_labels"].map((table) =>
      sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
    );

  // [名前, 操作, 他のWorkspaceのIDに差し替えて試すパスの項目]
  const operations: [string, (actor: string, ids: Ids) => Promise<unknown>, (keyof Ids)[][]][] = [
    [
      "ロードマップの一覧",
      (a, i) => listRoadmaps(db, a, i.workspaceId, i.projectId),
      [["projectId"]],
    ],
    [
      "ロードマップの作成",
      (a, i) => createRoadmap(db, a, i.workspaceId, i.projectId, body),
      [["projectId"]],
    ],
    [
      "ロードマップの取得",
      (a, i) => getRoadmap(db, a, i.workspaceId, i.roadmapId),
      [["roadmapId"]],
    ],
    [
      "ロードマップの更新",
      (a, i) => updateRoadmap(db, a, i.workspaceId, i.roadmapId, { version: 1, name: "y" }),
      [["roadmapId"]],
    ],
    [
      "ロードマップの複製",
      (a, i) => duplicateRoadmap(db, a, i.workspaceId, i.roadmapId, body),
      [["roadmapId"]],
    ],
    [
      "タスクの一覧",
      (a, i) => listTasks(db, a, i.workspaceId, i.roadmapId, new URLSearchParams()),
      [["roadmapId"]],
    ],
    [
      "タスクの作成",
      (a, i) => createTask(db, a, i.workspaceId, i.roadmapId, { title: "y" }),
      [["roadmapId"]],
    ],
    [
      "タスクの取得",
      (a, i) => getTask(db, a, i.workspaceId, i.roadmapId, i.taskId),
      [["taskId"], ["roadmapId", "taskId"]],
    ],
    [
      "タスクの更新",
      (a, i) => updateTask(db, a, i.workspaceId, i.roadmapId, i.taskId, { version: 1, title: "y" }),
      [["taskId"], ["roadmapId", "taskId"]],
    ],
    [
      "タスクの削除",
      (a, i) => deleteTask(db, a, i.workspaceId, i.roadmapId, i.taskId),
      [["taskId"], ["roadmapId", "taskId"]],
    ],
  ];

  test.each(operations)("%s: 非メンバーは403で、何も変わらない", async (_, run) => {
    const before = snapshot();
    expect(await status(run(otherUserId, own))).toBe(403);
    expect(snapshot()).toEqual(before);
  });

  test.each(operations)("%s: memberは実行できる", async (_, run) => {
    expect(await status(run(memberId, own))).toBe(200);
  });

  test.each(operations)(
    "%s: 自分のWorkspaceと他のWorkspaceのIDの組み合わせは404で、何も変わらない",
    async (_, run, swaps) => {
      const before = snapshot();
      for (const keys of swaps) {
        const ids = { ...own };
        for (const key of keys) ids[key] = foreign[key];
        expect(await status(run(userId, ids))).toBe(404);
      }
      expect(snapshot()).toEqual(before);
    },
  );
});

describe("DBの失敗", () => {
  test("DBが失敗したら500で、内部の詳細を返さない", async () => {
    const failing = createTestDb({ failOn: /from "tasks"/i });
    seedTestDb(failing.sqlite);
    const response = await handle(() =>
      listTasks(failing.db, userId, workspaceId, devFixtures.roadmapId, new URLSearchParams()),
    );
    expect(response.status).toBe(500);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("internal");
    expect(JSON.stringify(body)).not.toContain("simulated");
  });
});

describe("データベースの制約", () => {
  const now = "t";
  const insertRoadmap = (projectId: string, workspaceId: string) =>
    sqlite
      .prepare(
        "INSERT INTO roadmaps (id,project_id,workspace_id,name,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run("0190a000-0000-7000-8000-0000000000d1", projectId, workspaceId, "r", userId, now, now);

  test("プロジェクトと別のWorkspaceを持つロードマップは作れない", () => {
    expect(() => insertRoadmap(projectId, otherWorkspaceId)).toThrow(/FOREIGN KEY/);
    expect(() => insertRoadmap(projectId, workspaceId)).not.toThrow();
  });

  test("Workspaceのメンバーでない担当者や、別Workspaceのラベルは保存できない", async () => {
    const task = await makeTask({ title: "t" });
    expect(() =>
      sqlite.prepare("UPDATE tasks SET assignee_id = ? WHERE id = ?").run(otherUserId, task.id),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      sqlite
        .prepare("INSERT INTO task_labels (task_id,label_id,workspace_id) VALUES (?,?,?)")
        .run(task.id, foreignLabel, workspaceId),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      sqlite
        .prepare("INSERT INTO task_labels (task_id,label_id,workspace_id) VALUES (?,?,?)")
        .run(task.id, labelA, otherWorkspaceId),
    ).toThrow(/FOREIGN KEY/);
  });
});

describe("応答が契約と一致する", () => {
  test("ロードマップとタスクの応答が生成済みのZodスキーマを満たす", async () => {
    parseResponse(GetRoadmapResponse, await getRoadmap(db, userId, workspaceId, roadmapId));
    const created = await makeTask({ title: "t", labelIds: [labelA], dueDate: "2026-02-01" });
    parseResponse(CreateTaskResponse, created);
    const updated = await updateTask(db, userId, workspaceId, roadmapId, created.id, {
      version: 1,
      status: "review",
    });
    parseResponse(UpdateTaskResponse, updated);
    parseResponse(
      ListTasksResponse,
      await listTasks(db, userId, workspaceId, roadmapId, new URLSearchParams()),
    );
  });
});
