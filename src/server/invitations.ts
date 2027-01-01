import { type SQL, and, desc, eq, exists, inArray, sql } from "drizzle-orm";
import { authUsers, invitations, memberships, users, workspaces } from "../../db/schema";
import { CreateInvitationBody } from "@roadmapper/api-contract/zod/invitations/invitations.zod";
import { rolesWith } from "@roadmapper/domain/permissions";
import { assertIds, requirePermission } from "./access";
import type { Db } from "./db";
import { emailNotVerified, forbidden, notFound, parseInput, validationFailed } from "./errors";
import { nowIso, uuidv7 } from "./ids";
import { reserveInvitationMail } from "./invitation-mail-limit";
import { emailMailer, logMailFailure, type Mailer } from "./mailer";

export const INVITATION_EXPIRY_DAYS = 7;

type Deps = { mailer?: Mailer; now?: Date };
type InvitationRow = typeof invitations.$inferSelect;
type Status = "pending" | "accepted" | "revoked" | "expired";

const statusOf = (row: InvitationRow, now: Date): Status => {
  if (row.acceptedAt) return "accepted";
  if (row.revokedAt) return "revoked";
  return row.expiresAt <= now.toISOString() ? "expired" : "pending";
};

const toInvitation = (row: InvitationRow, now: Date) => ({
  id: row.id,
  workspaceId: row.workspaceId,
  email: row.email,
  role: row.role,
  status: statusOf(row, now),
  expiresAt: row.expiresAt,
  invitedBy: row.invitedBy,
  createdAt: row.createdAt,
  acceptedAt: row.acceptedAt,
});

const newToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
};

const hashToken = async (token: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
};

const inviteUrlFor = (token: string) => `/invitations/${token}`;
const expiryFrom = (now: Date) =>
  new Date(now.getTime() + INVITATION_EXPIRY_DAYS * 86_400_000).toISOString();

const reason = (path: string, message: string) => validationFailed([{ path, message }]);

// 受諾も取消もされていない招待。読み取りから更新までに状態が変わりうるため、更新の条件にも使う。
const unsettled = sql`${invitations.acceptedAt} is null and ${invitations.revokedAt} is null`;

// 確認の後に降格・削除されても招待を出せないよう、書き込みの文に付ける条件。
const actorMembership = (workspaceId: string, actorId: string) =>
  and(
    eq(memberships.workspaceId, workspaceId),
    eq(memberships.userId, actorId),
    inArray(memberships.role, rolesWith("manage")),
  );

const stillManages = (db: Db, workspaceId: string, actorId: string) =>
  exists(
    db
      .select({ one: sql`1` })
      .from(memberships)
      .where(actorMembership(workspaceId, actorId)),
  );

// insert ... select に渡すため、値を列の名前を付けた式にする。
const asColumns = <T extends Record<string, unknown>>(row: T) =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [key, sql`${value}`.as(key)])) as {
    [K in keyof T]: SQL.Aliased<T[K]>;
  };

const findInvitation = async (db: Db, workspaceId: string, invitationId: string) => {
  const [row] = await db
    .select()
    .from(invitations)
    .where(and(eq(invitations.id, invitationId), eq(invitations.workspaceId, workspaceId)));
  if (!row) throw notFound();
  return row;
};

const sendMail = async (
  db: Db,
  mailer: Mailer,
  actorId: string,
  workspaceId: string,
  email: string,
  token: string,
  now: Date,
) => {
  try {
    if (!(await reserveInvitationMail(db, actorId, email, now))) {
      console.warn("招待メールの送信数が上限に達したため、送信しませんでした");
      return false;
    }
    const [workspace] = await db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    const [inviter] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, actorId));
    const sent = await mailer.sendInvitation({
      to: email,
      workspaceName: workspace?.name ?? "",
      invitedByName: inviter?.name ?? "",
      invitePath: inviteUrlFor(token),
      expiryDays: INVITATION_EXPIRY_DAYS,
    });
    return sent !== false;
  } catch (error) {
    // 送信に失敗しても招待は有効。inviteUrlを共有して受諾できる。
    logMailFailure(error);
    return false;
  }
};

export const listInvitations = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  { now = new Date() }: Deps = {},
) => {
  assertIds(workspaceId);
  await requirePermission(db, workspaceId, actorId, "manage");
  const rows = await db
    .select()
    .from(invitations)
    .where(eq(invitations.workspaceId, workspaceId))
    .orderBy(desc(invitations.createdAt), desc(invitations.id));
  return rows.map((row) => toInvitation(row, now));
};

export const createInvitation = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  body: unknown,
  { mailer = emailMailer, now = new Date() }: Deps = {},
) => {
  assertIds(workspaceId);
  await requirePermission(db, workspaceId, actorId, "manage");
  // 前後の空白は、検証の前に取り除く。
  const trimmed =
    typeof body === "object" && body !== null && "email" in body && typeof body.email === "string"
      ? { ...body, email: body.email.trim() }
      : body;
  const input = parseInput(CreateInvitationBody, trimmed);
  const email = input.email.toLowerCase();

  const [member] = await db
    .select({ id: memberships.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.workspaceId, workspaceId), sql`lower(${users.email}) = ${email}`));
  if (member) throw reason("/email", "このメールアドレスのユーザーは既にメンバーです");

  const [pending] = await db
    .select()
    .from(invitations)
    .where(and(eq(invitations.workspaceId, workspaceId), eq(invitations.email, email), unsettled));
  if (pending && statusOf(pending, now) === "pending") {
    throw reason("/email", "既に招待中です。再送する場合は一覧から再送してください");
  }

  const token = newToken();
  const timestamp = nowIso();
  const row = {
    id: uuidv7(),
    workspaceId,
    email,
    role: input.role ?? ("member" as const),
    tokenHash: await hashToken(token),
    invitedBy: actorId,
    expiresAt: expiryFrom(now),
    acceptedAt: null,
    acceptedBy: null,
    revokedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  try {
    // 期限切れの招待が残っていれば取り消し、新しい招待に置き換える。
    const [, inserted] = await db.batch([
      db
        .update(invitations)
        .set({ revokedAt: timestamp, updatedAt: timestamp })
        .where(
          and(
            stillManages(db, workspaceId, actorId),
            pending ? eq(invitations.id, pending.id) : sql`0`,
            sql`${invitations.expiresAt} <= ${now.toISOString()}`,
            unsettled,
          ),
        ),
      // 値はすべてrowのもの。招待する人が今も管理できるときだけ、1行を追加する。
      db
        .insert(invitations)
        .select(
          db.select(asColumns(row)).from(memberships).where(actorMembership(workspaceId, actorId)),
        )
        .returning({ id: invitations.id }),
    ]);
    if (!inserted.length) throw forbidden();
  } catch (error) {
    // 同時に同じメールアドレスへ招待された場合は、部分一意インデックスが拒否する。
    if (String(error).includes("UNIQUE")) {
      throw reason("/email", "既に招待中です。再送する場合は一覧から再送してください");
    }
    throw error;
  }

  const emailSent = await sendMail(db, mailer, actorId, workspaceId, email, token, now);
  return { invitation: toInvitation(row, now), inviteUrl: inviteUrlFor(token), emailSent };
};

export const resendInvitation = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  invitationId: string,
  { mailer = emailMailer, now = new Date() }: Deps = {},
) => {
  assertIds(workspaceId, invitationId);
  await requirePermission(db, workspaceId, actorId, "manage");
  const row = await findInvitation(db, workspaceId, invitationId);
  const status = statusOf(row, now);
  if (status === "accepted") throw reason("", "既に受諾されている招待は再送できません");
  if (status === "revoked") throw reason("", "取り消された招待は再送できません");

  const token = newToken();
  const updated = {
    tokenHash: await hashToken(token),
    expiresAt: expiryFrom(now),
    updatedAt: nowIso(),
  };
  const applied = await db
    .update(invitations)
    .set(updated)
    .where(and(eq(invitations.id, row.id), unsettled, stillManages(db, workspaceId, actorId)))
    .returning({ id: invitations.id });
  if (!applied.length) {
    await requirePermission(db, workspaceId, actorId, "manage");
    const current = await findInvitation(db, workspaceId, invitationId);
    throw reason(
      "",
      current.acceptedAt
        ? "既に受諾されている招待は再送できません"
        : "取り消された招待は再送できません",
    );
  }

  const emailSent = await sendMail(db, mailer, actorId, workspaceId, row.email, token, now);
  return {
    invitation: toInvitation({ ...row, ...updated }, now),
    inviteUrl: inviteUrlFor(token),
    emailSent,
  };
};

export const revokeInvitation = async (
  db: Db,
  actorId: string,
  workspaceId: string,
  invitationId: string,
  { now = new Date() }: Deps = {},
) => {
  assertIds(workspaceId, invitationId);
  await requirePermission(db, workspaceId, actorId, "manage");
  const row = await findInvitation(db, workspaceId, invitationId);
  const status = statusOf(row, now);
  if (status === "revoked") return;
  if (status === "accepted") throw reason("", "受諾済みの招待は取り消せません");
  if (status === "expired") throw reason("", "有効期限が切れた招待は取り消せません");
  const timestamp = nowIso();
  const applied = await db
    .update(invitations)
    .set({ revokedAt: timestamp, updatedAt: timestamp })
    .where(and(eq(invitations.id, row.id), unsettled))
    .returning({ id: invitations.id });
  if (applied.length) return;
  // 先に取り消されていれば成功（冪等）。受諾されていれば取り消せない。
  const current = await findInvitation(db, workspaceId, invitationId);
  if (current.acceptedAt) throw reason("", "受諾済みの招待は取り消せません");
};

const findByToken = async (db: Db, token: string) => {
  const [row] = await db
    .select()
    .from(invitations)
    .where(eq(invitations.tokenHash, await hashToken(token)));
  if (!row) throw notFound();
  return row;
};

// verifiedは、Googleがメールアドレスを確認していなければfalse。
// 認証ユーザーの行がないのは、認証を設定していない開発用ユーザーだけなので、確認済みとして扱う。
const actorIdentity = async (db: Db, actorId: string) => {
  const [user] = await db
    .select({ email: users.email, verified: authUsers.emailVerified })
    .from(users)
    .leftJoin(authUsers, eq(authUsers.id, users.id))
    .where(eq(users.id, actorId));
  return { email: user?.email.toLowerCase(), verified: user?.verified !== false };
};

const isMember = async (db: Db, workspaceId: string, userId: string) => {
  const [member] = await db
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)));
  return !!member;
};

export const getInvitationPreview = async (
  db: Db,
  actorId: string,
  token: string,
  { now = new Date() }: Deps = {},
) => {
  const row = await findByToken(db, token);
  const [workspace] = await db
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, row.workspaceId));
  return {
    isMember: await isMember(db, row.workspaceId, actorId),
    workspaceName: workspace?.name ?? "",
    status: statusOf(row, now),
    expiresAt: row.expiresAt,
    emailMatches: (await actorIdentity(db, actorId)).email === row.email,
  };
};

export const acceptInvitation = async (
  db: Db,
  actorId: string,
  token: string,
  { now = new Date() }: Deps = {},
) => {
  const row = await findByToken(db, token);
  const status = statusOf(row, now);

  // 招待先本人であることを、受諾済みの再受諾も含めて確認する。
  const actor = await actorIdentity(db, actorId);
  if (actor.email !== row.email) throw forbidden();
  if (!actor.verified) throw emailNotVerified();

  if (status === "accepted") {
    // 受諾の後に削除・退会していれば、同じ招待では戻れない。
    if (row.acceptedBy === actorId && (await isMember(db, row.workspaceId, actorId))) {
      return { workspaceId: row.workspaceId, alreadyMember: true };
    }
    throw reason("", "この招待は既に使われています");
  }
  if (status === "revoked") throw reason("", "この招待は取り消されました");
  if (status === "expired") throw reason("", "この招待は有効期限が切れています");

  const timestamp = nowIso();
  // batch内の両文で同じ有効性を検証する。取消・再送された招待ではMembershipも作らない。
  const claimable = and(
    eq(invitations.id, row.id),
    eq(invitations.tokenHash, row.tokenHash),
    unsettled,
    sql`${invitations.expiresAt} > ${now.toISOString()}`,
  );
  const [, claimed] = await db.batch([
    db
      .insert(memberships)
      .select(
        db
          .select({
            id: sql<string>`${uuidv7()}`.as("id"),
            workspaceId: invitations.workspaceId,
            userId: sql<string>`${actorId}`.as("user_id"),
            role: invitations.role,
            createdAt: sql<string>`${timestamp}`.as("created_at"),
            updatedAt: sql<string>`${timestamp}`.as("updated_at"),
          })
          .from(invitations)
          .where(claimable),
      )
      .onConflictDoNothing(),
    db
      .update(invitations)
      .set({ acceptedAt: timestamp, acceptedBy: actorId, updatedAt: timestamp })
      .where(claimable)
      .returning({ id: invitations.id }),
  ]);
  if (!claimed.length) {
    const current = await findByToken(db, token);
    if (current.acceptedBy === actorId) {
      return { workspaceId: row.workspaceId, alreadyMember: true };
    }
    throw reason("", "招待が更新または取り消されました。招待URLを確認してください");
  }
  return { workspaceId: row.workspaceId, alreadyMember: false };
};
