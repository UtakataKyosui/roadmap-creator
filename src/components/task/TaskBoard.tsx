import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { Effect } from "effect";
import { useRef, useState } from "react";
import { useKanban, type KanbanMove } from "@roadmapper/kanban";
import {
  Kanban,
  KanbanBoard,
  KanbanCard,
  KanbanCardHandle,
  KanbanCardIndicator,
  KanbanCards,
  KanbanColumn,
  KanbanColumnHeader,
  kanbanLabelsJa,
  KanbanStatus,
  useKanbanCard,
} from "@roadmapper/kanban-ui";
import { invalidateTasks } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import type { ErrorType } from "@/api/http";
import { useUpdateTask } from "@/api/generated/endpoints/tasks/tasks";
import type { Task, TaskStatus } from "@roadmapper/api-contract/models";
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
import { StatusDot } from "@roadmapper/ui/task/badges";
import { TaskCard } from "@roadmapper/ui/task/TaskCard";
import { StatusMenu } from "./StatusMenu";
import { TaskEditor, type EditorSelection, type TaskScope } from "./TaskEditor";

const EMPTY_COLUMN: Record<TaskStatus, string> = {
  todo: "これから学びたいことを追加",
  in_progress: "取り組み始めたら、ここへ",
  review: "学んだことを、もう一度確認",
  done: "できたことを積み重ねよう",
};

const LABELS = {
  ...kanbanLabelsJa,
  handle: "「{item}」を移動",
  saved: "「{item}」を{column}の{position}番目へ移動しました。",
};

// カード下の操作。ステータスのメニューと上下のボタンから、ドラッグと同じ経路で移動する。
function CardActions({
  task,
  columnLength,
}: {
  task: Task;
  columnLength: (status: TaskStatus) => number;
}) {
  // ドラッグ中の指示は move が無視するため、見た目は移動中だけ変える。
  const { position, locked, controlProps, move } = useKanbanCard();
  const index = position?.index ?? 0;
  const total = position?.total ?? 0;
  return (
    <div className="flex items-center gap-1">
      <StatusMenu
        id={`status-${task.id}`}
        title={task.title}
        status={task.status}
        locked={locked}
        triggerProps={controlProps("status")}
        onSelect={(next) => move({ columnId: next, index: columnLength(next), control: "status" })}
      />
      <Button
        {...controlProps("up")}
        id={`up-${task.id}`}
        variant="ghost"
        size="icon-xs"
        className="ml-auto aria-disabled:opacity-50"
        aria-label={`「${task.title}」を上へ`}
        aria-disabled={locked || index === 0}
        onClick={() => {
          if (index > 0) move({ index: index - 1, control: "up" });
        }}
      >
        <ArrowUp aria-hidden />
      </Button>
      <Button
        {...controlProps("down")}
        id={`down-${task.id}`}
        variant="ghost"
        size="icon-xs"
        className="aria-disabled:opacity-50"
        aria-label={`「${task.title}」を下へ`}
        aria-disabled={locked || index >= total - 1}
        onClick={() => {
          if (index < total - 1) move({ index: index + 1, control: "down" });
        }}
      >
        <ArrowDown aria-hidden />
      </Button>
    </div>
  );
}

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
  // 移動の指示を送ったタスク。移動の後の再取得に使う。
  const sentTaskId = useRef<string | null>(null);
  const today = useLocalToday(initialToday);
  const opened = selection ?? (linkedTaskId ? { taskId: linkedTaskId } : null);
  const readOnly = useReadOnly(scope.workspaceId);

  // 移動後の並びは部品が出すため、キャッシュはサーバーが保存した後にだけ書き換える。
  const save = ({ itemId, columnId, index }: KanbanMove<TaskStatus>) =>
    Effect.gen(function* () {
      // 版と両隣は、指示を受けた時点の一覧から決める。
      const tasks = client.getQueryData(queryOptions.queryKey) ?? [];
      const task = tasks.find((t) => t.id === itemId);
      if (!task) return;
      sentTaskId.current = task.id;
      const destination = moveDestination(tasks, task.id, columnId, index);
      const { data } = yield* Effect.tryPromise({
        try: () =>
          update.mutateAsync({
            ...scope,
            taskId: task.id,
            data: { version: task.version, ...destination },
          }),
        catch: (error) => error as ErrorType<unknown>,
      });
      // 再取得を待つ間や、再取得に失敗した場合にも、保存前の並びに戻らないようにする。
      // 応答を待つ間に、より新しい内容を読んでいれば、そちらを残す。
      client.setQueryData(queryOptions.queryKey, (current) =>
        current?.map((t) => (t.id === data.id && t.version < data.version ? data : t)),
      );
    });

  const board = useKanban({
    columns: TASK_STATUSES,
    // 列の中の並び順は domain の columnTasks で決める。
    items: TASK_STATUSES.flatMap((status) => columnTasks(query.data ?? [], status)),
    getItemId: (task) => task.id,
    getColumnId: (task) => task.status,
    // control はキーボードでも操作できる部品。移動後に同じカードの同じ部品へフォーカスを戻す。
    onMove: (move: KanbanMove<TaskStatus>) => {
      sentTaskId.current = null;
      if (move.control) keepFocus(() => document.getElementById(`${move.control}-${move.itemId}`));
      return save(move);
    },
    onSettled: async () => {
      const taskId = sentTaskId.current;
      if (taskId) await invalidateTasks(client, scope.workspaceId, scope.roadmapId, taskId);
    },
  });
  const { moving, failure } = board;
  const columnLength = (status: TaskStatus) =>
    board.columns.find((column) => column.id === status)!.items.length;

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
        <Kanban
          board={board}
          columnTitles={STATUS_LABEL}
          labels={LABELS}
          getItemId={(task) => task.id}
          getItemLabel={(task) => task.title}
          getItemVersion={(task) => task.version}
          disabled={readOnly}
          className="flex-1"
        >
          {(columns) => (
            <>
              <KanbanStatus detail={failure && apiErrorMessage(failure.error)} />
              {options.error && (
                <Notice tone="info" role="status">
                  担当者・ラベルの表示を取得できませんでした。
                </Notice>
              )}
              <KanbanBoard className="-mx-5 flex-1 snap-x snap-mandatory scroll-px-5 items-start p-0 px-5 pb-2 md:mx-0 md:grid md:snap-none md:grid-cols-2 md:gap-4 md:overflow-visible md:p-0 xl:grid-cols-4 xl:items-stretch">
                {columns.map(({ id: status, items: column }) => (
                  <KanbanColumn
                    key={status}
                    columnId={status}
                    className="w-[84%] snap-start gap-3 border-0 bg-surface-subtle p-3 data-drop-target:ring-1 data-drop-target:ring-ring md:min-w-0 md:flex-none md:basis-auto"
                  >
                    <KanbanColumnHeader className="font-bold [&>span:last-child]:text-[13px]">
                      <StatusDot status={status} />
                      <span>{STATUS_LABEL[status]}</span>
                    </KanbanColumnHeader>
                    <KanbanCards
                      className="gap-2.5"
                      empty={{
                        className: "border-0 px-1 py-3 text-[13px]",
                        children: readOnly ? "ステップはありません" : EMPTY_COLUMN[status],
                      }}
                    >
                      {column.map((task) => (
                        <KanbanCard
                          key={task.id}
                          itemId={task.id}
                          indicator={false}
                          className="group/card block rounded-lg border-0 bg-transparent p-0 text-foreground shadow-none"
                        >
                          <TaskCard
                            task={task}
                            today={today}
                            className="group-data-failed/card:border-destructive group-data-pending/card:border-dashed"
                            assignee={
                              task.assigneeId ? options.memberById.get(task.assigneeId) : undefined
                            }
                            labels={options.labels.filter((label) =>
                              task.labelIds.includes(label.id),
                            )}
                            onOpen={() => setSelection({ taskId: task.id })}
                            handle={
                              !readOnly && (
                                // 見た目は小さいまま、触れられる範囲を広げる。
                                <KanbanCardHandle className="relative -ml-1 size-auto rounded-sm border-0 p-0.5 text-subtle-foreground after:absolute after:-inset-3 hover:bg-surface-subtle pointer-coarse:size-auto [&_svg:not([class*='size-'])]:size-3.5" />
                              )
                            }
                            indicator={<KanbanCardIndicator className="-my-1 -mr-1" />}
                            footer={
                              !readOnly && <CardActions task={task} columnLength={columnLength} />
                            }
                          />
                        </KanbanCard>
                      ))}
                    </KanbanCards>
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
                  </KanbanColumn>
                ))}
              </KanbanBoard>
            </>
          )}
        </Kanban>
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
