import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChartGantt, Check, ChevronRight, GitBranch, SquareKanban } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useGetRoadmap } from "@/api/generated/endpoints/roadmaps/roadmaps";
import { roadmapTasksOptions } from "@/api/roadmap-tasks";
import { TaskEditor, type EditorSelection, type TaskScope } from "@/components/task/TaskEditor";
import { useReadOnly } from "@/hooks/use-my-role";
import type { View } from "@roadmapper/domain/breadcrumb";
import { Button } from "@roadmapper/ui/components/ui/button";
import { cn } from "@roadmapper/ui/lib/utils";
import type { Roadmap } from "@roadmapper/api-contract/models";
import { RoadmapPeriodEditor } from "./RoadmapPeriod";

export function GoalOverview({
  scope,
  name,
  view,
  roadmap,
}: {
  scope: TaskScope & { projectId: string };
  name: string;
  view: View;
  roadmap: Roadmap;
}) {
  const query = useQuery(roadmapTasksOptions(scope.workspaceId, scope.roadmapId));
  const [selection, setSelection] = useState<EditorSelection | null>(null);
  const description = (
    useGetRoadmap(roadmap.workspaceId, roadmap.id).data?.data ?? roadmap
  ).description?.trimEnd();
  const tasks = query.data ?? [];
  const completed = tasks.filter((task) => task.status === "done").length;
  const percent = tasks.length ? Math.round((completed / tasks.length) * 100) : 0;
  const next =
    tasks.find((task) => task.status === "in_progress") ??
    tasks.find((task) => task.status === "review") ??
    tasks.find((task) => task.status === "todo");
  const ready = query.isSuccess;
  const readOnly = useReadOnly(scope.workspaceId);

  return (
    <section className="goal-overview" aria-label="目標と進み具合">
      <div className="goal-heading">
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="text-xl font-bold break-words md:text-[22px]">{name}</h1>
          <RoadmapPeriodEditor key={roadmap.id} roadmap={roadmap} />
          {description && <RoadmapDescription key={roadmap.id} text={description} />}
        </div>
        <div className="goal-status">
          <div>
            <p className="flex items-baseline justify-between gap-3 text-[13px] text-muted-foreground">
              {ready ? (
                <>
                  <span>
                    {completed} / {tasks.length} ステップ達成
                  </span>
                  <strong className="text-base font-bold text-indigo tabular-nums">
                    {percent}%
                  </strong>
                </>
              ) : query.isError ? (
                "進み具合を取得できませんでした"
              ) : (
                "進み具合を読み込み中…"
              )}
            </p>
            <div
              role={ready ? "progressbar" : undefined}
              aria-label="ステップの完了率"
              aria-valuenow={ready ? percent : undefined}
              aria-valuemin={0}
              aria-valuemax={100}
              className="mt-1.5 h-2 overflow-hidden rounded-full bg-indigo/12"
            >
              <div
                className="h-full rounded-full bg-indigo transition-[width]"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
          {ready && (next || (!tasks.length && !readOnly)) ? (
            <button
              type="button"
              className="flex min-w-0 items-center gap-3 rounded-sm bg-indigo-tint px-3.5 py-2 text-left text-indigo-strong transition-colors hover:bg-[color-mix(in_oklab,var(--indigo-tint),var(--indigo)_10%)]"
              aria-label={next ? `次の一歩「${next.title}」を開く` : "最初のステップを追加"}
              onClick={() => setSelection(next ? { taskId: next.id } : { status: "todo" })}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-xs">次の一歩</span>
                <span className="block truncate text-sm font-semibold">
                  {next?.title ?? "最初のステップを追加"}
                </span>
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0" />
            </button>
          ) : (
            ready &&
            tasks.length > 0 && (
              <p className="flex items-center gap-2 text-sm font-semibold text-indigo">
                <Check aria-hidden className="size-4 shrink-0" />
                すべてのステップを達成しました
              </p>
            )
          )}
        </div>
      </div>
      <nav className="goal-tabs" aria-label="ロードマップの表示">
        {(
          [
            ["map", "学びのマップ", GitBranch],
            ["board", "ステップ一覧", SquareKanban],
            ["timeline", "学習スケジュール", ChartGantt],
          ] as const
        ).map(([key, label, Icon]) => (
          <Link
            key={key}
            to={`/w/$workspaceId/p/$projectId/r/$roadmapId/${key}`}
            params={scope}
            aria-current={view === key ? "page" : undefined}
            className={cn("goal-tab", view === key && "is-active")}
          >
            <Icon className="size-4 max-sm:hidden" aria-hidden />
            {label}
          </Link>
        ))}
      </nav>
      {selection && (
        <TaskEditor scope={scope} selection={selection} onClose={() => setSelection(null)} />
      )}
    </section>
  );
}

// 長い説明は2行にたたみ、上部の高さを抑える。
function RoadmapDescription({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useEffect(() => {
    if (expanded) return;
    const element = ref.current!;
    const observer = new ResizeObserver(() =>
      setOverflowing(element.scrollHeight > element.clientHeight),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, text]);
  return (
    <div className="max-w-3xl">
      <p
        ref={ref}
        id={id}
        // 全文が枠より長いとき、キーボードだけでも末尾までスクロールできるようにする。
        {...(expanded && { role: "region", "aria-label": "ロードマップの説明", tabIndex: 0 })}
        className={cn(
          "text-sm break-words whitespace-pre-wrap text-muted-foreground",
          expanded ? "max-h-[40dvh] overflow-y-auto" : "line-clamp-2",
        )}
      >
        {text}
      </p>
      {(overflowing || expanded) && (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2.5 text-indigo"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "説明を閉じる" : "説明をすべて表示"}
        </Button>
      )}
    </div>
  );
}
