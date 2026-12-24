import { createFileRoute, notFound } from "@tanstack/react-router";
import { getListWorkspacesQueryOptions } from "@/api/generated/endpoints/workspaces/workspaces";
import { getGetMeQueryOptions } from "@/api/generated/endpoints/me/me";
import { getGetNotificationSettingsQueryOptions } from "@/api/generated/endpoints/notifications/notifications";
import { getListProjectsQueryOptions } from "@/api/generated/endpoints/projects/projects";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { parseMembersSearch, pickReturnProject } from "@roadmapper/domain/members-search";
import { isUuid } from "@roadmapper/domain/ids";

// プロフィール・通知設定と、ワークスペースの基本情報の確認・編集。
export const Route = createFileRoute("/w/$workspaceId/settings")({
  // 検索条件は、メンバー画面と同じく戻り先のプロジェクトだけ。
  validateSearch: parseMembersSearch,
  loaderDeps: ({ search }) => ({ projectId: search.projectId }),
  loader: async ({ context: { queryClient }, params, deps }) => {
    if (!isUuid(params.workspaceId)) throw notFound();
    const workspaces = await queryClient.ensureQueryData(getListWorkspacesQueryOptions());
    const workspace =
      workspaces.status === 200
        ? workspaces.data.find((w) => w.id === params.workspaceId)
        : undefined;
    if (!workspace) throw notFound();
    // プロフィールの取得に失敗しても、画面側でエラー表示と再試行を出す。
    const [projects] = await Promise.all([
      queryClient.ensureQueryData(getListProjectsQueryOptions(workspace.id)).catch(() => undefined),
      queryClient.prefetchQuery(getGetMeQueryOptions()),
      queryClient.prefetchQuery(getGetNotificationSettingsQueryOptions()),
    ]);
    const project =
      projects?.status === 200 ? pickReturnProject(projects.data, deps.projectId) : undefined;
    return { workspace, project };
  },
  head: () => ({ meta: [{ title: "設定 | Roadmap Studio" }] }),
  component: SettingsRoute,
});

function SettingsRoute() {
  const { workspace, project } = Route.useLoaderData();
  const { user } = Route.useRouteContext();
  return (
    <SettingsPage
      // 別のワークスペースの設定へ移ったら、編集中の入力を持ち越さない。
      key={workspace.id}
      workspace={workspace}
      project={project}
      currentUserId={user!.id}
    />
  );
}
