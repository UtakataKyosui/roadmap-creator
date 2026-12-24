import { createFileRoute } from "@tanstack/react-router";
import { roadmapTasksOptions } from "@/api/roadmap-tasks";
import { TaskBoard } from "@/components/task/TaskBoard";
import { todayCalendarDate } from "@roadmapper/domain/calendar-date";
import { isUuid } from "@roadmapper/domain/ids";

export const Route = createFileRoute("/w/$workspaceId/p/$projectId/r/$roadmapId/board")({
  // 通知などから、開くタスクを指定できる。
  validateSearch: (search: Record<string, unknown>): { task?: string } =>
    typeof search.task === "string" && isUuid(search.task) ? { task: search.task } : {},
  loader: async ({ context: { queryClient }, params }) => {
    await queryClient.ensureQueryData(roadmapTasksOptions(params.workspaceId, params.roadmapId));
    return { today: todayCalendarDate() };
  },
  component: BoardPage,
});

function BoardPage() {
  const scope = Route.useParams();
  const { today } = Route.useLoaderData();
  const { task } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <TaskBoard
      key={scope.roadmapId}
      scope={scope}
      initialToday={today}
      linkedTaskId={task}
      onLinkedTaskClose={() => void navigate({ search: {}, replace: true })}
    />
  );
}
