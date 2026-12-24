import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import {
  ChevronRight,
  CircleAlert,
  Copy,
  Map as MapIcon,
  Pencil,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useId, useRef, useState } from "react";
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
import { fieldClass } from "@roadmapper/ui/lib/field";
import { cn } from "@roadmapper/ui/lib/utils";

type Scope = { workspaceId: string; projectId: string };

// 保存失敗時は入力を保持し、検証エラーは項目に、それ以外はフォーム全体に表示する。
const serverMessage = (error: unknown, ...paths: string[]) =>
  error instanceof ApiError && error.isValidationFailed
    ? error.details.find((detail) => paths.includes(detail.path))?.message
    : undefined;

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} role="alert" className="flex items-center gap-1 text-[13px] text-danger">
      <CircleAlert aria-hidden className="size-3.5 shrink-0" />
      {children}
    </p>
  );
}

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
  // 保存に失敗した原因。
  error: unknown;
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
  const [invalid, setInvalid] = useState<{ name?: string; period?: string }>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const nameErrorId = useId();
  const periodErrorId = useId();
  const nameError = invalid.name ?? serverMessage(error, "/name");
  const periodError = invalid.period ?? serverMessage(error, "/startDate", "/dueDate");
  // 項目に結びつけられない失敗は、フォーム全体に出す。
  const formError = error && !nameError && !periodError ? apiErrorMessage(error) : null;

  return (
    <form
      // 作成フォームは縦に積み、一覧の中の編集・複製では入力欄の右に操作を並べる。
      className={cn("flex flex-wrap items-start gap-3", !onCancel && "flex-col items-stretch")}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const result = validateRoadmapName(value);
        const dateError = validateRoadmapPeriod(period);
        setInvalid({
          name: result.ok ? undefined : result.message,
          period: dateError ?? undefined,
        });
        // 最初の不正な欄へフォーカスする。
        if (!result.ok) nameRef.current?.focus();
        else if (dateError)
          event.currentTarget.querySelector<HTMLInputElement>('input[type="date"]')?.focus();
        else onSubmit(result.name, period);
      }}
    >
      <div
        className={cn("flex min-w-0 flex-1 flex-col gap-1.5", onCancel && "basis-full sm:basis-0")}
      >
        <label htmlFor={inputId} className={label ? "text-[13px] font-semibold" : "sr-only"}>
          {label ?? "ロードマップの名称"}
        </label>
        <input
          id={inputId}
          ref={nameRef}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && onCancel && !pending) {
              event.preventDefault();
              onCancel();
            }
          }}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? nameErrorId : undefined}
          autoFocus={onCancel !== undefined}
          placeholder="例：TOEIC 800点を目指す"
          className={cn(fieldClass, "w-full")}
        />
        {nameError && <FieldError id={nameErrorId}>{nameError}</FieldError>}
        {!onCancel && (
          <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="目標の例">
            {["TOEIC 800点を目指す", "基本情報技術者に合格する", "チームで英会話を身につける"].map(
              (example) => (
                <button
                  key={example}
                  type="button"
                  disabled={pending}
                  className="rounded-full border border-border-strong px-3 py-1 text-xs text-muted-foreground transition-colors hover:border-indigo hover:text-indigo"
                  onClick={() => setValue(example)}
                >
                  {example}
                </button>
              ),
            )}
          </div>
        )}
        {withPeriod && (
          <PeriodFields
            value={period}
            onChange={setPeriod}
            disabled={pending}
            errorId={periodError ? periodErrorId : undefined}
          />
        )}
        {periodError && <FieldError id={periodErrorId}>{periodError}</FieldError>}
        {formError ? (
          <FieldError id={`${inputId}-failure`}>{formError}</FieldError>
        ) : (
          !nameError &&
          !periodError &&
          hint && <p className="text-[13px] text-muted-foreground">{hint}</p>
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
      </div>
      <div className={cn("flex gap-2", onCancel ? label && "sm:pt-[26px]" : "[&>button]:flex-1")}>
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

function RoadmapRow({ roadmap, scope }: { roadmap: Roadmap; scope: Scope }) {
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
      <li className="bg-surface-sunken p-5">
        <NameField
          key={original.version}
          initial={original.name}
          initialPeriod={original}
          hint="Enterで保存、Escでキャンセル"
          submitLabel="保存"
          pending={update.isPending || reloading}
          error={failure}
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
      <li className="bg-surface-sunken p-5">
        <NameField
          initial={duplicateRoadmapName(roadmap.name)}
          label={`「${roadmap.name}」を複製`}
          hint="学習ステップの内容と順序を写し、すべて未着手から始めます。担当者・日付・学習メモは写しません。"
          submitLabel="複製する"
          withPeriod={false}
          pending={duplicate.isPending}
          error={duplicate.error}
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
    // 行のどこを押しても開けるよう、名称のリンクを行全体に広げる。複製・編集はその上に置く。
    <li className="relative flex items-center gap-1 py-4 pr-3 pl-5 transition-colors hover:bg-surface-sunken sm:pr-4">
      <div className="min-w-0 flex-1 pr-2">
        <Link
          to="/w/$workspaceId/p/$projectId/r/$roadmapId/map"
          params={{ ...scope, roadmapId: roadmap.id }}
          className="line-clamp-2 text-base font-semibold break-words after:absolute after:inset-0 hover:text-indigo"
        >
          {roadmap.name}
        </Link>
        <p className="mt-0.5 text-[13px] break-keep text-muted-foreground">
          {roadmapPeriodLabel(roadmap)}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="relative text-muted-foreground"
        aria-label={`「${roadmap.name}」を複製`}
        onClick={() => setDuplicating(true)}
      >
        <Copy />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="relative text-muted-foreground"
        aria-label={`「${roadmap.name}」の名称と期間を編集`}
        onClick={() => setOriginal(roadmap)}
      >
        <Pencil />
      </Button>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-subtle-foreground" />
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
    <div className="page-split">
      <div className="space-y-4">
        {roadmaps.error && (
          <RefetchNotice error={roadmaps.error} onRetry={() => void roadmaps.refetch()} />
        )}
        {items.length === 0 ? (
          <div className="rounded-lg border bg-surface">
            <EmptyState
              icon={<MapIcon />}
              title="ロードマップがまだありません"
              description="たどり着きたい目標を一つ決めて、名前をつけるところから始めましょう。資格の合格も、新しいスキルも、小さなステップに分けて進められます。"
            />
          </div>
        ) : (
          <section aria-labelledby={listId}>
            <h2 id={listId} className="mb-3 flex items-baseline gap-2 text-base font-bold">
              取り組んでいるロードマップ
              <span className="text-[13px] font-normal text-muted-foreground tabular-nums">
                {items.length}
              </span>
            </h2>
            <ul className="divide-y overflow-hidden rounded-lg border bg-surface">
              {items.map((roadmap) => (
                <RoadmapRow key={roadmap.id} roadmap={roadmap} scope={scope} />
              ))}
            </ul>
          </section>
        )}
      </div>
      <section
        aria-labelledby={createId}
        className="flex flex-col gap-4 rounded-lg border bg-surface p-5"
      >
        <div>
          <h2 id={createId} className="text-base font-bold">
            新しいロードマップ
          </h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            達成したい目標に名前をつけます。学習ステップは作成後に追加できます。
          </p>
        </div>
        <NameField
          label="達成したい目標"
          submitLabel="ロードマップを作成"
          pending={create.isPending}
          error={create.error}
          onSubmit={submitCreate}
        />
      </section>
    </div>
  );
}
