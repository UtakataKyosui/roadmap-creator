import { useQuery, useQueryClient } from "@tanstack/react-query";
import { generateKeyBetween } from "fractional-indexing";
import { ArrowDown, ArrowUp, Plus, RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
import { useKanban, type KanbanMove } from "@roadmapper/kanban";
import { invalidateTasks } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import { useUpdateTask } from "@/api/generated/endpoints/tasks/tasks";
import type { TaskStatus } from "@roadmapper/api-contract/models";
import { roadmapTasksOptions } from "@/api/roadmap-tasks";
import { columnTasks, moveDestination } from "@roadmapper/domain/task-position";
import { STATUS_LABEL, TASK_STATUSES } from "@roadmapper/domain/task";
import { useLocalToday } from "@/hooks/use-local-today";
import { useReadOnly } from "@/hooks/use-my-role";
import { useWorkspaceOptions } from "@/hooks/use-workspace-options";
import { keepFocus } from "@/lib/keep-focus";
import { ViewToolbar } from "@/components/layout/AppShell";
import { ErrorState, LoadingState, Notice, RefetchNotice } from "@/components/state/StateViews";
import { Button } from "@roadmapper/ui/components/ui/button";
import { cn } from "@roadmapper/ui/lib/utils";
import { StatusDot } from "@roadmapper/ui/task/badges";
import { TaskCard } from "@roadmapper/ui/task/TaskCard";
import { StatusMenu } from "./StatusMenu";
import { TaskEditor, type EditorSelection, type TaskScope } from "./TaskEditor";

export function TaskBoard({
  scope,
  initialToday,
  linkedTaskId,
  onLinkedTaskClose,
}: {
  scope: TaskScope;
  initialToday: string;
  // URLで指定されたタスク。画面で別のタスクを開いていなければ、編集画面を開く。
  linkedTaskId?: string;
  onLinkedTaskClose?: () => void;
}) {
  const client = useQueryClient();
  const queryOptions = roadmapTasksOptions(scope.workspaceId, scope.roadmapId);
  const query = useQuery(queryOptions);
  const options = useWorkspaceOptions(scope.workspaceId);
  const update = useUpdateTask();
  const [selection, setSelection] = useState<EditorSelection | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // 移動の指示を送ったタスク。移動の後の再取得に使う。
  const sentTaskId = useRef<string | null>(null);
  const today = useLocalToday(initialToday);
  const opened = selection ?? (linkedTaskId ? { taskId: linkedTaskId } : null);
  const readOnly = useReadOnly(scope.workspaceId);

  // control はキーボードでも操作できる部品。移動後に同じカードの同じ部品へフォーカスを戻す。
  const move = async ({ itemId, columnId, index, control }: KanbanMove<TaskStatus>) => {
    sentTaskId.current = null;
    setAnnouncement("");
    if (control) keepFocus(() => document.getElementById(`${control}-${itemId}`));
    await client.cancelQueries({ queryKey: queryOptions.queryKey });
    const before = client.getQueryData(queryOptions.queryKey) ?? [];
    const task = before.find((t) => t.id === itemId);
    if (!task) return;
    sentTaskId.current = task.id;
    const destination = moveDestination(before, task.id, columnId, index);
    try {
      const lower = before.find((t) => t.id === destination.beforeTaskId)?.sortOrder ?? null;
      const upper = before.find((t) => t.id === destination.afterTaskId)?.sortOrder ?? null;
      const sortOrder = generateKeyBetween(lower, upper);
      const moved = before.map((t) =>
        t.id === task.id ? { ...t, status: columnId, sortOrder } : t,
      );
      client.setQueryData(queryOptions.queryKey, moved);
      await update.mutateAsync({
        ...scope,
        taskId: task.id,
        data: { version: task.version, ...destination },
      });
      const at = columnTasks(moved, columnId).findIndex((t) => t.id === task.id) + 1;
      setAnnouncement(`「${task.title}」を${STATUS_LABEL[columnId]}の${at}番目へ移動しました。`);
    } catch (error) {
      client.setQueryData(queryOptions.queryKey, before);
      throw error;
    }
  };

  const board = useKanban({
    columns: TASK_STATUSES,
    // 列の中の並び順は domain の columnTasks で決める。
    items: TASK_STATUSES.flatMap((status) => columnTasks(query.data ?? [], status)),
    getItemId: (task) => task.id,
    getColumnId: (task) => task.status,
    onMove: move,
    onSettled: async () => {
      const taskId = sentTaskId.current;
      if (taskId) await invalidateTasks(client, scope.workspaceId, scope.roadmapId, taskId);
    },
  });
  const { moving, failure } = board;

  if (query.isPending) return <LoadingState />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  return (
    <>
      <ViewToolbar
        title="学習ステップ"
        actions={
          !readOnly && (
            <Button
              data-add-task
              aria-disabled={moving}
              className="aria-disabled:opacity-50"
              onClick={() => {
                if (!moving) setSelection({ status: "todo" });
              }}
            >
              <Plus aria-hidden />
              ステップを追加
            </Button>
          )
        }
      >
        {!readOnly && (
          <p className="text-[13px] text-muted-foreground max-md:hidden">
            つまみをドラッグするか、カード下のメニューでステータスを変えられます。
          </p>
        )}
      </ViewToolbar>
      <main className="flex flex-1 flex-col gap-3 px-(--gutter) pb-7">
        {query.error && <RefetchNotice error={query.error} onRetry={() => void query.refetch()} />}
        {/* 移動の結果を読み上げる。内容の追加を伝えるため、常に置いておく。 */}
        <p role="status" className="sr-only">
          {announcement}
        </p>
        {moving && (
          <Notice tone="progress" role="status">
            移動を保存中…
          </Notice>
        )}
        {failure && (
          <Notice tone="error" role="alert">
            {apiErrorMessage(failure.error)}
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              disabled={moving}
              onClick={() => void board.retry()}
            >
              <RefreshCw aria-hidden />
              再試行
            </Button>
          </Notice>
        )}
        {options.error && (
          <Notice tone="info" role="status">
            担当者・ラベルの表示を取得できませんでした。
          </Notice>
        )}
        <div className="relative -mx-5 flex flex-1 snap-x snap-mandatory scroll-px-5 items-start gap-3 overflow-x-auto px-5 pb-2 md:mx-0 md:grid md:snap-none md:grid-cols-2 md:gap-4 md:overflow-visible md:px-0 md:pb-0 xl:grid-cols-4 xl:items-stretch">
          {board.columns.map(({ id: status, items: column, props }) => {
            return (
              <section
                key={status}
                aria-label={STATUS_LABEL[status]}
                className="flex w-[84%] max-w-80 shrink-0 snap-start flex-col gap-3 rounded-xl bg-surface-subtle p-3 md:w-auto md:max-w-none md:min-w-0 md:shrink"
                {...props}
              >
                <h2 className="flex items-center gap-2 px-1 pt-1 text-sm font-bold">
                  <StatusDot status={status} />
                  <span>{STATUS_LABEL[status]}</span>
                  <span
                    aria-label="タスク数"
                    className="text-[13px] font-normal text-muted-foreground tabular-nums"
                  >
                    {column.length}
                  </span>
                </h2>
                <ol className="space-y-2.5">
                  {column.map((task, index) => (
                    <li key={task.id} {...board.getItemProps(task.id)}>
                      <TaskCard
                        task={task}
                        today={today}
                        className={cn(board.draggingId === task.id && "opacity-50")}
                        assignee={
                          task.assigneeId ? options.memberById.get(task.assigneeId) : undefined
                        }
                        labels={options.labels.filter((label) => task.labelIds.includes(label.id))}
                        onOpen={() => setSelection({ taskId: task.id })}
                        handleProps={
                          readOnly
                            ? { hidden: true, disabled: true }
                            : { disabled: moving, ...board.getHandleProps(task.id) }
                        }
                        footer={
                          !readOnly && (
                            <div className="flex items-center gap-1">
                              <StatusMenu
                                id={`status-${task.id}`}
                                title={task.title}
                                status={task.status}
                                locked={moving}
                                onSelect={(next) =>
                                  void board.move({
                                    itemId: task.id,
                                    columnId: next,
                                    index: board.columns.find((c) => c.id === next)!.items.length,
                                    control: "status",
                                  })
                                }
                              />
                              <Button
                                id={`up-${task.id}`}
                                variant="ghost"
                                size="icon-xs"
                                className="ml-auto aria-disabled:opacity-50"
                                aria-label={`「${task.title}」を上へ`}
                                aria-disabled={moving || index === 0}
                                onClick={() => {
                                  if (index > 0)
                                    void board.move({
                                      itemId: task.id,
                                      columnId: status,
                                      index: index - 1,
                                      control: "up",
                                    });
                                }}
                              >
                                <ArrowUp aria-hidden />
                              </Button>
                              <Button
                                id={`down-${task.id}`}
                                variant="ghost"
                                size="icon-xs"
                                className="aria-disabled:opacity-50"
                                aria-label={`「${task.title}」を下へ`}
                                aria-disabled={moving || index === column.length - 1}
                                onClick={() => {
                                  if (index < column.length - 1)
                                    void board.move({
                                      itemId: task.id,
                                      columnId: status,
                                      index: index + 1,
                                      control: "down",
                                    });
                                }}
                              >
                                <ArrowDown aria-hidden />
                              </Button>
                            </div>
                          )
                        }
                      />
                    </li>
                  ))}
                </ol>
                {column.length === 0 && (
                  <p className="px-1 py-3 text-[13px] text-muted-foreground">
                    {readOnly
                      ? "ステップはありません"
                      : status === "todo"
                        ? "これから学びたいことを追加"
                        : status === "in_progress"
                          ? "取り組み始めたら、ここへ"
                          : status === "review"
                            ? "学んだことを、もう一度確認"
                            : "できたことを積み重ねよう"}
                  </p>
                )}
                {!readOnly && (
                  <Button
                    variant="ghost"
                    className="w-full text-muted-foreground hover:bg-surface aria-disabled:opacity-50"
                    aria-disabled={moving}
                    onClick={() => {
                      if (!moving) setSelection({ status });
                    }}
                  >
                    <Plus aria-hidden />
                    ステップを追加
                  </Button>
                )}
              </section>
            );
          })}
        </div>
      </main>
      {opened && (
        <TaskEditor
          key={"taskId" in opened ? opened.taskId : "new"}
          scope={scope}
          selection={opened}
          onClose={() => {
            setSelection(null);
            if (linkedTaskId) onLinkedTaskClose?.();
          }}
        />
      )}
    </>
  );
}
