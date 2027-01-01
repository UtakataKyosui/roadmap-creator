import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { generateNKeysBetween } from "fractional-indexing";
import { memberships, projects, roadmaps, taskLabels, tasks, workspaces } from "../../db/schema";
import {
  CreateRoadmapBody,
  DuplicateRoadmapBody,
  UpdateRoadmapBody,
} from "@roadmapper/api-contract/zod/roadmaps/roadmaps.zod";
import { assertIds, findRoadmap, requireMember, requirePermission, requireProject } from "./access";
import { archivedAtFor } from "./archive";
import type { Db } from "./db";
import { notFound, parseInput, validationFailed, versionConflict } from "./errors";
import { nowIso, uuidv7 } from "./ids";
import { validateRoadmapPeriod } from "@roadmapper/domain/roadmap";

const checkPeriod = (period: { startDate?: string | null; dueDate?: string | null }) => {
  const message = validateRoadmapPeriod({
    startDate: period.startDate ?? null,
    dueDate: period.dueDate ?? null,
  });
  if (message) throw validationFailed([{ path: "/dueDate", message }]);
};

// OpenAPIのminLengthは空白のみの名称を許すため、サーバー側でも空白のみを拒否し、前後の空白を除く。
const trimmedName = (name: string) => {
  const trimmed = name.trim();
  if (trimmed === "") {
    throw validationFailed([{ path: "/name", message: "名称を入力してください" }]);
  }
  return trimmed;
};

export const listRoadmaps = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  projectId: string,
) => {
  assertIds(workspaceId, projectId);
  await requireMember(db, workspaceId, actorId);
  await requireProject(db, workspaceId, projectId);
  return db
    .select()
    .from(roadmaps)
    .where(and(eq(roadmaps.workspaceId, workspaceId), eq(roadmaps.projectId, projectId)))
    .orderBy(asc(roadmaps.createdAt), asc(roadmaps.id));
};

// 参加中のすべてのワークスペースのロードマップ。アーカイブしたもの（プロジェクトごとも含む）は除く。
export const listMyRoadmaps = (db: Db, actorId: string, limit: number, offset: number) =>
  db
    .select({
      id: roadmaps.id,
      name: roadmaps.name,
      startDate: roadmaps.startDate,
      dueDate: roadmaps.dueDate,
      projectName: projects.name,
      workspaceName: workspaces.name,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .innerJoin(projects, eq(projects.workspaceId, workspaces.id))
    .innerJoin(roadmaps, eq(roadmaps.projectId, projects.id))
    .where(
      and(
        eq(memberships.userId, actorId),
        isNull(projects.archivedAt),
        isNull(roadmaps.archivedAt),
      ),
    )
    .orderBy(
      asc(workspaces.name),
      asc(workspaces.id),
      asc(projects.createdAt),
      asc(projects.id),
      asc(roadmaps.createdAt),
      asc(roadmaps.id),
    )
    .limit(limit)
    .offset(offset);

// IDだけからロードマップを探す。参加していないワークスペースのものは、存在を明かさず404にする。
export const findMyRoadmap = async (db: Db, actorId: string, roadmapId: string) => {
  assertIds(roadmapId);
  const [row] = await db
    .select({ roadmap: roadmaps, workspaceName: workspaces.name, role: memberships.role })
    .from(roadmaps)
    .innerJoin(workspaces, eq(workspaces.id, roadmaps.workspaceId))
    .innerJoin(
      memberships,
      and(eq(memberships.workspaceId, roadmaps.workspaceId), eq(memberships.userId, actorId)),
    )
    .where(eq(roadmaps.id, roadmapId));
  if (!row) throw notFound();
  return row;
};

export const createRoadmap = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  projectId: string,
  body: unknown,
) => {
  assertIds(workspaceId, projectId);
  await requirePermission(db, workspaceId, actorId, "edit");
  await requireProject(db, workspaceId, projectId);
  const input = parseInput(CreateRoadmapBody, body);
  checkPeriod(input);
  const now = nowIso();
  const [created] = await db
    .insert(roadmaps)
    .values({
      id: uuidv7(),
      projectId,
      workspaceId,
      name: trimmedName(input.name),
      description: input.description ?? null,
      startDate: input.startDate ?? null,
      dueDate: input.dueDate ?? null,
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return created;
};

export const getRoadmap = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  roadmapId: string,
) => {
  assertIds(workspaceId, roadmapId);
  await requireMember(db, workspaceId, actorId);
  const roadmap = await findRoadmap(db, workspaceId, roadmapId);
  if (!roadmap) throw notFound();
  return roadmap;
};

// タスクとラベルを写した新しいロードマップを、同じプロジェクトに作る。
export const duplicateRoadmap = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  roadmapId: string,
  body: unknown,
) => {
  assertIds(workspaceId, roadmapId);
  await requirePermission(db, workspaceId, actorId, "edit");
  const source = await getRoadmap(db, actorId, workspaceId, roadmapId);
  const name = trimmedName(parseInput(DuplicateRoadmapBody, body).name);

  // 並び順キーは列（status）ごとに採番されるため、全件をtodoに集めると重複する。
  // マップと同じ全体の順（sortOrder, id）で振り直す。
  const originals = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.roadmapId, roadmapId), eq(tasks.workspaceId, workspaceId)))
    .orderBy(asc(tasks.sortOrder), asc(tasks.id));
  const keys = generateNKeysBetween(null, null, originals.length);
  // D1の束縛パラメータは1文に100個までなので、対応表はJSONの1つの値で渡す。
  const copies = JSON.stringify(
    originals.map(({ id }, index) => ({ from: id, to: uuidv7(), key: keys[index] })),
  );
  const copyTable = sql`json_each(${copies}) as copy`;
  const field = (name: "from" | "to" | "key") =>
    sql<string>`copy.value ->> ${sql.raw(`'${name}'`)}`;

  const now = nowIso();
  const id = uuidv7();
  // batchは1つのトランザクションなので、途中で失敗すると何も残らない。
  const [[created]] = await db.batch([
    db
      .insert(roadmaps)
      .values({
        id,
        projectId: source.projectId,
        workspaceId,
        name,
        description: source.description,
        createdBy: actorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning(),
    db.insert(tasks).select(
      db
        .select({
          id: field("to").as("id"),
          roadmapId: sql<string>`${id}`.as("roadmap_id"),
          workspaceId: tasks.workspaceId,
          title: tasks.title,
          description: tasks.description,
          status: sql<"todo">`'todo'`.as("status"),
          priority: tasks.priority,
          assigneeId: sql<null>`null`.as("assignee_id"),
          startDate: sql<null>`null`.as("start_date"),
          dueDate: sql<null>`null`.as("due_date"),
          sortOrder: field("key").as("sort_order"),
          createdBy: sql<string>`${actorId}`.as("created_by"),
          createdAt: sql<string>`${now}`.as("created_at"),
          updatedAt: sql<string>`${now}`.as("updated_at"),
          version: sql<number>`1`.as("version"),
        })
        .from(tasks)
        .innerJoin(copyTable, eq(tasks.id, field("from"))),
    ),
    db.insert(taskLabels).select(
      db
        .select({
          taskId: field("to").as("task_id"),
          labelId: taskLabels.labelId,
          workspaceId: taskLabels.workspaceId,
        })
        .from(taskLabels)
        .innerJoin(copyTable, eq(taskLabels.taskId, field("from"))),
    ),
  ]);
  return created;
};

export const updateRoadmap = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  roadmapId: string,
  body: unknown,
) => {
  assertIds(workspaceId, roadmapId);
  await requirePermission(db, workspaceId, actorId, "edit");
  const input = parseInput(UpdateRoadmapBody, body);
  const current = await findRoadmap(db, workspaceId, roadmapId);
  if (!current) throw notFound();
  checkPeriod({
    startDate: input.startDate === undefined ? current.startDate : input.startDate,
    dueDate: input.dueDate === undefined ? current.dueDate : input.dueDate,
  });

  // versionの照合と更新を1文で行い、他のユーザーの更新を上書きしない。
  const [updated] = await db
    .update(roadmaps)
    .set({
      ...(input.name !== undefined && { name: trimmedName(input.name) }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.startDate !== undefined && { startDate: input.startDate }),
      ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
      ...(input.archived !== undefined && {
        archivedAt: archivedAtFor(input.archived, roadmaps.archivedAt),
      }),
      updatedAt: nowIso(),
      version: sql`${roadmaps.version} + 1`,
    })
    .where(
      and(
        eq(roadmaps.id, roadmapId),
        eq(roadmaps.workspaceId, workspaceId),
        eq(roadmaps.version, input.version),
      ),
    )
    .returning();
  if (updated) return updated;

  if (!(await findRoadmap(db, workspaceId, roadmapId))) throw notFound();
  throw versionConflict();
};
