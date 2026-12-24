import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import {
  Archive,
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
import { keepFocus, keepFocusAfterSave } from "@/lib/keep-focus";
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
import { useListProjects } from "@/api/generated/endpoints/projects/projects";
import { ApiError } from "@/api/http";
import { ArchivedList, ArchiveResult } from "@/components/state/Archive";
import { useArchiveRoadmap } from "@/hooks/use-archive";
import { useReadOnly } from "@/hooks/use-my-role";
import { ReadOnlyNotice } from "@/components/state/ReadOnlyNotice";
import { EmptyState, ErrorState, LoadingState, RefetchNotice } from "@/components/state/StateViews";
import { Button } from "@roadmapper/ui/components/ui/button";
import {
  duplicateRoadmapName,
  roadmapPeriodLabel,
  validateRoadmapDescription,
  validateRoadmapName,
  validateRoadmapPeriod,
  type RoadmapPeriod,
} from "@roadmapper/domain/roadmap";
import { ArchivedProjectNotice } from "./ArchivedNotices";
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
  initialDescription,
  initialPeriod,
  label,
  hint,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
  onReload,
  withDetails = true,
}: {
  initial?: string;
  initialDescription?: string | null;
  initialPeriod?: Partial<RoadmapPeriod>;
  label?: string;
  hint?: string;
  submitLabel: string;
  pending: boolean;
  // 保存に失敗した原因。
  error: unknown;
  onSubmit: (name: string, details: RoadmapPeriod & { description: string | null }) => void;
  onCancel?: () => void;
  // 競合したときだけ渡す。入力を最新の内容に置き換える。
  onReload?: () => void;
  // 説明と期間の欄。複製では名称だけを入力する。
  withDetails?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const [period, setPeriod] = useState<RoadmapPeriod>({
    startDate: initialPeriod?.startDate ?? null,
    dueDate: initialPeriod?.dueDate ?? null,
  });
  const [invalid, setInvalid] = useState<{ name?: string; description?: string; period?: string }>(
    {},
  );
  const [description, setDescription] = useState(initialDescription ?? "");
  const nameRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const inputId = useId();
  const nameErrorId = useId();
  const descriptionId = useId();
  const periodErrorId = useId();
  const nameError = invalid.name ?? serverMessage(error, "/name");
  const descriptionError = invalid.description ?? serverMessage(error, "/description");
  const periodError = invalid.period ?? serverMessage(error, "/startDate", "/dueDate");
  // 項目に結びつけられない失敗は、フォーム全体に出す。
  const fieldError = nameError ?? descriptionError ?? periodError;
  const formError = error && !fieldError ? apiErrorMessage(error) : null;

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
        const described = validateRoadmapDescription(description);
        setInvalid({
          name: result.ok ? undefined : result.message,
          description: described.ok ? undefined : described.message,
          period: dateError ?? undefined,
        });
        // 最初の不正な欄へフォーカスする。
        if (!result.ok) nameRef.current?.focus();
        else if (!described.ok) descriptionRef.current?.focus();
        else if (dateError)
          event.currentTarget.querySelector<HTMLInputElement>('input[type="date"]')?.focus();
        else onSubmit(result.name, { ...period, description: described.description });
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
        {withDetails && (
          <>
            <label htmlFor={descriptionId} className="mt-1.5 text-[13px] font-semibold">
              説明（任意）
            </label>
            <textarea
              id={descriptionId}
              ref={descriptionRef}
              rows={4}
              value={description}
              disabled={pending}
              onChange={(event) => {
                setInvalid((current) => ({ ...current, description: undefined }));
                setDescription(event.target.value);
              }}
              aria-invalid={descriptionError ? true : undefined}
              aria-describedby={`${descriptionId}-${descriptionError ? "error" : "hint"}`}
              placeholder="例：目標の狙いや、使う教材"
              className={cn(fieldClass, "h-auto w-full py-2.5 leading-normal")}
            />
            {descriptionError ? (
              <FieldError id={`${descriptionId}-error`}>{descriptionError}</FieldError>
            ) : (
              <p id={`${descriptionId}-hint`} className="text-xs text-muted-foreground">
                2000文字まで。改行もそのまま表示します。
              </p>
            )}
            <PeriodFields
              value={period}
              onChange={setPeriod}
              disabled={pending}
              errorId={periodError ? periodErrorId : undefined}
            />
          </>
        )}
        {periodError && <FieldError id={periodErrorId}>{periodError}</FieldError>}
        {formError ? (
          <FieldError id={`${inputId}-failure`}>{formError}</FieldError>
        ) : (
          !fieldError && hint && <p className="text-[13px] text-muted-foreground">{hint}</p>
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

function RoadmapRow({
  roadmap,
  scope,
  canDuplicate,
  readOnly,
  archiving,
  onArchive,
}: {
  roadmap: Roadmap;
  scope: Scope;
  canDuplicate: boolean;
  readOnly: boolean;
  archiving: boolean;
  onArchive: () => void;
}) {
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
  const editRef = useRef<HTMLButtonElement>(null);
  const editorRef = useRef<HTMLLIElement>(null);
  const duplicateRef = useRef<HTMLButtonElement>(null);
  const closeEditor = () => {
    keepFocus(() => editRef.current);
    setOriginal(null);
  };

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

  if (original && !readOnly) {
    return (
      <li ref={editorRef} className="bg-surface-sunken p-5">
        <NameField
          key={original.version}
          initial={original.name}
          initialDescription={original.description}
          initialPeriod={original}
          hint="名称の欄はEnterで保存、Escでキャンセル"
          submitLabel="保存"
          pending={update.isPending || reloading}
          error={failure}
          onReload={conflict ? () => void reload() : undefined}
          onCancel={() => {
            update.reset();
            setReloadError(null);
            closeEditor();
          }}
          onSubmit={(name, details) => {
            setReloadError(null);
            update.mutate(
              {
                workspaceId: scope.workspaceId,
                roadmapId: roadmap.id,
                data: { version: original.version, name, ...details },
              },
              {
                onSuccess: (response) => {
                  if (response.status === 200) {
                    queryClient.setQueryData(
                      getGetRoadmapQueryKey(scope.workspaceId, roadmap.id),
                      response,
                    );
                  }
                  keepFocusAfterSave(() => editRef.current, editorRef.current);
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

  // 複製中にプロジェクトがアーカイブされたら、フォームも閉じる。
  if (duplicating && canDuplicate && !readOnly) {
    return (
      <li className="bg-surface-sunken p-5">
        <NameField
          initial={duplicateRoadmapName(roadmap.name)}
          label={`「${roadmap.name}」を複製`}
          hint="学習ステップの内容と順序を写し、すべて未着手から始めます。担当者・日付・学習メモは写しません。"
          submitLabel="複製する"
          withDetails={false}
          pending={duplicate.isPending}
          error={duplicate.error}
          onCancel={() => {
            duplicate.reset();
            keepFocus(() => duplicateRef.current);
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
      {canDuplicate && !readOnly && (
        <Button
          ref={duplicateRef}
          variant="ghost"
          size="icon"
          className="relative text-muted-foreground"
          aria-label={`「${roadmap.name}」を複製`}
          onClick={() => setDuplicating(true)}
        >
          <Copy />
        </Button>
      )}
      {!readOnly && (
        <>
          <Button
            ref={editRef}
            variant="ghost"
            size="icon"
            className="relative text-muted-foreground"
            aria-label={`「${roadmap.name}」の名称・説明・期間を編集`}
            onClick={() => setOriginal(roadmap)}
          >
            <Pencil />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            // 無効の間もクリックを受け止め、下の行のリンクへ抜けないようにする。
            className="relative text-muted-foreground disabled:pointer-events-auto"
            aria-label={`「${roadmap.name}」をアーカイブ`}
            disabled={archiving}
            onClick={onArchive}
          >
            <Archive />
          </Button>
        </>
      )}
      <ChevronRight aria-hidden className="size-4 shrink-0 text-subtle-foreground max-sm:hidden" />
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
  const projects = useListProjects(workspaceId);
  const project = projects.data?.data.find((item) => item.id === projectId);
  // アーカイブ済みのプロジェクトで作ると見えなくなるため、作成と複製は出さない。
  const active = !project?.archivedAt;
  const readOnly = useReadOnly(workspaceId);
  const canCreate = active && !readOnly;
  const archive = useArchiveRoadmap(workspaceId, projectId);
  const setArchived = (roadmap: Roadmap, archived: boolean) =>
    archive.mutate({
      workspaceId,
      roadmapId: roadmap.id,
      data: { version: roadmap.version, archived },
    });

  const submitCreate = (name: string, details: RoadmapPeriod & { description: string | null }) =>
    create.mutate({ workspaceId, projectId, data: { name, ...details } });

  if (roadmaps.isPending) return <LoadingState />;
  if (!roadmaps.data)
    return <ErrorState error={roadmaps.error} onRetry={() => roadmaps.refetch()} />;

  const all = roadmaps.data.status === 200 ? roadmaps.data.data : [];
  const items = all.filter((r) => !r.archivedAt);
  const archived = all.filter((r) => r.archivedAt);

  return (
    <div className={cn(canCreate && "page-split")}>
      <div className="space-y-4">
        {readOnly && <ReadOnlyNotice />}
        {project && <ArchivedProjectNotice key={project.id} project={project} />}
        <ArchiveResult done={archive.data?.data} error={archive.error} />
        {roadmaps.error && (
          <RefetchNotice error={roadmaps.error} onRetry={() => void roadmaps.refetch()} />
        )}
        {items.length === 0 ? (
          <div className="rounded-lg border bg-surface">
            <EmptyState
              icon={<MapIcon />}
              title={
                archived.length
                  ? "取り組んでいるロードマップはありません"
                  : "ロードマップがまだありません"
              }
              description={
                readOnly
                  ? "編集できるメンバーが作成すると、ここに表示されます。"
                  : archived.length
                    ? "アーカイブ済みのロードマップは、下の一覧から復元できます。"
                    : "たどり着きたい目標を一つ決めて、名前をつけるところから始めましょう。資格の合格も、新しいスキルも、小さなステップに分けて進められます。"
              }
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
                <RoadmapRow
                  key={roadmap.id}
                  roadmap={roadmap}
                  scope={scope}
                  canDuplicate={active}
                  readOnly={readOnly}
                  archiving={archive.isPending}
                  onArchive={() => setArchived(roadmap, true)}
                />
              ))}
            </ul>
          </section>
        )}
        <ArchivedList
          title="アーカイブ済みのロードマップ"
          items={archived}
          pending={archive.isPending}
          restore={readOnly ? undefined : (roadmap) => setArchived(roadmap, false)}
          renderItem={(roadmap) => (
            <Link
              to="/w/$workspaceId/p/$projectId/r/$roadmapId/map"
              params={{ ...scope, roadmapId: roadmap.id }}
              className="block py-1 font-semibold hover:text-indigo hover:underline"
            >
              {roadmap.name}
            </Link>
          )}
        />
      </div>
      {canCreate && (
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
      )}
    </div>
  );
}
