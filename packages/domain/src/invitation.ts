import {
  CreateInvitationBody,
  createInvitationBodyEmailMax,
} from "@roadmapper/api-contract/zod/invitations/invitations.zod";
import type {
  InvitationRole,
  InvitationStatus,
  MembershipRole,
} from "@roadmapper/api-contract/models";
import { can } from "./permissions";

export const ROLE_LABEL: Record<MembershipRole, string> = {
  owner: "オーナー",
  admin: "管理者",
  member: "メンバー",
  viewer: "閲覧者",
};

// 役割ごとにできることの短い説明。詳しい対応はdocs/backend.md。
export const ROLE_DESCRIPTION: Record<MembershipRole, string> = {
  owner: "すべての操作。メンバー全員の役割変更と削除、ワークスペースの削除ができます。",
  admin:
    "編集に加えて、名称・プロジェクトの管理、招待、メンバーと閲覧者の役割変更・削除ができます。",
  member: "ロードマップ・タスク・ラベル・学習メモを作成・編集できます。",
  viewer: "閲覧だけができます。",
};

export const INVITATION_ROLES = [
  "member",
  "admin",
  "viewer",
] as const satisfies readonly InvitationRole[];

export const INVITATION_STATUS_LABEL: Record<InvitationStatus, string> = {
  pending: "招待中",
  accepted: "参加済み",
  revoked: "取消",
  expired: "期限切れ",
};

export const INVITATION_STATUS_TONE: Record<InvitationStatus, string> = {
  pending: "bg-indigo-tint text-indigo",
  accepted: "bg-teal-tint text-teal",
  revoked: "bg-surface-subtle text-subtle-foreground",
  expired: "bg-amber-tint text-amber",
};

// 招待の管理（招待・再送・取消）ができるのはowner/adminだけ。
export const canManageInvitations = (role: MembershipRole | undefined) => can(role, "manage");

// 招待URL（相対パス）を、共有できる絶対URLにする。
export const absoluteInviteUrl = (path: string, origin: string) => new URL(path, origin).toString();

// 招待先の入力の誤りを返す。問題がなければnull。
export const validateInviteEmail = (input: string) => {
  const email = input.trim();
  if (!email) return "メールアドレスを入力してください";
  if (email.length > createInvitationBodyEmailMax) {
    return `メールアドレスは${createInvitationBodyEmailMax}文字以内で入力してください`;
  }
  if (!CreateInvitationBody.shape.email.safeParse(email).success) {
    return "メールアドレスの形式が正しくありません（例：name@example.com）";
  }
  return null;
};
