import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { cacheProjectName, cacheRoadmap, invalidateRoadmaps } from "@/api/cache";
import {
  getListProjectsQueryKey,
  useUpdateProject,
} from "@/api/generated/endpoints/projects/projects";
import { useUpdateRoadmap } from "@/api/generated/endpoints/roadmaps/roadmaps";
import { useCan } from "@/hooks/use-my-role";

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

// プロジェクトをアーカイブ・復元できるのはowner/adminだけ。
export const useCanArchiveProject = (workspaceId: string) => useCan(workspaceId, "manage");
