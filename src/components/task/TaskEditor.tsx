import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  CircleAlert,
  CircleDot,
  Flag,
  RefreshCw,
  Trash2,
  TriangleAlert,
  User,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { invalidateTasks } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import { roadmapTasksOptions } from "@/api/roadmap-tasks";
import { useDeleteTask, useGetTask } from "@/api/generated/endpoints/tasks/tasks";
import { createTaskOperation, updateTaskOperation } from "@/api/task-operations";
import type { Task, TaskCreate, TaskStatus, TaskUpdate } from "@roadmapper/api-contract/models";
import { ApiError } from "@/api/http";
import {
  initialTaskInput,
  isTaskInputChanged,
  taskFieldError,
  taskInput,
  taskPatch,
  validateTaskInput,
  withKnownLabels,
} from "@roadmapper/domain/task-editor";
import {
  PRIORITY_LABEL,
  STATUS_LABEL,
  TASK_PRIORITIES,
  TASK_STATUSES,
  progressPercent,
} from "@roadmapper/domain/task";
import { useReadOnly } from "@/hooks/use-my-role";
import { useWorkspaceOptions } from "@/hooks/use-workspace-options";
import { keepFocus } from "@/lib/keep-focus";
import { selectTask } from "@/webmcp/screen-state";
import { ErrorState, LoadingState, Notice, RefetchNotice } from "@/components/state/StateViews";
import { LabelManager } from "./LabelManager";
import { TaskComments } from "./TaskComments";
import { Button } from "@roadmapper/ui/components/ui/button";
import { fieldClass } from "@roadmapper/ui/lib/field";
import { cn } from "@roadmapper/ui/lib/utils";

export type TaskScope = { workspaceId: string; roadmapId: string };
export type EditorSelection = { taskId: string } | { status: TaskStatus };

const taskTitle = (id: string | null | undefined) =>
  id ? document.querySelector<HTMLElement>(`[data-task-title="${id}"]`) : null;

function Modal({
  title,
  children,
  onClose,
  busy,
  confirm,
  returnFocus,
}: {
  title: string;
  children: ReactNode;
  // 閉じる操作の要求。変更があれば確認を挟むため、すぐに閉じるとは限らない。
  onClose: () => void;
  busy: boolean;
  confirm: ReactNode;
  // 閉じた後のフォーカス先。起動した部品を受け取る。
  returnFocus: (trigger: HTMLElement | null) => HTMLElement | null;
}) {
  const returnRef = useRef(returnFocus);
  useLayoutEffect(() => {
    returnRef.current = returnFocus;
  });
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const active = document.activeElement;
    const trigger = active instanceof HTMLElement && active !== document.body ? active : null;
    dialog.showModal();
    return () => {
      dialog.close();
      // 保存後の再描画は閉じた後に届き、起動した部品が作り直されることがある。
      keepFocus(() => returnRef.current(trigger));
    };
  }, []);
  // 保存中は入力欄が無効になりフォーカスがdialogの外へ外れるため、documentでEscapeを止める。
  useEffect(() => {
    if (!busy) return;
    const block = (event: KeyboardEvent) => {
      if (event.key === "Escape") event.preventDefault();
    };
    document.addEventListener("keydown", block, true);
    return () => document.removeEventListener("keydown", block, true);
  }, [busy]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="relative m-auto max-h-[90dvh] w-[min(40rem,calc(100%-2rem))] overflow-auto overscroll-contain rounded-xl max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none bg-surface p-0 text-foreground shadow-[0_16px_40px_#26362e33] backdrop:bg-[#26362e]/50"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      // cancelを止めても、続けてEscapeを押すとブラウザーが直接閉じることがある。
      // 画面の状態と食い違わないよう開き直し、通常の閉じる操作として扱う。
      onClose={(event) => {
        const dialog = event.currentTarget;
        if (dialog.open || !dialog.isConnected) return;
        dialog.showModal();
        if (!busy) onClose();
      }}
    >
      <h2 id={titleId} className="px-6 pt-5 pr-14 text-lg font-bold">
        {title}
      </h2>
      <div inert={confirm != null}>{children}</div>
      {/* 初期フォーカスがタイトル入力に当たるよう、閉じるボタンは内容の後に置く。 */}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="閉じる"
        className="absolute top-4 right-4"
        disabled={busy}
        onClick={onClose}
      >
        <X aria-hidden />
      </Button>
      {confirm}
    </dialog>
  );
}

function DiscardConfirm({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const messageId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => keepRef.current?.focus(), []);
  return (
    <div
      role="alertdialog"
      aria-label="変更の破棄の確認"
      aria-describedby={messageId}
      className="sticky bottom-0 z-20 flex flex-wrap items-center justify-end gap-2 border-t border-amber/30 bg-amber-tint px-6 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]"
    >
      <p id={messageId} className="min-w-0 flex-1 basis-56 text-[13px] text-amber">
        入力した内容はまだ保存されていません。破棄して閉じますか？
      </p>
      <Button type="button" variant="outline" size="lg" ref={keepRef} onClick={onKeep}>
        編集を続ける
      </Button>
      <Button type="button" variant="destructive" size="lg" onClick={onDiscard}>
        破棄して閉じる
      </Button>
    </div>
  );
}

// 削除後のフォーカス先。次のカード、なければ前のカード、どちらもなければ「ステップを追加」。
// カードが消える前に、隣のタスクを覚えておく。
const focusAfterDelete = (taskId: string) => {
  const ids = [...document.querySelectorAll<HTMLElement>("[data-task-title]")].map(
    (element) => element.dataset.taskTitle,
  );
  const at = ids.indexOf(taskId);
  const neighbor = at < 0 ? undefined : (ids[at + 1] ?? ids[at - 1]);
  return () =>
    document.querySelector<HTMLElement>(`[data-task-title="${neighbor}"]`) ??
    document.querySelector<HTMLElement>("[data-add-task]");
};

function DeleteConfirm({
  scope,
  task,
  unsaved,
  onBusy,
  onKeep,
  onDeleted,
}: {
  scope: TaskScope;
  task: Task;
  // 削除すると失われる、保存していない入力やメモがあるか。
  unsaved: boolean;
  onBusy: (busy: boolean) => void;
  onKeep: () => void;
  onDeleted: (focusTarget: () => HTMLElement | null) => void;
}) {
  const messageId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => keepRef.current?.focus(), []);
  const client = useQueryClient();
  const remove = useDeleteTask();
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const submit = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    onBusy(true);
    try {
      const focusTarget = focusAfterDelete(task.id);
      await remove.mutateAsync({ ...scope, taskId: task.id });
      // 一覧の再取得に失敗しても、削除したカードを残さない。
      const { queryKey } = roadmapTasksOptions(scope.workspaceId, scope.roadmapId);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, (tasks) => tasks?.filter((item) => item.id !== task.id));
      await invalidateTasks(client, scope.workspaceId, scope.roadmapId);
      onDeleted(focusTarget);
    } catch {
      // 理由は remove.error で表示する。タスクと入力は残す。
    } finally {
      submitting.current = false;
      setPending(false);
      onBusy(false);
    }
  };
  return (
    <div
      role="alertdialog"
      aria-label="学習ステップの削除の確認"
      aria-describedby={messageId}
      className="sticky bottom-0 z-20 flex flex-wrap items-center justify-end gap-2 border-t border-danger/30 bg-danger-tint px-6 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]"
    >
      <div className="min-w-0 flex-1 basis-56 space-y-1 text-[13px] text-danger">
        <p id={messageId} className="break-words">
          「{task.title}」を削除しますか？学習メモも削除され、元に戻せません。
          {unsaved && "保存していない入力と書きかけのメモも失われます。"}
        </p>
        {remove.error && (
          <p role="alert" className="font-semibold">
            削除できませんでした。{apiErrorMessage(remove.error)}
          </p>
        )}
      </div>
      {/* 削除中もフォーカスをダイアログの中に残すため、disabledにはしない。 */}
      <Button
        type="button"
        variant="outline"
        size="lg"
        ref={keepRef}
        className="aria-disabled:opacity-50"
        aria-disabled={pending}
        onClick={() => {
          if (!submitting.current) onKeep();
        }}
      >
        やめる
      </Button>
      <Button
        type="button"
        variant="destructive"
        size="lg"
        className="aria-disabled:opacity-50"
        aria-disabled={pending}
        onClick={() => void submit()}
      >
        {pending ? "削除中…" : "削除する"}
      </Button>
    </div>
  );
}

export function TaskEditor({
  scope,
  selection,
  onClose,
}: {
  scope: TaskScope;
  selection: EditorSelection;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const [draft, setDraft] = useState("");
  const [asked, setAsked] = useState(false);
  const [deleting, setDeleting] = useState<Task | null>(null);
  const focusAfterClose = useRef<(() => HTMLElement | null) | null>(null);
  const readOnly = useReadOnly(scope.workspaceId);
  // 閲覧者は保存できないため、閉じる前の確認はしない。
  const dirty = !readOnly && (formDirty || draft.trim() !== "");
  // 確認の間に投稿が終わるなど、失う入力がなくなれば確認も消す。
  const confirming = asked && dirty;
  const asking = confirming || deleting !== null;
  const focused = useRef<Element | null>(null);
  // 開いている、または追加したタスク。起動した部品がなくなったら、このタスクのタイトルへ戻す。
  const taskId = useRef("taskId" in selection ? selection.taskId : null);
  // WebMCPの get_current_context が返す、選択中のタスク。
  const selectedTaskId = "taskId" in selection ? selection.taskId : null;
  useEffect(() => {
    if (selectedTaskId) return selectTask(selectedTaskId);
  }, [selectedTaskId]);
  const returnFocus = (trigger: HTMLElement | null) => {
    // 削除したときは、起動した部品ではなく隣のタスクへ移す。
    if (focusAfterClose.current) return focusAfterClose.current();
    if (trigger?.isConnected) return trigger;
    // 一覧の再取得に失敗するとタイトルもなくなるため、最後は追加ボタンへ戻す。
    return taskTitle(taskId.current) ?? document.querySelector<HTMLElement>("[data-add-task]");
  };
  // Escape・閉じる・キャンセルの共通処理。確認中のEscapeは編集に戻る。
  const requestClose = () => {
    if (deleting) setDeleting(null);
    else if (confirming) setAsked(false);
    else if (dirty) {
      focused.current = document.activeElement;
      setAsked(true);
    } else onClose();
  };
  // 確認の間は入力欄がinertになりフォーカスを失う。編集に戻ったら元の位置へ戻す。
  useEffect(() => {
    if (asking) return;
    if (focused.current instanceof HTMLElement) focused.current.focus();
    focused.current = null;
  }, [asking]);
  const form = {
    scope,
    onClose,
    onCancel: requestClose,
    onBusy: setBusy,
    onDirty: setFormDirty,
    onDelete: (task: Task) => {
      focused.current = document.activeElement;
      setDeleting(task);
    },
  };
  return (
    <Modal
      title={
        readOnly
          ? "学習ステップの内容"
          : "taskId" in selection
            ? "学習ステップを編集"
            : "学習ステップを追加"
      }
      busy={busy}
      returnFocus={returnFocus}
      onClose={requestClose}
      confirm={
        deleting ? (
          <DeleteConfirm
            scope={scope}
            task={deleting}
            unsaved={dirty}
            onBusy={setBusy}
            onKeep={() => setDeleting(null)}
            onDeleted={(focusTarget) => {
              focusAfterClose.current = focusTarget;
              onClose();
            }}
          />
        ) : confirming ? (
          <DiscardConfirm onKeep={() => setAsked(false)} onDiscard={onClose} />
        ) : null
      }
    >
      {"taskId" in selection ? (
        <TaskDetail {...form} taskId={selection.taskId} draft={draft} onDraft={setDraft} />
      ) : (
        <TaskForm
          {...form}
          status={selection.status}
          onCreated={(id) => {
            taskId.current = id;
          }}
        />
      )}
    </Modal>
  );
}

type FormProps = {
  scope: TaskScope;
  // 保存を終えて閉じる。
  onClose: () => void;
  // 保存せずに閉じることを求める。
  onCancel: () => void;
  onBusy: (busy: boolean) => void;
  onDirty: (dirty: boolean) => void;
  // 削除の確認を求める。
  onDelete: (task: Task) => void;
};

function TaskDetail({
  taskId,
  draft,
  onDraft,
  ...form
}: FormProps & { taskId: string; draft: string; onDraft: (value: string) => void }) {
  const { scope } = form;
  // フォームは開いた時点の値とversionを固定するため、キャッシュではなく取り直した内容で始める。
  const query = useGetTask(scope.workspaceId, scope.roadmapId, taskId, {
    query: { refetchOnMount: "always", networkMode: "always" },
  });
  const [revision, setRevision] = useState(0);
  const [savedWithDraft, setSavedWithDraft] = useState(false);
  // 保存中もメモは書ける。保存を始めた時点ではなく、終えた時点の下書きで閉じるかを決める。
  const latestDraft = useRef(draft);
  useEffect(() => {
    latestDraft.current = draft;
  }, [draft]);
  const [opened, setOpened] = useState(false);
  if (!opened && query.isSuccess && query.isFetchedAfterMount) setOpened(true);
  // 一度開いたら、以後の再取得が失敗しても入力中のフォームを残す。
  if (!opened && !query.error) return <LoadingState />;
  if (!opened || !query.data)
    return (
      <div className="px-6 pb-6">
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      </div>
    );
  if (query.data.status !== 200) return null;
  return (
    <>
      {query.error && (
        <div className="px-6 pt-2 pb-3">
          <RefetchNotice error={query.error} onRetry={() => void query.refetch()} />
        </div>
      )}
      {savedWithDraft && draft.trim() !== "" && (
        <div className="px-6 pt-2 pb-3">
          <Notice tone="info" role="status">
            学習ステップを保存しました。書きかけの学習メモは、まだ投稿していません。
          </Notice>
        </div>
      )}
      <TaskForm
        {...form}
        key={revision}
        task={query.data.data}
        onClose={() => {
          // 書きかけの学習メモがあれば、保存後の内容で開いたままにして失わせない。
          if (latestDraft.current.trim() === "") form.onClose();
          else {
            setSavedWithDraft(true);
            setRevision((value) => value + 1);
          }
        }}
        onReload={async () => {
          const result = await query.refetch();
          if (result.isSuccess) setRevision((value) => value + 1);
        }}
      />
      <TaskComments path={{ ...scope, taskId }} draft={draft} onDraft={onDraft} />
    </>
  );
}

// 呼ぶと数が1増え、返した関数で戻る。1つでも残っていれば true。
function useHeld() {
  const [count, setCount] = useState(0);
  const hold = useCallback(() => {
    setCount((value) => value + 1);
    return () => setCount((value) => value - 1);
  }, []);
  return [count > 0, hold] as const;
}

function TaskForm({
  scope,
  task,
  status = "todo",
  onClose,
  onCancel,
  onBusy,
  onDirty,
  onDelete,
  onReload,
  onCreated,
}: FormProps & {
  task?: Task;
  status?: TaskStatus;
  onReload?: () => Promise<void>;
  onCreated?: (taskId: string) => void;
}) {
  // 再取得でフォームを自動的に置き換えず、編集開始時のversionと値を保持する。
  const [original] = useState(task);
  const [initial] = useState<TaskCreate>(() => (task ? taskInput(task) : initialTaskInput(status)));
  const [input, setInput] = useState(initial);
  const [labelDraft, holdLabelDraft] = useHeld();
  const [labelRequest, holdLabelRequest] = useHeld();
  // ラベルの入力が残っていて保存を止めた。残りがなくなれば案内も消す。
  const [draftBlocked, setDraftBlocked] = useState(false);
  const [labelPanelOpen, setLabelPanelOpen] = useState(false);
  if (draftBlocked && !labelDraft) setDraftBlocked(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [reloading, setReloading] = useState(false);
  const submitting = useRef(false);
  const formId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (data: TaskCreate) => createTaskOperation(client, scope, data),
  });
  const update = useMutation({
    mutationFn: ({ current, data }: { current: Task; data: TaskUpdate }) =>
      updateTaskOperation(client, scope, current, data),
  });
  const options = useWorkspaceOptions(scope.workspaceId);
  const readOnly = useReadOnly(scope.workspaceId);
  const known =
    options.isPending || options.error
      ? undefined
      : new Set(options.labels.map((label) => label.id));
  const dirty =
    labelDraft ||
    isTaskInputChanged(withKnownLabels(initial, known), withKnownLabels(input, known));
  // 入力の直後にEscapeを押しても破棄を確認できるように、描画を待たずに伝える。
  useLayoutEffect(() => onDirty(dirty), [dirty, onDirty]);
  const failure = create.error ?? update.error;
  const pending = create.isPending || update.isPending || reloading;
  useEffect(() => {
    titleRef.current?.focus();
  }, []);
  const field = (key: keyof TaskCreate) => ({
    id: `${formId}-${key}`,
    "aria-invalid": errors[key] ? (true as const) : undefined,
    "aria-describedby": errors[key] ? `${formId}-${key}-error` : undefined,
  });
  const message = (key: keyof TaskCreate) =>
    errors[key] && (
      <p
        id={`${formId}-${key}-error`}
        role="alert"
        className="mt-1.5 flex items-start gap-1 text-[13px] text-danger"
      >
        <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
        {errors[key]}
      </p>
    );
  const change = <K extends keyof TaskCreate>(key: K, value: TaskCreate[K]) =>
    setInput((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    // 追加したラベルにチェックが入る前に保存しない。
    if (submitting.current || labelRequest || readOnly) return;
    // 閉じると失われるため、追加・保存していないラベルの入力があれば保存しない。
    if (labelDraft) {
      // 閉じている欄を開いてからフォーカスを移すため、先に描画する。
      flushSync(() => {
        setDraftBlocked(true);
        setLabelPanelOpen(true);
      });
      const draft = titleRef.current?.form?.querySelector<HTMLElement>("[data-label-draft]");
      draft?.focus();
      draft?.scrollIntoView({ block: "center" });
      return;
    }
    const result = validateTaskInput(input);
    if (!result.success) {
      const invalid = Object.fromEntries(
        result.error.issues.map((issue) => [
          String(issue.path[0]),
          taskFieldError(String(issue.path[0]), input),
        ]),
      );
      // 不正な欄の印を付けてから、最初の不正な欄へフォーカスする。
      flushSync(() => setErrors(invalid));
      titleRef.current?.form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    submitting.current = true;
    onBusy(true);
    // 保存後の再取得が終わるまで入力を止める。その間の入力は、閉じるときに失われる。
    setReloading(true);
    setErrors({});
    try {
      let data = result.data;
      let base = original;
      // ラベルを送るときは一覧を取り直し、開いた後に削除されたものを外す。
      if (original ? taskPatch(original, data).labelIds : data.labelIds?.length) {
        const saved = await options.refetchLabels();
        data = withKnownLabels(data, saved);
        base = original && withKnownLabels(original, saved);
      }
      if (base) await update.mutateAsync({ current: base, data: taskPatch(base, data) });
      else onCreated?.((await create.mutateAsync(data)).id);
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.isValidationFailed) {
        setErrors(
          Object.fromEntries(
            error.details.map((detail) => {
              const key = detail.path.split("/")[1];
              return [key, taskFieldError(key, input)];
            }),
          ),
        );
      }
    } finally {
      submitting.current = false;
      setReloading(false);
      onBusy(false);
    }
  };
  const inputClass = cn(fieldClass, "w-full");
  const labelClass = "mb-1.5 block text-[13px] font-semibold";
  const select = (icon: ReactNode, control: ReactNode) => (
    <span className="relative block [&>svg]:pointer-events-none [&>svg]:absolute [&>svg]:top-1/2 [&>svg]:size-3.5 [&>svg]:-translate-y-1/2 [&>svg]:text-subtle-foreground">
      {icon}
      {control}
      <ChevronDown aria-hidden className="right-3" />
    </span>
  );
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-4 px-6 pt-1 pb-4">
        <p className="text-[13px] text-muted-foreground">
          {readOnly
            ? `閲覧者のため、内容は変更できません。進捗 ${progressPercent(input.status ?? "todo")}%`
            : original
              ? `学習内容や予定を見直しましょう。進捗 ${progressPercent(input.status ?? "todo")}%`
              : "目標に向けて、無理なく取り組める一歩を決めましょう。"}
        </p>
        {failure && (
          <div
            role="alert"
            className={cn(
              "flex flex-wrap items-center gap-2.5 rounded-sm border px-3 py-2.5 text-[13px]",
              failure instanceof ApiError && failure.isVersionConflict
                ? "border-amber/30 bg-amber-tint text-amber"
                : "border-danger/25 bg-danger-tint text-danger",
            )}
          >
            <TriangleAlert aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{apiErrorMessage(failure)}</span>
            {failure instanceof ApiError && failure.isVersionConflict && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-amber/30 text-amber"
                disabled={pending}
                onClick={async () => {
                  setReloading(true);
                  onBusy(true);
                  try {
                    await onReload?.();
                  } finally {
                    setReloading(false);
                    onBusy(false);
                  }
                }}
              >
                <RefreshCw aria-hidden />
                最新の内容を読み込む（入力を置き換えます）
              </Button>
            )}
          </div>
        )}
        {options.isPending && (
          <Notice tone="progress" role="status">
            選択肢を読み込み中…
          </Notice>
        )}
        {options.error && (
          <Notice tone="error" role="alert">
            担当者・ラベルを取得できませんでした。
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto"
              onClick={() => {
                void client.invalidateQueries();
              }}
            >
              再試行
            </Button>
          </Notice>
        )}
        <fieldset disabled={pending || readOnly} className="space-y-4">
          <div>
            <label className={labelClass} htmlFor={`${formId}-title`}>
              学ぶこと・取り組むこと（必須）
            </label>
            <input
              {...field("title")}
              ref={titleRef}
              placeholder="例：参考書の第1章を読んで、練習問題を解く"
              className={inputClass}
              value={input.title}
              onChange={(e) => change("title", e.target.value)}
            />
            {message("title")}
          </div>
          <div>
            <label className={labelClass} htmlFor={`${formId}-description`}>
              説明
            </label>
            <textarea
              {...field("description")}
              className={cn(inputClass, "h-auto py-2.5 leading-normal")}
              rows={3}
              placeholder="使う教材や、どこまでできたら完了にするかを書いておきましょう"
              value={input.description ?? ""}
              onChange={(e) => change("description", e.target.value || null)}
            />
            {message("description")}
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3">
            <div className="max-sm:col-span-2">
              <label className={labelClass} htmlFor={`${formId}-assigneeId`}>
                担当者
              </label>
              {select(
                <User aria-hidden className="left-3" />,
                <select
                  {...field("assigneeId")}
                  className={cn(inputClass, "appearance-none pr-8 pl-9")}
                  disabled={options.isPending || !!options.error}
                  value={input.assigneeId ?? ""}
                  onChange={(e) => change("assigneeId", e.target.value || null)}
                >
                  <option value="">未割当</option>
                  {options.members.map(({ user }) => (
                    <option key={user.id} value={user.id}>
                      {user.name}
                    </option>
                  ))}
                </select>,
              )}
              {message("assigneeId")}
            </div>
            {(["startDate", "dueDate"] as const).map((key) => (
              <div key={key}>
                <label className={labelClass} htmlFor={`${formId}-${key}`}>
                  {key === "startDate" ? "開始日" : "期限"}
                </label>
                <input
                  {...field(key)}
                  type="date"
                  className={inputClass}
                  value={input[key] ?? ""}
                  onChange={(e) => change(key, e.target.value || null)}
                />
                {message(key)}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass} htmlFor={`${formId}-status`}>
                ステータス
              </label>
              {select(
                <CircleDot aria-hidden className="left-3" />,
                <select
                  {...field("status")}
                  className={cn(inputClass, "appearance-none pr-8 pl-9")}
                  value={input.status}
                  onChange={(e) => {
                    const value = TASK_STATUSES.find((s) => s === e.target.value);
                    if (value) change("status", value);
                  }}
                >
                  {TASK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>,
              )}
            </div>
            <div>
              <label className={labelClass} htmlFor={`${formId}-priority`}>
                優先度
              </label>
              {select(
                <Flag aria-hidden className="left-3" />,
                <select
                  {...field("priority")}
                  className={cn(inputClass, "appearance-none pr-8 pl-9")}
                  value={input.priority}
                  onChange={(e) => {
                    const value = TASK_PRIORITIES.find((p) => p === e.target.value);
                    if (value) change("priority", value);
                  }}
                >
                  {TASK_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_LABEL[p]}
                    </option>
                  ))}
                </select>,
              )}
            </div>
          </div>
          <fieldset disabled={options.isPending || !!options.error}>
            <legend className={labelClass}>ラベル</legend>
            <div className="flex flex-wrap gap-2">
              {options.labels.map((label) => {
                const checked = input.labelIds?.includes(label.id) ?? false;
                return (
                  <label
                    key={label.id}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] pointer-coarse:min-h-11 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                      checked
                        ? "border-indigo bg-indigo-tint font-semibold text-indigo"
                        : "border-border-strong text-muted-foreground",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="size-3.5 accent-indigo"
                      checked={checked}
                      onChange={(e) =>
                        change(
                          "labelIds",
                          e.target.checked
                            ? [...(input.labelIds ?? []), label.id]
                            : input.labelIds?.filter((id) => id !== label.id),
                        )
                      }
                    />
                    <span
                      aria-hidden
                      className="size-[7px] rounded-full"
                      style={{ backgroundColor: label.color }}
                    />
                    {label.name}
                  </label>
                );
              })}
              {!options.isPending && !options.error && options.labels.length === 0 && (
                <span className="text-xs text-subtle-foreground">ラベルがありません</span>
              )}
            </div>
            {message("labelIds")}
            {!readOnly && (
              <LabelManager
                workspaceId={scope.workspaceId}
                labels={options.labels}
                holdDraft={holdLabelDraft}
                holdRequest={holdLabelRequest}
                requesting={labelRequest}
                blocked={draftBlocked}
                open={labelPanelOpen}
                onOpenChange={setLabelPanelOpen}
                onCreated={(id) =>
                  setInput((current) => ({
                    ...current,
                    labelIds: [...(current.labelIds ?? []), id],
                  }))
                }
              />
            )}
          </fieldset>
        </fieldset>
      </div>
      {!readOnly && (
        <div className="sticky bottom-0 z-10 flex justify-end gap-2 border-t bg-surface px-6 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
          {original && (
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="mr-auto text-danger"
              disabled={pending}
              onClick={() => onDelete(original)}
            >
              <Trash2 aria-hidden />
              削除
            </Button>
          )}
          <Button type="button" variant="outline" size="lg" disabled={pending} onClick={onCancel}>
            キャンセル
          </Button>
          <Button
            type="submit"
            size="lg"
            className="px-4 aria-disabled:opacity-50"
            disabled={pending || options.isPending || !!options.error}
            // disabledにするとフォーカスが外れるため、押せないことだけを伝えてsubmitで止める。
            aria-disabled={labelRequest || undefined}
          >
            {pending ? "保存中…" : original ? "保存" : "作成"}
          </Button>
        </div>
      )}
    </form>
  );
}
