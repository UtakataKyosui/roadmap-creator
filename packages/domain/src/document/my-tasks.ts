import type {
  ListMyTasksParams,
  MyTaskDueFilter,
  MyTaskItem,
  MyTaskPage,
  Task,
  TaskStatus,
  User,
} from "@roadmapper/api-contract/models";
import { ListMyTasksQueryParams } from "@roadmapper/api-contract/zod/my-tasks/my-tasks.zod";
import { addDays } from "../calendar-date";
import { TASK_PRIORITIES } from "../task";
import type { WorkspaceContent } from "./format";

export type OpenWorkspace = { id: string; name: string; content: WorkspaceContent };

const isDue = (task: Task, filter: MyTaskDueFilter, today: string) => {
  const { dueDate, status } = task;
  if (dueDate === null) return filter === "noDueDate";
  switch (filter) {
    case "overdue":
      return dueDate < today && status !== "done";
    case "today":
      return dueDate === today;
    case "thisWeek":
      return dueDate >= today && dueDate <= addDays(today, 6) && status !== "done";
    default:
      return false;
  }
};

// 英字（ASCII）の大小だけを区別しない。
const lowerAscii = (text: string) => text.replaceAll(/[A-Z]/g, (char) => char.toLowerCase());

const matchesText = ({ title, description }: Task, text: string) => {
  const needle = lowerAscii(text);
  return lowerAscii(title).includes(needle) || lowerAscii(description ?? "").includes(needle);
};

const compareValues = <T extends string | number>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);

// 期限なしは、昇順でも降順でも最後に置く。
const compareDueDate = (a: Task, b: Task, sign: 1 | -1) => {
  if (a.dueDate === null || b.dueDate === null) {
    return Number(a.dueDate === null) - Number(b.dueDate === null);
  }
  return sign * compareValues(a.dueDate, b.dueDate);
};

const comparatorFor = (sort: string, direction: string) => {
  const sign = direction === "desc" ? -1 : 1;
  const compare = (a: Task, b: Task) => {
    switch (sort) {
      case "priority":
        return (
          sign * (TASK_PRIORITIES.indexOf(a.priority) - TASK_PRIORITIES.indexOf(b.priority)) ||
          compareDueDate(a, b, 1)
        );
      case "createdAt":
      case "updatedAt":
        return sign * compareValues(a[sort], b[sort]);
      default:
        return compareDueDate(a, b, sign);
    }
  };
  return (a: MyTaskItem, b: MyTaskItem) =>
    compare(a.task, b.task) || compareValues(a.task.id, b.task.id);
};

/** 自分が担当し、アーカイブされていないタスクを、読めているワークスペースから集める。 */
export const listMyTasks = (
  workspaces: readonly OpenWorkspace[],
  user: User,
  params: ListMyTasksParams,
): MyTaskPage => {
  const query = ListMyTasksQueryParams.parse(params);
  const { today } = query;
  const mine = workspaces.flatMap(({ name: workspaceName, content }) => {
    const projects = new Map(content.projects.map((project) => [project.id, project]));
    const roadmaps = new Map(content.roadmaps.map((roadmap) => [roadmap.id, roadmap]));
    return content.tasks.flatMap((task): MyTaskItem[] => {
      const roadmap = roadmaps.get(task.roadmapId);
      const project = roadmap && projects.get(roadmap.projectId);
      if (task.assigneeId !== user.id || !project) return [];
      if (roadmap.archivedAt || project.archivedAt) return [];
      return [
        {
          task,
          assignee: user,
          workspaceName,
          projectId: project.id,
          projectName: project.name,
          roadmapName: roadmap.name,
        },
      ];
    });
  });
  const matched = mine
    .filter(
      ({ task }) =>
        (!query.status?.length || query.status.includes(task.status)) &&
        (!query.due?.length || query.due.some((filter) => isDue(task, filter, today))) &&
        (!query.q || matchesText(task, query.q)),
    )
    .sort(comparatorFor(query.sort, query.direction));
  const countStatus = (status: TaskStatus) =>
    mine.filter(({ task }) => task.status === status).length;
  const countDue = (filter: MyTaskDueFilter) =>
    mine.filter(({ task }) => isDue(task, filter, today)).length;
  const start = (query.page - 1) * query.pageSize;

  return {
    items: matched.slice(start, start + query.pageSize),
    page: query.page,
    pageSize: query.pageSize,
    totalCount: matched.length,
    // 集計は絞り込みの影響を受けない。
    summary: {
      total: mine.length,
      todo: countStatus("todo"),
      inProgress: countStatus("in_progress"),
      review: countStatus("review"),
      done: countStatus("done"),
      overdue: countDue("overdue"),
      dueThisWeek: countDue("thisWeek"),
    },
  };
};
