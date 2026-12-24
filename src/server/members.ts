import { type SQL, and, eq, exists, or, sql } from "drizzle-orm";
import { UpdateWorkspaceMemberBody } from "@roadmapper/api-contract/zod/workspaces/workspaces.zod";
import type { MembershipRole } from "@roadmapper/api-contract/models";
import { assignableRoles, can, canRemoveMember } from "@roadmapper/domain/permissions";
import { invitations, memberships, tasks, users } from "../../db/schema";
import { assertIds, requireMember, requirePermission } from "./access";
import type { Db } from "./db";
import { forbidden, notFound, parseInput, validationFailed, versionConflict } from "./errors";
import { nowIso } from "./ids";

const lastOwner = (message: string) => validationFailed([{ path: "", message }]);

const findMember = async (db: Db, workspaceId: string, userId: string) => {
  const [row] = await db
    .select({ role: memberships.role, user: users })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)));
  return row;
};

const ownerCount = (workspaceId: string) =>
  sql`(select count(*) from ${memberships} as owners where owners.workspace_id = ${workspaceId} and owners.role = 'owner')`;

// 確認（読み取り）の後に状態が変わっても誤らないよう、書き込みの文そのものに条件を付ける。
// 操作する人の役割が確認時のままで、対象が想定の役割のままで、ownerが1人は残るときだけ成り立つ。
const stillAllowed = (
  db: Db,
  workspaceId: string,
  actor: { id: string; role: MembershipRole },
  target: { id: string; role: MembershipRole },
  keepsOwner: boolean,
): SQL => {
  const has = (member: { id: string; role: MembershipRole }, extra?: SQL) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(memberships)
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.userId, member.id),
            eq(memberships.role, member.role),
            extra,
          ),
        ),
    );
  return and(
    has(actor),
    has(target, keepsOwner ? undefined : sql`${ownerCount(workspaceId)} > 1`),
  )!;
};

// 招待中の招待を取り消す。権限を失う人が、自分で出した招待から権限を取り戻せないようにする。
const revokePending = (db: Db, workspaceId: string, sentOrAddressed: SQL, when: SQL) => {
  const timestamp = nowIso();
  return db
    .update(invitations)
    .set({ revokedAt: timestamp, updatedAt: timestamp })
    .where(
      and(
        eq(invitations.workspaceId, workspaceId),
        sql`${invitations.acceptedAt} is null and ${invitations.revokedAt} is null`,
        sentOrAddressed,
        when,
      ),
    );
};

export const updateWorkspaceMember = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  userId: string,
  body: unknown,
) => {
  assertIds(workspaceId, userId);
  // 役割を変更できるのはowner/adminだけ。誰をどう変えられるかはassignableRolesで判定する。
  const actorRole = await requirePermission(db, workspaceId, actorId, "manage");
  const isSelf = actorId === userId;
  const input = parseInput(UpdateWorkspaceMemberBody, body);
  const member = await findMember(db, workspaceId, userId);
  if (!member) throw notFound();
  const allowed = assignableRoles(actorRole, member.role, isSelf);
  if (!allowed.includes(input.role)) throw forbidden();
  if (member.role !== input.currentRole) throw versionConflict();
  if (member.role === input.role) return member;

  const keepsOwner = member.role !== "owner";
  const condition = stillAllowed(
    db,
    workspaceId,
    { id: actorId, role: actorRole },
    { id: userId, role: member.role },
    keepsOwner,
  );
  const update = db
    .update(memberships)
    .set({ role: input.role, updatedAt: nowIso() })
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId), condition))
    .returning({ id: memberships.id });
  // batchは1つのトランザクション。招待の取消は役割が変わる前に、同じ条件で行う。
  const [, updated] = await db.batch([
    revokePending(
      db,
      workspaceId,
      eq(invitations.invitedBy, userId),
      can(input.role, "manage") ? sql`0` : condition,
    ),
    update,
  ]);
  if (updated.length === 0) {
    // 条件が成り立たなかった理由を、最新の状態から判定する。
    const latestActor = await requireMember(db, workspaceId, actorId);
    const latest = await findMember(db, workspaceId, userId);
    if (!latest) throw notFound();
    if (!assignableRoles(latestActor, latest.role, isSelf).includes(input.role)) throw forbidden();
    if (latest.role !== input.currentRole || latestActor !== actorRole) throw versionConflict();
    throw lastOwner("最後のオーナーは降格できません。先に別のメンバーをオーナーにしてください");
  }
  return { user: member.user, role: input.role };
};

// メンバーの削除。自分を指定すると退会。
export const removeWorkspaceMember = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  userId: string,
) => {
  assertIds(workspaceId, userId);
  const isSelf = actorId === userId;
  // 退会は役割によらずできる。他の人の削除はowner/adminだけ。
  const actorRole = await requirePermission(db, workspaceId, actorId, isSelf ? "view" : "manage");
  const member = await findMember(db, workspaceId, userId);
  if (!member) throw notFound();
  if (!canRemoveMember(actorRole, member.role, isSelf)) throw forbidden();

  const condition = stillAllowed(
    db,
    workspaceId,
    { id: actorId, role: actorRole },
    { id: userId, role: member.role },
    member.role !== "owner",
  );
  const timestamp = nowIso();
  // batchは1つのトランザクション。3文とも同じ条件なので、すべて適用されるか、何も変わらない。
  // 担当者は外部キーでメンバーに限るため、所属を消す前に未担当にする。versionも進め、
  // 編集中の画面が古い内容のまま保存しないようにする。
  const [, , deleted] = await db.batch([
    db
      .update(tasks)
      .set({ assigneeId: null, updatedAt: timestamp, version: sql`${tasks.version} + 1` })
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.assigneeId, userId), condition)),
    revokePending(
      db,
      workspaceId,
      or(
        eq(invitations.invitedBy, userId),
        eq(invitations.email, member.user.email.toLowerCase()),
      )!,
      condition,
    ),
    db
      .delete(memberships)
      .where(
        and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId), condition),
      )
      .returning({ id: memberships.id }),
  ]);
  if (deleted.length === 0) {
    const latestActor = await requireMember(db, workspaceId, actorId);
    const latest = await findMember(db, workspaceId, userId);
    if (!latest) throw notFound();
    if (!canRemoveMember(latestActor, latest.role, isSelf)) throw forbidden();
    if (latest.role !== member.role || latestActor !== actorRole) throw versionConflict();
    throw lastOwner(
      "最後のオーナーは削除・退会できません。先に別のメンバーをオーナーにしてください",
    );
  }
};
