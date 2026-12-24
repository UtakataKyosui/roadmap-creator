import { useQuery } from "@tanstack/react-query";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  useNodesState,
  type NodeProps,
} from "@xyflow/react";
import { CalendarDays, Check, GitBranch, LayoutGrid, MessageSquare, Plus } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { roadmapTasksOptions } from "@/api/roadmap-tasks";
import { useGetRoadmap } from "@/api/generated/endpoints/roadmaps/roadmaps";
import { ViewToolbar } from "@/components/layout/AppShell";
import { useRoadmapImageExport } from "@/components/roadmap/RoadmapImageExport";
import { EmptyState, ErrorState, LoadingState, Notice } from "@/components/state/StateViews";
import type { Roadmap, TaskStatus } from "@roadmapper/api-contract/models";
import { Button } from "@roadmapper/ui/components/ui/button";
import { formatShortDate, isOverdue } from "@roadmapper/domain/calendar-date";
import {
  buildTaskMap,
  MAP_CARD_WIDTH,
  MAP_CARD_WIDTH_COMPACT,
  type RoadmapNode,
} from "@roadmapper/domain/task-map";
import { STATUS_LABEL, TASK_STATUSES } from "@roadmapper/domain/task";
import { useLocalToday } from "@/hooks/use-local-today";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useReadOnly } from "@/hooks/use-my-role";
import { useWorkspaceOptions } from "@/hooks/use-workspace-options";
import { cn } from "@roadmapper/ui/lib/utils";
import { Avatar } from "@roadmapper/ui/task/Avatar";
import { LabelChip, PriorityBadge, StatusDot } from "@roadmapper/ui/task/badges";
import { TaskEditor, type EditorSelection, type TaskScope } from "./TaskEditor";

type MapContextValue = {
  today: string;
  compact: boolean;
  options: ReturnType<typeof useWorkspaceOptions>;
  openTask: (id: string) => void;
};
const MapContext = createContext<MapContextValue | null>(null);
const port = "!size-2.5 !border-2 !border-surface !bg-[#a9b8a6]";

function MapNode({ data }: NodeProps<RoadmapNode>) {
  const context = useContext(MapContext);
  if (!context) return null;
  if (data.kind === "summary") {
    const percent = data.total ? Math.round((data.completed / data.total) * 100) : 0;
    return (
      <div className="w-[280px] rounded-lg bg-indigo-strong p-4 text-white">
        <h3 className="line-clamp-2 text-[15px] font-bold break-words" title={data.title}>
          {data.title}
        </h3>
        <div className="mt-2.5 flex items-center justify-between text-[13px]">
          <span>
            {data.completed} / {data.total} ステップ達成
          </span>
          <span className="font-bold tabular-nums">{percent}%</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/25">
          <div className="h-full rounded-full bg-white" style={{ width: `${percent}%` }} />
        </div>
        <Handle id="top" type="source" position={Position.Top} className={port} />
        <Handle id="right" type="source" position={Position.Right} className={port} />
        <Handle id="bottom" type="source" position={Position.Bottom} className={port} />
        <Handle id="left" type="source" position={Position.Left} className={port} />
      </div>
    );
  }
  const { task } = data;
  const { options, today, compact, openTask } = context;
  const assignee = task.assigneeId ? options.memberById.get(task.assigneeId) : undefined;
  const labels = options.labels.filter((label) => task.labelIds.includes(label.id));
  const overdue = isOverdue(task.dueDate, task.status, today);
  return (
    <article
      style={{ width: compact ? MAP_CARD_WIDTH_COMPACT : MAP_CARD_WIDTH }}
      className="rounded-lg border border-border-strong bg-surface p-3.5 transition-colors hover:border-indigo"
    >
      <Handle
        type="target"
        position={
          data.side === "top"
            ? Position.Top
            : data.side === "bottom"
              ? Position.Bottom
              : data.side === "right"
                ? Position.Right
                : Position.Left
        }
        className={port}
      />
      <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <StatusDot status={task.status} />
        {STATUS_LABEL[task.status]}
        {task.status === "done" && <Check aria-hidden className="size-3.5 text-teal" />}
        <span className="ml-auto flex">
          <PriorityBadge priority={task.priority} />
        </span>
      </div>
      <h3>
        <button
          type="button"
          data-task-title={task.id}
          className="nodrag nopan block w-full text-left text-[15px] leading-[1.45] font-semibold hover:text-indigo"
          onClick={() => openTask(task.id)}
        >
          {/* Safariはbuttonに付けた行数の制限を無視するため、中の要素で省略する。 */}
          <span className="line-clamp-2 break-words">{task.title}</span>
        </button>
      </h3>
      <div
        className="mt-2 flex h-6 items-center gap-1 overflow-hidden"
        title={labels.map((label) => label.name).join("、")}
      >
        {labels[0] && <LabelChip name={labels[0].name} color={labels[0].color} />}
        {labels.length > 1 && (
          <span className="shrink-0 text-xs text-subtle-foreground">+{labels.length - 1}</span>
        )}
      </div>
      <div className="mt-2 flex items-center gap-3 border-t pt-2 text-xs text-subtle-foreground">
        <span className={cn("flex items-center gap-1", overdue && "font-semibold text-danger")}>
          <CalendarDays className="size-3.5" aria-hidden />
          <span className="sr-only">期限</span>
          {formatShortDate(task.dueDate)}
          {overdue && <span className="sr-only">（期限超過）</span>}
        </span>
        <span className="flex items-center gap-1">
          <MessageSquare className="size-3.5" aria-hidden />
          <span className="sr-only">学習メモ</span>
          {task.commentCount}
        </span>
        <Avatar user={assignee} className="ml-auto" />
      </div>
    </article>
  );
}

const MINIMAP_COLOR: Record<TaskStatus, string> = {
  todo: "var(--text-tertiary)",
  in_progress: "var(--indigo)",
  review: "var(--amber)",
  done: "var(--teal)",
};

const nodeTypes = { roadmap: MapNode };
const edgeOptions = {
  style: { stroke: "var(--border-strong)", strokeWidth: 2 },
  selectable: false,
  focusable: false,
};

export function TaskMap({
  scope,
  initialToday,
  roadmap: initialRoadmap,
}: {
  scope: TaskScope;
  initialToday: string;
  roadmap: Roadmap;
}) {
  // 期間や名称は同じ画面で編集できるため、loaderの値ではなく最新の取得結果を使う。
  const roadmap =
    useGetRoadmap(initialRoadmap.workspaceId, initialRoadmap.id).data?.data ?? initialRoadmap;
  const { name } = roadmap;
  const query = useQuery(roadmapTasksOptions(scope.workspaceId, scope.roadmapId));
  const options = useWorkspaceOptions(scope.workspaceId);
  const today = useLocalToday(initialToday);
  const readOnly = useReadOnly(scope.workspaceId);
  const [selection, setSelection] = useState<EditorSelection | null>(null);
  const [layoutKey, setLayoutKey] = useState(0);
  const compact = useMediaQuery("(max-width: 639px)");
  const hasTasks = !!query.data?.length;
  const graph = useMemo(
    () => buildTaskMap(query.data ?? [], name, compact),
    [query.data, name, compact],
  );
  const [nodes, setNodes, onNodesChange] = useNodesState<RoadmapNode>(graph.nodes);
  const imageExport = useRoadmapImageExport(
    query.data && !options.isPending
      ? { roadmap, tasks: query.data, labels: options.labels, today }
      : null,
  );
  // 再取得後も、利用者が動かしたカードの位置は保つ。動かしていないカードは新しい配置に合わせ、
  // 件数が変わったときに追加したカードと重ならないようにする。
  const arranged = useRef(graph.nodes);
  useEffect(() => {
    const previous = new Map(arranged.current.map((node) => [node.id, node.position]));
    arranged.current = graph.nodes;
    setNodes((before) => {
      const byId = new Map(before.map((node) => [node.id, node]));
      return graph.nodes.map((node) => {
        const shown = byId.get(node.id);
        const initial = previous.get(node.id);
        const moved =
          shown && initial && (shown.position.x !== initial.x || shown.position.y !== initial.y);
        return { ...shown, ...node, position: moved ? shown.position : node.position };
      });
    });
  }, [graph.nodes, setNodes]);
  return (
    <>
      <ViewToolbar
        title="学びのマップ"
        actions={
          <>
            {hasTasks && (
              <Button
                variant="outline"
                title="カードの位置と表示範囲を最初の状態に戻します"
                onClick={() => {
                  setNodes(graph.nodes);
                  setLayoutKey((key) => key + 1);
                }}
              >
                <LayoutGrid aria-hidden />
                <span className="max-sm:sr-only">配置を整える</span>
              </Button>
            )}
            {imageExport.button}
            {!readOnly && (
              <Button data-add-task onClick={() => setSelection({ status: "todo" })}>
                <Plus aria-hidden />
                ステップを追加
              </Button>
            )}
          </>
        }
      >
        {hasTasks && (
          <ul
            aria-label="ステータス別の件数"
            className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted-foreground"
          >
            {TASK_STATUSES.map((status) => (
              <li key={status} className="flex items-center gap-1.5">
                <StatusDot status={status} />
                {STATUS_LABEL[status]}
                <span className="font-semibold text-foreground tabular-nums">
                  {query.data?.filter((task) => task.status === status).length}
                </span>
              </li>
            ))}
          </ul>
        )}
      </ViewToolbar>
      <main className="flex min-h-0 flex-1 flex-col">
        {imageExport.notice}
        {query.isPending ? (
          <LoadingState />
        ) : query.error ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : query.data.length === 0 ? (
          <div className="mx-(--gutter) mb-7 flex flex-1 items-center justify-center rounded-lg border bg-surface">
            <EmptyState
              icon={<GitBranch />}
              title={readOnly ? "ステップはまだありません" : "最初のステップを決めましょう"}
              description={
                readOnly
                  ? "編集できるメンバーが追加すると、ここに表示されます。"
                  : "「参考書の第1章を読む」「単語を30個覚える」のように、無理なく取り組める大きさに分けて追加します。取り組む期間は、あとから決められます。"
              }
              action={
                !readOnly && (
                  <Button
                    size="lg"
                    className="mt-2"
                    onClick={() => setSelection({ status: "todo" })}
                  >
                    <Plus aria-hidden />
                    最初のステップを追加
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <>
            {options.error && (
              <div className="px-(--gutter) pb-3">
                <Notice tone="info" role="status">
                  担当者・ラベルの表示を取得できませんでした。
                </Notice>
              </div>
            )}
            <MapContext.Provider
              value={{ options, today, compact, openTask: (id) => setSelection({ taskId: id }) }}
            >
              <div className="roadmap-flow relative min-h-0 flex-1" aria-label="タスクのマップ">
                <ReactFlow<RoadmapNode>
                  key={`${layoutKey}-${compact}`}
                  nodes={nodes}
                  edges={graph.edges}
                  nodeTypes={nodeTypes}
                  onNodesChange={onNodesChange}
                  defaultEdgeOptions={edgeOptions}
                  nodesConnectable={false}
                  elementsSelectable={false}
                  nodesFocusable={false}
                  edgesFocusable={false}
                  deleteKeyCode={null}
                  minZoom={0.15}
                  maxZoom={1.75}
                  fitView
                  fitViewOptions={
                    compact
                      ? { nodes: [{ id: "summary" }], minZoom: 0.78, maxZoom: 0.78 }
                      : { padding: 0.06, maxZoom: 1 }
                  }
                  ariaLabelConfig={{
                    "controls.zoomIn.ariaLabel": "拡大",
                    "controls.zoomOut.ariaLabel": "縮小",
                    "controls.fitView.ariaLabel": "全体を表示",
                    "minimap.ariaLabel": "マップの全体像",
                  }}
                >
                  <Background
                    variant={BackgroundVariant.Dots}
                    color="var(--border-strong)"
                    bgColor="var(--surface-sunken)"
                    gap={20}
                    size={1}
                  />
                  <Controls showInteractive={false} aria-label="マップの表示操作" />
                  <MiniMap<RoadmapNode>
                    pannable
                    zoomable
                    nodeColor={(node) =>
                      node.data.kind === "task"
                        ? MINIMAP_COLOR[node.data.task.status]
                        : "var(--indigo)"
                    }
                    maskColor="#f7f8f5b3"
                    style={{ width: 144, height: 92 }}
                    className="!hidden !overflow-hidden !rounded-md !border !shadow-sm sm:!block"
                  />
                </ReactFlow>
              </div>
            </MapContext.Provider>
          </>
        )}
      </main>
      {selection && (
        <TaskEditor scope={scope} selection={selection} onClose={() => setSelection(null)} />
      )}
    </>
  );
}
