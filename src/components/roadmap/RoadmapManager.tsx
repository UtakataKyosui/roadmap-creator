import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import {
  ArrowRight,
  BookOpen,
  CircleAlert,
  Copy,
  Map as MapIcon,
  Pencil,
  Plus,
  RefreshCw,
  Target,
} from "lucide-react";
import { useId, useState } from "react";
import type { Roadmap } from "@roadmapper/api-contract/models";
import { invalidateRoadmaps } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import {
  getGetRoadmapQueryKey,
  getGetRoadmapQueryOptions,
  useCreateRoadmap,
  useDuplicateRoadmap,
  useListRoadmaps,
  useUpdateRoadmap,
} from "@/api/generated/endpoints/roadmaps/roadmaps";
import { ApiError } from "@/api/http";
import { EmptyState, ErrorState, LoadingState, RefetchNotice } from "@/components/state/StateViews";
import { Button } from "@roadmapper/ui/components/ui/button";
import {
  duplicateRoadmapName,
  roadmapPeriodLabel,
  validateRoadmapName,
  validateRoadmapPeriod,
  type RoadmapPeriod,
} from "@roadmapper/domain/roadmap";
import { PeriodFields } from "./RoadmapPeriod";
import { cn } from "@roadmapper/ui/lib/utils";

type Scope = { workspaceId: string; projectId: string };

// 保存失敗時は入力を保持し、検証エラーは項目に、それ以外はフォーム全体に表示する。
const failureMessage = (error: unknown) => {
  if (error instanceof ApiError && error.isValidationFailed) {
    return error.details[0]?.message ?? apiErrorMessage(error);
  }
  return apiErrorMessage(error);
};

function NameField({
  initial = "",
  initialPeriod,
  label,
  hint,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
  onReload,
  withPeriod = true,
}: {
  initial?: string;
  initialPeriod?: Partial<RoadmapPeriod>;
  label?: string;
  hint?: string;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onSubmit: (name: string, period: RoadmapPeriod) => void;
  onCancel?: () => void;
  // 競合したときだけ渡す。入力を最新の内容に置き換える。
  onReload?: () => void;
  withPeriod?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const [period, setPeriod] = useState<RoadmapPeriod>({
    startDate: initialPeriod?.startDate ?? null,
    dueDate: initialPeriod?.dueDate ?? null,
  });
  const [localError, setLocalError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();
  const shown = localError ?? error;

  return (
    <form
      className="flex flex-1 flex-wrap items-start gap-2"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const result = validateRoadmapName(value);
        const dateError = validateRoadmapPeriod(period);
        setLocalError(result.ok ? dateError : result.message);
        if (result.ok && !dateError) onSubmit(result.name, period);
      }}
    >
      <div className="flex min-w-0 flex-1 basis-full flex-col gap-1.5 sm:basis-0">
        <label htmlFor={inputId} className={label ? "text-xs font-semibold" : "sr-only"}>
          {label ?? "ロードマップの名称"}
        </label>
        <input
          id={inputId}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && onCancel && !pending) {
              event.preventDefault();
              onCancel();
            }
          }}
          aria-invalid={shown ? true : undefined}
          aria-describedby={shown ? errorId : undefined}
          autoFocus={onCancel !== undefined}
          placeholder="例：TOEIC 800点を目指す"
          className="h-9 w-full rounded-sm border border-border-strong bg-surface px-3 text-[13px] focus:border-indigo focus:outline-none aria-invalid:border-destructive"
        />
        {withPeriod && (
          <PeriodFields
            value={period}
            onChange={setPeriod}
            disabled={pending}
            errorId={shown ? errorId : undefined}
          />
        )}
        {shown ? (
          <p id={errorId} role="alert" className="flex items-center gap-1 text-xs text-danger">
            <CircleAlert aria-hidden className="size-3.5 shrink-0" />
            {shown}
          </p>
        ) : (
          hint && <p className="text-[11px] text-subtle-foreground">{hint}</p>
        )}
        {onReload && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            disabled={pending}
            onClick={onReload}
          >
            <RefreshCw aria-hidden />
            最新の内容を読み込む（入力を置き換えます）
          </Button>
        )}
        {!onCancel && (
          <div className="mt-2 flex flex-wrap gap-2">
            {["TOEIC 800点を目指す", "基本情報技術者に合格する", "チームで英会話を身につける"].map(
              (example) => (
                <button
                  key={example}
                  type="button"
                  disabled={pending}
                  className="rounded-full border bg-surface-sunken px-3 py-1.5 text-[10px] text-muted-foreground transition-colors hover:border-indigo hover:text-indigo"
                  onClick={() => setValue(example)}
                >
                  {example}
                </button>
              ),
            )}
          </div>
        )}
      </div>
      <div className={cn("flex gap-2", label && "sm:pt-[22px]")}>
        <Button type="submit" size="lg" disabled={pending}>
          {!onCancel && <Plus aria-hidden />}
          {pending ? "保存中…" : submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" size="lg" onClick={onCancel} disabled={pending}>
            キャンセル
          </Button>
        )}
      </div>
    </form>
  );
}

const ICON_TONE = ["text-indigo", "text-teal", "text-amber"];

function RoadmapIcon({ index }: { index: number }) {
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-surface-subtle"
    >
      <MapIcon className={cn("size-4", ICON_TONE[index % ICON_TONE.length])} />
    </span>
  );
}

function RoadmapRow({ roadmap, scope, index }: { roadmap: Roadmap; scope: Scope; index: number }) {
  const queryClient = useQueryClient();
  // 編集開始時のversionと値を保持する。裏の再取得でversionだけが進み、他の人の変更を上書きするのを防ぐ。
  const [original, setOriginal] = useState<Roadmap | null>(null);
  const [reloading, setReloading] = useState(false);
  const [reloadError, setReloadError] = useState<unknown>(null);
  const update = useUpdateRoadmap();
  const [duplicating, setDuplicating] = useState(false);
  const duplicate = useDuplicateRoadmap({ mutation: useOpenNewRoadmap(scope) });
  const failure = reloadError ?? update.error;
  const conflict = update.error instanceof ApiError && update.error.isVersionConflict;

  const reload = async () => {
    setReloading(true);
    setReloadError(null);
    try {
      const response = await queryClient.fetchQuery({
        ...getGetRoadmapQueryOptions(scope.workspaceId, roadmap.id),
        staleTime: 0,
        networkMode: "always",
      });
      if (response.status === 200) {
        update.reset();
        setOriginal(response.data);
      }
    } catch (error) {
      setReloadError(error);
    } finally {
      setReloading(false);
    }
  };

  if (original) {
    return (
      <li className="flex items-start gap-3 bg-surface-sunken px-4 py-3">
        <RoadmapIcon index={index} />
        <NameField
          key={original.version}
          initial={original.name}
          initialPeriod={original}
          hint="Enterで保存、Escでキャンセル"
          submitLabel="保存"
          pending={update.isPending || reloading}
          error={failure ? failureMessage(failure) : null}
          onReload={conflict ? () => void reload() : undefined}
          onCancel={() => {
            update.reset();
            setReloadError(null);
            setOriginal(null);
          }}
          onSubmit={(name, period) => {
            setReloadError(null);
            update.mutate(
              {
                workspaceId: scope.workspaceId,
                roadmapId: roadmap.id,
                data: { version: original.version, name, ...period },
              },
              {
                onSuccess: (response) => {
                  if (response.status === 200) {
                    queryClient.setQueryData(
                      getGetRoadmapQueryKey(scope.workspaceId, roadmap.id),
                      response,
                    );
                  }
                  setOriginal(null);
                },
                // 競合時は最新の状態を取得し直す。入力は保持される。
                onSettled: () =>
                  invalidateRoadmaps(queryClient, scope.workspaceId, scope.projectId, roadmap.id),
              },
            );
          }}
        />
      </li>
    );
  }

  if (duplicating) {
    return (
      <li className="flex items-start gap-3 bg-surface-sunken px-4 py-3">
        <RoadmapIcon index={index} />
        <NameField
          initial={duplicateRoadmapName(roadmap.name)}
          label={`「${roadmap.name}」を複製`}
          hint="学習ステップの内容と順序を写し、すべて未着手から始めます。担当者・日付・学習メモは写しません。"
          submitLabel="複製する"
          withPeriod={false}
          pending={duplicate.isPending}
          error={duplicate.error ? failureMessage(duplicate.error) : null}
          onCancel={() => {
            duplicate.reset();
            setDuplicating(false);
          }}
          onSubmit={(name) =>
            duplicate.mutate({
              workspaceId: scope.workspaceId,
              roadmapId: roadmap.id,
              data: { name },
            })
          }
        />
      </li>
    );
  }

  return (
    <li className="flex min-h-24 flex-wrap items-center gap-3 px-5 py-4">
      <RoadmapIcon index={index} />
      <div className="min-w-0 flex-1 basis-[calc(100%-2.75rem)] sm:basis-0">
        <p className="mb-1 text-[10px] tracking-wider text-subtle-foreground">目指しているゴール</p>
        <span className="block truncate text-sm font-semibold">{roadmap.name}</span>
        <p className="mt-1 text-xs text-muted-foreground">{roadmapPeriodLabel(roadmap)}</p>
      </div>
      <Link
        to="/w/$workspaceId/p/$projectId/r/$roadmapId/map"
        params={{ ...scope, roadmapId: roadmap.id }}
        className="mr-auto ml-11 inline-flex items-center gap-1 text-xs font-semibold text-indigo hover:underline sm:mx-0 pointer-coarse:min-h-11"
        aria-label={`「${roadmap.name}」のロードマップを開く`}
      >
        学びを続ける
        <ArrowRight aria-hidden className="size-3.5" />
      </Link>
      <Button
        variant="outline"
        size="icon"
        aria-label={`「${roadmap.name}」を複製`}
        onClick={() => setDuplicating(true)}
      >
        <Copy />
      </Button>
      <Button
        variant="outline"
        size="icon"
        aria-label={`「${roadmap.name}」の名称と期間を編集`}
        onClick={() => setOriginal(roadmap)}
      >
        <Pencil />
      </Button>
    </li>
  );
}

// 作成・複製の後に一覧を更新し、新しいロードマップのマップへ進む。
// フック側のonSuccessで待つと、画面が移るまでisPendingが続き、再送信を防げる。
const useOpenNewRoadmap = (scope: Scope) => {
  const queryClient = useQueryClient();
  const router = useRouter();
  return {
    onMutate: () => router.state.location.pathname,
    onSuccess: async (response: { data: Roadmap }, _variables: unknown, startedAt: string) => {
      await invalidateRoadmaps(queryClient, scope.workspaceId, scope.projectId);
      // 応答を待つ間に別の画面へ移っていたら、連れ戻さない。
      if (router.state.location.pathname !== startedAt) return;
      await router.navigate({
        to: "/w/$workspaceId/p/$projectId/r/$roadmapId/map",
        params: { ...scope, roadmapId: response.data.id },
      });
    },
  };
};

export function RoadmapManager({ workspaceId, projectId }: Scope) {
  const scope = { workspaceId, projectId };
  const roadmaps = useListRoadmaps(workspaceId, projectId);
  const create = useCreateRoadmap({ mutation: useOpenNewRoadmap(scope) });
  const listId = useId();
  const createId = useId();

  const submitCreate = (name: string, period: RoadmapPeriod) =>
    create.mutate({ workspaceId, projectId, data: { name, ...period } });

  if (roadmaps.isPending) return <LoadingState />;
  if (!roadmaps.data)
    return <ErrorState error={roadmaps.error} onRetry={() => roadmaps.refetch()} />;

  const items = roadmaps.data.status === 200 ? roadmaps.data.data.filter((r) => !r.archivedAt) : [];

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="roadmap-hero">
        <p className="mb-4 flex items-center gap-2 text-[11px] font-semibold tracking-[0.16em] text-indigo">
          <BookOpen className="size-4" aria-hidden /> LEARN AT YOUR OWN PACE
        </p>
        <h1 className="text-2xl font-bold leading-relaxed md:text-3xl">
          なりたい自分への道を、描こう。
        </h1>
        <p className="mt-3 max-w-xl text-sm leading-7 text-muted-foreground">
          資格の合格も、新しいスキルも。目標までの道のりを小さなステップに分けて、自分やチームのペースで進めましょう。
        </p>
        <div className="mt-6 flex flex-wrap gap-x-6 gap-y-3 text-xs font-medium text-indigo">
          <span className="flex items-center gap-2">
            <Target className="size-4" aria-hidden />
            目標を決める
          </span>
          <span className="flex items-center gap-2">
            <MapIcon className="size-4" aria-hidden />
            学びの道筋をつくる
          </span>
          <span className="flex items-center gap-2">
            <ArrowRight className="size-4" aria-hidden />
            一歩ずつ進める
          </span>
        </div>
      </div>
      {roadmaps.error && (
        <RefetchNotice error={roadmaps.error} onRetry={() => void roadmaps.refetch()} />
      )}
      {items.length === 0 ? (
        <div className="rounded-md border bg-surface">
          <EmptyState
            title="ロードマップがまだありません"
            description="まずは、たどり着きたい目標を一つ決めてみましょう。"
          />
        </div>
      ) : (
        <section aria-labelledby={listId} className="overflow-hidden rounded-md border bg-surface">
          <h2
            id={listId}
            className="flex items-center gap-2 border-b bg-surface-sunken px-4 py-3 text-xs font-semibold text-muted-foreground"
          >
            取り組んでいるロードマップ
            <span className="rounded-full bg-surface-subtle px-[7px] text-[11px]">
              {items.length}
            </span>
          </h2>
          <ul className="divide-y">
            {items.map((roadmap, index) => (
              <RoadmapRow key={roadmap.id} roadmap={roadmap} scope={scope} index={index} />
            ))}
          </ul>
        </section>
      )}
      <section
        aria-labelledby={createId}
        className="flex flex-col gap-5 rounded-lg border bg-surface p-6"
      >
        <div>
          <h2 id={createId} className="text-sm font-bold">
            次は、何を目指しますか？
          </h2>
          <p className="mt-1 text-xs text-subtle-foreground">
            達成したい目標に名前をつけましょう。作成後に、必要な学習ステップを追加できます。
          </p>
        </div>
        <NameField
          label="達成したい目標"
          submitLabel="ロードマップを作成"
          pending={create.isPending}
          error={create.error ? failureMessage(create.error) : null}
          onSubmit={submitCreate}
        />
      </section>
    </div>
  );
}
