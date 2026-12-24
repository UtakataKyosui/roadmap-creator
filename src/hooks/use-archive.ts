import { useQueryClient } from "@tanstack/react-query";
import { useRouteContext, useRouter } from "@tanstack/react-router";
import { canManageInvitations } from "@roadmapper/domain/invitation";
import { cacheProjectName, cacheRoadmap, invalidateRoadmaps } from "@/api/cache";
import {
  getListProjectsQueryKey,
  useUpdateProject,
} from "@/api/generated/endpoints/projects/projects";
import { useUpdateRoadmap } from "@/api/generated/endpoints/roadmaps/roadmaps";
import { useListWorkspaceMembers } from "@/api/generated/endpoints/workspaces/workspaces";

// アーカイブと復元はversionを付けたPATCHで行う。失敗しても一覧を取り直し、次の操作では最新のversionを使う。
// 操作した行は一覧から消えるため、後処理はmutateの引数ではなくフックに渡す。
export const useArchiveProject = (workspaceId: string) => {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useUpdateProject({
    mutation: {
      onSuccess: async (response) => {
        await cacheProjectName(queryClient, response.data);
        void router.invalidate();
      },
      onError: () =>
        queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey(workspaceId) }),
    },
  });
};

export const useArchiveRoadmap = (workspaceId: string, projectId: string) => {
  const queryClient = useQueryClient();
  return useUpdateRoadmap({
    mutation: {
      onSuccess: (response) => cacheRoadmap(queryClient, response.data),
      onError: (_error, { roadmapId }) =>
        invalidateRoadmaps(queryClient, workspaceId, projectId, roadmapId),
    },
  });
};

// プロジェクトをアーカイブ・復元できるのはowner/adminだけ（招待の管理と同じ）。
export const useCanArchiveProject = (workspaceId: string) => {
  const { user } = useRouteContext({ from: "__root__" });
  const members = useListWorkspaceMembers(workspaceId);
  return canManageInvitations(
    members.data?.data.find((member) => member.user.id === user?.id)?.role,
  );
};
