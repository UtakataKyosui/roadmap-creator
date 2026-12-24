import { beforeEach, describe, expect, test } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { parseResponse } from "@roadmapper/domain/validation";
import { UpdateProjectResponse } from "@roadmapper/api-contract/zod/projects/projects.zod";
import { UpdateRoadmapResponse } from "@roadmapper/api-contract/zod/roadmaps/roadmaps.zod";
import { listMyTasks } from "./my-tasks";
import { duplicateRoadmap, getRoadmap, listRoadmaps, updateRoadmap } from "./roadmaps";
import { createTask } from "./tasks";
import { createTestDb, otherUserId, seedTestDb } from "./testing/test-db";
import { listProjects, updateProject } from "./workspaces";

const { userId, workspaceId, projectId, roadmapId } = devFixtures;

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];

beforeEach(async () => {
  ({ db, sqlite } = createTestDb());
  seedTestDb(sqlite);
  await createTask(db, userId, workspaceId, roadmapId, { title: "担当", assigneeId: userId });
});

const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error: { status?: number }) => error.status ?? 500,
  );

const addMember = (role: "admin" | "member") =>
  sqlite
    .prepare(
      "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    )
    .run("0190a000-0000-7000-8000-0000000000ee", workspaceId, otherUserId, role, "t", "t");

const myTaskTitles = async () =>
  (await listMyTasks(db, userId, new URLSearchParams("today=2026-06-10"))).items.map(
    (item) => item.task.title,
  );

const kinds = {
  project: {
    patch: (body: object, actor: string = userId) =>
      updateProject(db, actor, workspaceId, projectId, body),
    read: async () => (await listProjects(db, userId, workspaceId))[0],
    contract: UpdateProjectResponse,
  },
  roadmap: {
    patch: (body: object, actor: string = userId) =>
      updateRoadmap(db, actor, workspaceId, roadmapId, body),
    read: () => getRoadmap(db, userId, workspaceId, roadmapId),
    contract: UpdateRoadmapResponse,
  },
};

describe.each(["project", "roadmap"] as const)("%sのアーカイブと復元", (kind) => {
  const { patch, read, contract } = kinds[kind];

  test("アーカイブするとマイタスクから消え、復元すると戻る", async () => {
    const archived = await patch({ version: 1, archived: true });
    parseResponse(contract, archived);
    expect(archived).toMatchObject({ version: 2, archivedAt: expect.any(String) });
    expect((await read()).archivedAt).toBe(archived.archivedAt);
    expect(await myTaskTitles()).toEqual([]);

    const restored = await patch({ version: 2, archived: false });
    parseResponse(contract, restored);
    expect(restored).toMatchObject({ version: 3, archivedAt: null });
    expect(await myTaskTitles()).toEqual(["担当"]);
  });

  test("archivedを省略した更新では変わらず、再アーカイブでも日時を保つ", async () => {
    expect(await patch({ version: 1, name: "改名" })).toMatchObject({ archivedAt: null });
    const { archivedAt } = await patch({ version: 2, archived: true });
    expect(await patch({ version: 3, name: "アーカイブ後の改名" })).toMatchObject({
      name: "アーカイブ後の改名",
      archivedAt,
    });
    expect(await patch({ version: 4, archived: true })).toMatchObject({ archivedAt });
  });

  test("versionが競合したら409で、何も変えない", async () => {
    await patch({ version: 1, name: "先の更新" });
    expect(await status(patch({ version: 1, archived: true }))).toBe(409);
    expect(await read()).toMatchObject({ version: 2, archivedAt: null });
    await patch({ version: 2, archived: true });
    expect(await status(patch({ version: 2, archived: false }))).toBe(409);
    expect((await read()).archivedAt).not.toBeNull();
  });

  test("所属外は403、真偽値でないarchivedは422", async () => {
    expect(await status(patch({ version: 1, archived: true }, otherUserId))).toBe(403);
    expect(await status(patch({ version: 1, archived: "true" }))).toBe(422);
    expect(await status(patch({ version: 1, archived: null }))).toBe(422);
    expect(await read()).toMatchObject({ version: 1, archivedAt: null });
  });
});

describe("アーカイブの権限と影響", () => {
  test("Projectのアーカイブと復元はowner/adminだけができる", async () => {
    addMember("member");
    const { patch } = kinds.project;
    expect(await status(patch({ version: 1, archived: true }, otherUserId))).toBe(403);
    await patch({ version: 1, archived: true });
    expect(await status(patch({ version: 2, archived: false }, otherUserId))).toBe(403);
    sqlite.prepare("UPDATE memberships SET role = 'admin' WHERE user_id = ?").run(otherUserId);
    expect(await patch({ version: 2, archived: false }, otherUserId)).toMatchObject({
      archivedAt: null,
    });
  });

  test("ロードマップはmemberもアーカイブできる", async () => {
    addMember("member");
    expect(await kinds.roadmap.patch({ version: 1, archived: true }, otherUserId)).toMatchObject({
      archivedAt: expect.any(String),
    });
  });

  test("Projectをアーカイブしても、配下のロードマップの状態は変えない", async () => {
    await kinds.project.patch({ version: 1, archived: true });
    const [roadmap] = await listRoadmaps(db, userId, workspaceId, projectId);
    expect(roadmap).toMatchObject({ archivedAt: null, version: 1 });
  });

  test("アーカイブ済みのロードマップは取得・複製でき、複製先はアーカイブされていない", async () => {
    await kinds.roadmap.patch({ version: 1, archived: true });
    expect((await kinds.roadmap.read()).archivedAt).not.toBeNull();
    const copy = await duplicateRoadmap(db, userId, workspaceId, roadmapId, { name: "写し" });
    expect(copy.archivedAt).toBeNull();
    expect(await myTaskTitles()).toEqual([]);
  });
});
