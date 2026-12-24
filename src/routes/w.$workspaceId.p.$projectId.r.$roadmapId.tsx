import {
  Link,
  Outlet,
  createFileRoute,
  getRouteApi,
  notFound,
  useRouterState,
} from "@tanstack/react-router";
import { getGetRoadmapQueryOptions } from "@/api/generated/endpoints/roadmaps/roadmaps";
import { ApiError } from "@/api/http";
import { AppShell } from "@/components/layout/AppShell";
import { ArchivedProjectNotice, ArchivedRoadmapNotice } from "@/components/roadmap/ArchivedNotices";
import { GoalOverview } from "@/components/roadmap/GoalOverview";
import { ReadOnlyNotice } from "@/components/state/ReadOnlyNotice";
import { useReadOnly } from "@/hooks/use-my-role";
import { useRoadmapTools } from "@/webmcp/use-roadmap-tools";
import { buildBreadcrumb, type View } from "@roadmapper/domain/breadcrumb";
import { isUuid } from "@roadmapper/domain/ids";

const projectRoute = getRouteApi("/w/$workspaceId/p/$projectId");

// ロードマップの階層。ボードとタイムラインが共有する枠と切り替えを持つ。
export const Route = createFileRoute("/w/$workspaceId/p/$projectId/r/$roadmapId")({
  loader: async ({ context: { queryClient }, params }) => {
    if (!isUuid(params.roadmapId)) throw notFound();
    try {
      const response = await queryClient.ensureQueryData(
        getGetRoadmapQueryOptions(params.workspaceId, params.roadmapId),
      );
      // 別のProjectのロードマップをこのURLで開かせない。
      if (response.status !== 200 || response.data.projectId !== params.projectId) throw notFound();
      return { roadmap: response.data };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) throw notFound();
      throw error;
    }
  },
  component: RoadmapLayout,
});

function RoadmapLayout() {
  const params = Route.useParams();
  const { roadmap } = Route.useLoaderData();
  const { workspace, project } = projectRoute.useLoaderData();
  const readOnly = useReadOnly(workspace.id);
  useRoadmapTools(params);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const view = useRouterState({
    select: (state): View =>
      state.location.pathname.endsWith("/map")
        ? "map"
        : state.location.pathname.endsWith("/timeline")
          ? "timeline"
          : "board",
  });
  const [workspaceName, projectName, roadmapName, viewName] = buildBreadcrumb({
    workspace: workspace.name,
    project: project.name,
    roadmap: roadmap.name,
    view,
  });

  return (
    <AppShell
      workspace={workspace}
      project={project}
      roadmap={roadmap}
      view={view}
      trail={[
        workspaceName,
        <Link
          key="project"
          to="/w/$workspaceId/p/$projectId"
          params={params}
          activeOptions={{ exact: true }}
          className="hover:text-foreground hover:underline"
        >
          {projectName}
        </Link>,
        roadmapName,
        viewName,
      ]}
    >
      {/* 画面を移ったら復元の結果を持ち越さない。 */}
      <div key={pathname} className="flex shrink-0 flex-col gap-2 px-(--gutter) pt-3 empty:hidden">
        <ArchivedProjectNotice project={project} />
        <ArchivedRoadmapNotice roadmap={roadmap} />
        {readOnly && <ReadOnlyNotice />}
      </div>
      <GoalOverview scope={params} name={roadmap.name} view={view} roadmap={roadmap} />
      <Outlet />
    </AppShell>
  );
}
