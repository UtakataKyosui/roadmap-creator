import { useRouteContext } from "@tanstack/react-router";
import { useListWorkspaceMembers } from "@/api/generated/endpoints/workspaces/workspaces";
import { can, type Permission } from "@roadmapper/domain/permissions";

// ログイン中の利用者の、Workspaceでの役割。一覧を取得するまではundefined。
export const useMyRole = (workspaceId: string) => {
  const { user } = useRouteContext({ from: "__root__" });
  const members = useListWorkspaceMembers(workspaceId);
  return members.data?.data.find((member) => member.user.id === user?.id)?.role;
};

export const useCan = (workspaceId: string, permission: Permission) =>
  can(useMyRole(workspaceId), permission);

// 閲覧者には編集の操作を出さない。役割の取得前は隠さず、拒否はAPIに任せる。
export const useReadOnly = (workspaceId: string) => useMyRole(workspaceId) === "viewer";
