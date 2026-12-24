import { and, eq } from "drizzle-orm";
import { memberships, projects, roadmaps, workspaces } from "../../db/schema";
import { can, type Permission } from "@roadmapper/domain/permissions";
import type { Db } from "./db";
import { forbidden, notFound } from "./errors";
import { isUuid } from "./ids";

// パスのIDがUUIDでなければ、該当する対象は存在し得ないので404にする。
export const assertIds = (...ids: string[]) => {
  if (!ids.every(isUuid)) throw notFound();
};

// Workspace内の操作の認可は、すべてここで判定する。書き込みはedit以上を指定する。
// Workspaceが存在しなければ404、存在してもメンバーでない、または役割の権限が足りなければ403。
export const requirePermission = async (
  db: Db,
  workspaceId: string,
  userId: string,
  permission: Permission,
) => {
  const [row] = await db
    .select({ role: memberships.role })
    .from(workspaces)
    .leftJoin(
      memberships,
      and(eq(memberships.workspaceId, workspaces.id), eq(memberships.userId, userId)),
    )
    .where(eq(workspaces.id, workspaceId));
  if (!row) throw notFound();
  if (!row.role || !can(row.role, permission)) throw forbidden();
  return row.role;
};

// 閲覧の認可。
export const requireMember = (db: Db, workspaceId: string, userId: string) =>
  requirePermission(db, workspaceId, userId, "view");

export const requireProject = async (db: Db, workspaceId: string, projectId: string) => {
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)));
  if (!row) throw notFound();
};

export const findRoadmap = async (db: Db, workspaceId: string, roadmapId: string) => {
  const [row] = await db
    .select()
    .from(roadmaps)
    .where(and(eq(roadmaps.id, roadmapId), eq(roadmaps.workspaceId, workspaceId)));
  return row;
};
