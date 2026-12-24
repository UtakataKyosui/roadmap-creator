import type { MembershipRole } from "@roadmapper/api-contract/models";

// 役割ごとに許す操作。サーバーの認可（src/server/access.ts）と画面の出し分けが同じ表を使う。
// 表の内容はdocs/backend.mdにも記載する。
const PERMITTED = {
  // 閲覧。
  view: ["owner", "admin", "member", "viewer"],
  // ロードマップ・タスク・ラベル・学習メモの作成、変更、削除。
  edit: ["owner", "admin", "member"],
  // 名称の変更、プロジェクトの作成・変更、招待とメンバーの管理。
  manage: ["owner", "admin"],
  // ワークスペースの削除。
  own: ["owner"],
} as const satisfies Record<string, readonly MembershipRole[]>;

export type Permission = keyof typeof PERMITTED;

export const can = (role: MembershipRole | undefined, permission: Permission) =>
  !!role && (PERMITTED[permission] as readonly MembershipRole[]).includes(role);

export const rolesWith = (permission: Permission): readonly MembershipRole[] =>
  PERMITTED[permission];

export const MEMBERSHIP_ROLES = PERMITTED.view;

const belowManager = (role: MembershipRole) => !can(role, "manage");

// 役割を変更するときに選べる役割（現在の役割を含む）。変更できなければ空。
// 最後のownerの降格は、この表とは別に拒否する。
export const assignableRoles = (
  actor: MembershipRole | undefined,
  target: MembershipRole,
  isSelf: boolean,
): readonly MembershipRole[] => {
  // 自分の役割の変更は、ownerの降格だけ。ownerは全員を変更できるので、同じ条件になる。
  if (actor === "owner") return MEMBERSHIP_ROLES;
  if (actor === "admin" && !isSelf && belowManager(target)) {
    return MEMBERSHIP_ROLES.filter(belowManager);
  }
  return [];
};

// 削除（自分を指定すると退会）できるか。最後のownerは、この表とは別に拒否する。
export const canRemoveMember = (
  actor: MembershipRole | undefined,
  target: MembershipRole,
  isSelf: boolean,
) => isSelf || actor === "owner" || (actor === "admin" && belowManager(target));
