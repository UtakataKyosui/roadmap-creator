import type { QueryClient } from "@tanstack/react-query";
import type {
  Label,
  Member,
  Project,
  Roadmap,
  User,
  Workspace,
} from "@roadmapper/api-contract/models";
import { getGetMeQueryKey, type getMeResponseSuccess } from "./generated/endpoints/me/me";
import {
  getListProjectsQueryKey,
  type listProjectsResponseSuccess,
} from "./generated/endpoints/projects/projects";
import {
  getListLabelsQueryKey,
  type listLabelsResponseSuccess,
} from "./generated/endpoints/labels/labels";
import { getListCommentsQueryKey } from "./generated/endpoints/comments/comments";
import {
  getGetRoadmapQueryKey,
  getListRoadmapsQueryKey,
  type getRoadmapResponseSuccess,
  type listRoadmapsResponseSuccess,
} from "./generated/endpoints/roadmaps/roadmaps";
import { getListNotificationsQueryKey } from "./generated/endpoints/notifications/notifications";
import { getListMyTasksQueryKey } from "./generated/endpoints/my-tasks/my-tasks";
import { getGetTaskQueryKey, getListTasksQueryKey } from "./generated/endpoints/tasks/tasks";
import {
  getListWorkspacesQueryKey,
  type listWorkspacesResponseSuccess,
} from "./generated/endpoints/workspaces/workspaces";

export const cacheWorkspaceName = async (queryClient: QueryClient, workspace: Workspace) => {
  const key = getListWorkspacesQueryKey();
  await queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<listWorkspacesResponseSuccess>(key, (current) =>
    current
      ? {
          ...current,
          data: current.data
            .map((item) => (item.id === workspace.id ? workspace : item))
            .sort((a, b) => a.name.localeCompare(b.name)),
        }
      : current,
  );
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: key }),
    queryClient.invalidateQueries({ queryKey: getListMyTasksQueryKey() }),
  ]);
};

export const cacheProjectName = async (queryClient: QueryClient, project: Project) => {
  const key = getListProjectsQueryKey(project.workspaceId);
  await queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<listProjectsResponseSuccess>(key, (current) =>
    current
      ? { ...current, data: current.data.map((item) => (item.id === project.id ? project : item)) }
      : current,
  );
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: key }),
    queryClient.invalidateQueries({ queryKey: getListMyTasksQueryKey() }),
  ]);
};

export const sessionQueryKey = ["session"] as const;

// 表示名の変更の後に呼ぶ。ヘッダー（セッション）、プロフィール、全ワークスペースのメンバー一覧を
// 先に書き換える。担当者やメモの投稿者の名前は、メンバー一覧から引いている。
export const cacheProfile = async (queryClient: QueryClient, user: User) => {
  const meKey = getGetMeQueryKey();
  const members = {
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
      /^\/api\/workspaces\/[^/]+\/members$/.test(String(queryKey[0])),
  };
  await Promise.all([
    queryClient.cancelQueries({ queryKey: meKey }),
    queryClient.cancelQueries(members),
  ]);
  queryClient.setQueryData<getMeResponseSuccess>(meKey, (current) =>
    current ? { ...current, data: user } : current,
  );
  queryClient.setQueryData<{ name: string } | null>(sessionQueryKey, (current) =>
    current ? { ...current, name: user.name } : current,
  );
  queryClient.setQueriesData<{ data: Member[] }>(members, (current) =>
    current
      ? {
          ...current,
          data: current.data.map((item) => (item.user.id === user.id ? { ...item, user } : item)),
        }
      : current,
  );
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: meKey }),
    queryClient.invalidateQueries(members),
  ]);
};

export const removeWorkspaceCache = async (queryClient: QueryClient, workspaceId: string) => {
  const scoped = {
    predicate: (query: { queryKey: readonly unknown[] }) =>
      typeof query.queryKey[0] === "string" &&
      query.queryKey[0].startsWith(`/api/workspaces/${workspaceId}`),
  };
  await Promise.all([
    queryClient.cancelQueries(scoped),
    queryClient.cancelQueries({ queryKey: getListWorkspacesQueryKey() }),
    queryClient.cancelQueries({ queryKey: getListMyTasksQueryKey() }),
  ]);
  queryClient.removeQueries(scoped);
  queryClient.setQueryData<listWorkspacesResponseSuccess>(getListWorkspacesQueryKey(), (current) =>
    current
      ? { ...current, data: current.data.filter((workspace) => workspace.id !== workspaceId) }
      : current,
  );
  queryClient.removeQueries({ queryKey: getListMyTasksQueryKey(), type: "inactive" });
  await Promise.all([
    // 所属を失ったワークスペースの通知は返らないため、未読数も取り直す。
    queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() }),
    queryClient.invalidateQueries({ queryKey: getListWorkspacesQueryKey() }),
    queryClient.invalidateQueries({ queryKey: getListMyTasksQueryKey() }),
  ]);
};

// メンバーの役割変更・削除の後に呼ぶ。自分の役割、担当者の一覧、招待、タスクの担当、マイタスクが変わる。
export const invalidateMembers = (queryClient: QueryClient, workspaceId: string) =>
  Promise.all([
    queryClient.invalidateQueries({
      predicate: ({ queryKey }) =>
        String(queryKey[0]).startsWith(`/api/workspaces/${workspaceId}/`),
    }),
    queryClient.invalidateQueries({ queryKey: getListMyTasksQueryKey() }),
  ]);

// QueryKeyは生成された getXxxQueryKey を使う。URLにworkspaceIdとroadmapIdが入るため、
// 引数を省いたキーは同じロードマップの全フィルタ・全ページに前方一致する。

export const invalidateRoadmapList = (
  queryClient: QueryClient,
  workspaceId: string,
  projectId: string,
) =>
  queryClient.invalidateQueries({
    queryKey: getListRoadmapsQueryKey(workspaceId, projectId),
  });

// ロードマップの作成・名称変更の後に呼ぶ。マイタスクのロードマップ名も更新する。
export const invalidateRoadmaps = (
  queryClient: QueryClient,
  workspaceId: string,
  projectId: string,
  roadmapId?: string,
) =>
  Promise.all([
    invalidateRoadmapList(queryClient, workspaceId, projectId),
    queryClient.invalidateQueries({ queryKey: getListMyTasksQueryKey() }),
    roadmapId
      ? queryClient.invalidateQueries({ queryKey: getGetRoadmapQueryKey(workspaceId, roadmapId) })
      : undefined,
  ]);

// アーカイブ・復元の後に呼ぶ。再取得に失敗しても、次の操作で新しいversionを使う。
export const cacheRoadmap = async (queryClient: QueryClient, roadmap: Roadmap) => {
  const { workspaceId, projectId, id } = roadmap;
  const listKey = getListRoadmapsQueryKey(workspaceId, projectId);
  const detailKey = getGetRoadmapQueryKey(workspaceId, id);
  await Promise.all([
    queryClient.cancelQueries({ queryKey: listKey }),
    queryClient.cancelQueries({ queryKey: detailKey }),
  ]);
  queryClient.setQueryData<listRoadmapsResponseSuccess>(listKey, (current) =>
    current
      ? { ...current, data: current.data.map((item) => (item.id === id ? roadmap : item)) }
      : current,
  );
  queryClient.setQueryData<getRoadmapResponseSuccess>(detailKey, (current) =>
    current ? { ...current, data: roadmap } : current,
  );
  await invalidateRoadmaps(queryClient, workspaceId, projectId, id);
};

// タスクの作成・更新・移動・削除の後に呼ぶ。一覧（ボード・タイムライン）と詳細に加え、
// 担当者・ステータスの変更がマイタスクにも反映されるよう、マイタスクを更新する。
export const invalidateTasks = (
  queryClient: QueryClient,
  workspaceId: string,
  roadmapId: string,
  taskId?: string,
) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: getListTasksQueryKey(workspaceId, roadmapId) }),
    queryClient.invalidateQueries({ queryKey: getListMyTasksQueryKey() }),
    taskId
      ? queryClient.invalidateQueries({
          queryKey: getGetTaskQueryKey(workspaceId, roadmapId, taskId),
        })
      : undefined,
  ]);

// 学習メモの投稿・削除の後に呼ぶ。カードに出す件数も更新する。
export const invalidateComments = (
  queryClient: QueryClient,
  workspaceId: string,
  roadmapId: string,
  taskId: string,
) =>
  Promise.all([
    queryClient.invalidateQueries({
      queryKey: getListCommentsQueryKey(workspaceId, roadmapId, taskId),
    }),
    invalidateTasks(queryClient, workspaceId, roadmapId, taskId),
  ]);

// ラベルの作成・変更・削除の後に呼ぶ。カードの名前と色は、ラベルの一覧から引く。
// 削除はタスクとの紐づけも消すため、Workspaceのタスクも取り直す。
export const invalidateLabels = (
  queryClient: QueryClient,
  workspaceId: string,
  { deleted = false } = {},
) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: getListLabelsQueryKey(workspaceId) }),
    deleted
      ? queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            String(queryKey[0]).startsWith(`/api/workspaces/${workspaceId}/roadmaps/`),
        })
      : undefined,
  ]);

// ラベルの作成・変更の応答を先に一覧へ反映する。再取得に失敗しても、選択肢と変更の判定に含める。
export const cacheLabel = async (queryClient: QueryClient, workspaceId: string, label: Label) => {
  const key = getListLabelsQueryKey(workspaceId);
  await queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<listLabelsResponseSuccess>(key, (current) =>
    current
      ? {
          ...current,
          data: current.data.some((item) => item.id === label.id)
            ? current.data.map((item) => (item.id === label.id ? label : item))
            : [...current.data, label],
        }
      : current,
  );
  await invalidateLabels(queryClient, workspaceId);
};

// 削除したラベルを先に一覧から除く。再取得に失敗しても、選択肢や管理の行に残さない。
export const removeCachedLabel = async (
  queryClient: QueryClient,
  workspaceId: string,
  labelId: string,
) => {
  const key = getListLabelsQueryKey(workspaceId);
  await queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<listLabelsResponseSuccess>(key, (current) =>
    current ? { ...current, data: current.data.filter((item) => item.id !== labelId) } : current,
  );
};

// ログアウト時に呼ぶ。別ユーザーのキャッシュを残さない。
export const clearUserCache = (queryClient: QueryClient) => queryClient.clear();
