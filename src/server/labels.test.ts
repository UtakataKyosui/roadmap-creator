import { beforeEach, describe, expect, test } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { parseResponse } from "@roadmapper/domain/validation";
import {
  CreateLabelResponse,
  UpdateLabelResponse,
} from "@roadmapper/api-contract/zod/labels/labels.zod";
import { createLabel, deleteLabel, updateLabel } from "./labels";
import { createTask, getTask, updateTask } from "./tasks";
import { createTestDb, otherUserId, otherWorkspaceId, seedTestDb } from "./testing/test-db";
import { createWorkspace, listLabels, listProjects } from "./workspaces";
import { createRoadmap } from "./roadmaps";

const { userId, workspaceId, roadmapId, labelId } = devFixtures;
const missingId = "0190a000-0000-7000-8000-0000000000ff";
const foreignLabelId = "0190a000-0000-7000-8000-0000000000a1";
const color = "#112233";

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];

beforeEach(() => {
  ({ db, sqlite } = createTestDb());
  seedTestDb(sqlite);
  sqlite
    .prepare(
      "INSERT INTO labels (id,workspace_id,name,color,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    )
    .run(foreignLabelId, otherWorkspaceId, "他", color, "t", "t");
});

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => ({ status: 200, paths: [] as string[] }),
    (error: { status?: number; details?: { path: string }[] }) => ({
      status: error.status ?? 500,
      paths: error.details?.map((detail) => detail.path) ?? [],
    }),
  );
const status = async (promise: Promise<unknown>) => (await failure(promise)).status;
const names = async (actor: string = userId, workspace: string = workspaceId) =>
  (await listLabels(db, actor, workspace)).map((label) => label.name);
const makeTask = (labelIds: string[]) =>
  createTask(db, userId, workspaceId, roadmapId, {
    title: "t",
    status: "todo",
    priority: "medium",
    labelIds,
  });

describe("ラベル", () => {
  test("新しいワークスペースで作ったラベルを、そのままタスクに付けられる", async () => {
    const workspace = await createWorkspace(db, userId, { name: "新規" });
    const [project] = await listProjects(db, userId, workspace.id);
    const roadmap = await createRoadmap(db, userId, workspace.id, project.id, { name: "r" });
    const label = await createLabel(db, userId, workspace.id, { name: "  復習  ", color });
    parseResponse(CreateLabelResponse, label);
    expect(label).toMatchObject({ workspaceId: workspace.id, name: "復習", color });
    const task = await createTask(db, userId, workspace.id, roadmap.id, {
      title: "t",
      status: "todo",
      priority: "medium",
      labelIds: [label.id],
    });
    expect(task.labelIds).toEqual([label.id]);
  });

  test("名前と色を変更でき、タスクのversionは進まない", async () => {
    const task = await makeTask([labelId]);
    const updated = await updateLabel(db, userId, workspaceId, labelId, {
      name: " 応用 ",
      color: "#AABBCC",
    });
    parseResponse(UpdateLabelResponse, updated);
    expect(updated).toMatchObject({ id: labelId, name: "応用", color: "#AABBCC" });
    // 自分自身と同じ名前のまま、色だけを変えられる。
    await updateLabel(db, userId, workspaceId, labelId, { name: "応用", color });
    expect(await getTask(db, userId, workspaceId, roadmapId, task.id)).toMatchObject({
      version: task.version,
      labelIds: [labelId],
    });
  });

  test("削除するとタスクとの紐づけも消え、タスクのversionは進まない", async () => {
    const keep = await createLabel(db, userId, workspaceId, { name: "残す", color });
    const task = await makeTask([labelId, keep.id]);
    await deleteLabel(db, userId, workspaceId, labelId);
    expect(await names()).toEqual(["残す"]);
    expect(await getTask(db, userId, workspaceId, roadmapId, task.id)).toMatchObject({
      version: task.version,
      labelIds: [keep.id],
    });
    expect(
      sqlite.prepare("SELECT count(*) AS n FROM task_labels WHERE label_id = ?").get(labelId),
    ).toEqual({ n: 0 });
    expect(await status(deleteLabel(db, userId, workspaceId, labelId))).toBe(404);
    // 開いたままの画面が削除済みのラベルを送ると422になる。画面は一覧を取り直して外す。
    expect(
      await failure(
        updateTask(db, userId, workspaceId, roadmapId, task.id, {
          version: task.version,
          labelIds: [labelId, keep.id],
        }),
      ),
    ).toEqual({ status: 422, paths: ["/labelIds/0"] });
  });

  test("同じWorkspaceの同名は、作成でも改名でも422になる", async () => {
    const taken = { status: 422, paths: ["/name"] };
    expect(await failure(createLabel(db, userId, workspaceId, { name: " 基礎 ", color }))).toEqual(
      taken,
    );
    const other = await createLabel(db, userId, workspaceId, { name: "別", color });
    expect(
      await failure(updateLabel(db, userId, workspaceId, other.id, { name: "基礎", color })),
    ).toEqual(taken);
    expect(await names()).toEqual(["別", "基礎"]);
    // 別のWorkspaceの名前は使える。
    await createLabel(db, userId, workspaceId, { name: "他", color });
  });

  test("同時に同じ名前で作っても、片方は422になる", async () => {
    const results = await Promise.all(
      [1, 2].map(() => status(createLabel(db, userId, workspaceId, { name: "同時", color }))),
    );
    expect(results.sort((a, b) => a - b)).toEqual([200, 422]);
    expect((await names()).filter((name) => name === "同時")).toHaveLength(1);
  });

  test("名前の長さと色の形式を検証する", async () => {
    for (const body of [
      { name: "", color },
      { name: "　 ", color },
      { name: "a".repeat(51), color },
      { name: "a", color: "red" },
      { name: "a", color: "#12345" },
      { name: "a" },
      null,
    ]) {
      expect(await status(createLabel(db, userId, workspaceId, body))).toBe(422);
      expect(await status(updateLabel(db, userId, workspaceId, labelId, body))).toBe(422);
    }
    expect(await names()).toEqual(["基礎"]);
    await createLabel(db, userId, workspaceId, { name: "a".repeat(50), color });
  });

  test("メンバーでなければ403になり、何も変わらない", async () => {
    const body = { name: "不正", color };
    expect(await status(createLabel(db, otherUserId, workspaceId, body))).toBe(403);
    expect(await status(updateLabel(db, otherUserId, workspaceId, labelId, body))).toBe(403);
    expect(await status(deleteLabel(db, otherUserId, workspaceId, labelId))).toBe(403);
    expect(await names()).toEqual(["基礎"]);
  });

  test("memberの役割でも作成・変更・削除できる", async () => {
    sqlite.prepare("UPDATE memberships SET role = 'member' WHERE user_id = ?").run(userId);
    const label = await createLabel(db, userId, workspaceId, { name: "x", color });
    await updateLabel(db, userId, workspaceId, label.id, { name: "y", color });
    await deleteLabel(db, userId, workspaceId, label.id);
    expect(await names()).toEqual(["基礎"]);
  });

  test("他のWorkspaceや存在しないラベルは404になる", async () => {
    for (const id of [foreignLabelId, missingId, "abc"]) {
      const body = { name: "x", color };
      expect(await status(updateLabel(db, userId, workspaceId, id, body))).toBe(404);
      expect(await status(deleteLabel(db, userId, workspaceId, id))).toBe(404);
    }
    expect(await names(otherUserId, otherWorkspaceId)).toEqual(["他"]);
    expect(await status(createLabel(db, userId, missingId, { name: "x", color }))).toBe(404);
  });
});
