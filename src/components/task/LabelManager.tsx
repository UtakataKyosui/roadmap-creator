import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { cacheLabel, invalidateLabels, removeCachedLabel } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import {
  useCreateLabel,
  useDeleteLabel,
  useUpdateLabel,
} from "@/api/generated/endpoints/labels/labels";
import { ApiError } from "@/api/http";
import type { Label, LabelInput } from "@roadmapper/api-contract/models";
import { Button } from "@roadmapper/ui/components/ui/button";
import { isFocusUnmoved } from "@/lib/keep-focus";
import { fieldClass } from "@roadmapper/ui/lib/field";
import { cn } from "@roadmapper/ui/lib/utils";

const DEFAULT_COLOR = "#347359";

const failureMessage = (error: unknown) =>
  error instanceof ApiError && error.isValidationFailed
    ? (error.details[0]?.message ?? apiErrorMessage(error))
    : apiErrorMessage(error);

// 呼ぶと数に加わり、返した関数で外れる。
type Hold = () => () => void;

// タスクの編集画面の中でラベルを作成・変更・削除する。タスクの保存とは独立して、すぐに反映する。
export function LabelManager({
  workspaceId,
  labels,
  onCreated,
  holdDraft,
  holdRequest,
  requesting,
  blocked,
  open,
  onOpenChange,
}: {
  workspaceId: string;
  labels: Label[];
  onCreated: (labelId: string) => void;
  // 追加していない名前や、保存していない変更がある間だけ呼ぶ。閉じる前の確認に使う。
  holdDraft: Hold;
  // 追加・変更・削除の通信中に呼ぶ。その間はタスクを保存しない。
  holdRequest: Hold;
  requesting: boolean;
  // 追加・保存していない入力があり、タスクの保存を止めた。
  blocked: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const panelId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const create = useCreateLabelAndRefresh(workspaceId);
  return (
    <div className="mt-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-2.5 text-muted-foreground aria-disabled:opacity-50"
        aria-expanded={open}
        aria-controls={panelId}
        // 通信中に閉じると、失敗の理由が見えなくなる。
        aria-disabled={requesting || undefined}
        onClick={() => {
          if (!requesting) onOpenChange(!open);
        }}
      >
        <Tags aria-hidden />
        ラベルを作成・管理
      </Button>
      {/* 閉じても入力途中の内容を残すため、外さずに隠す。 */}
      <div
        id={panelId}
        hidden={!open}
        role="group"
        aria-label="ラベルの作成と管理"
        className="mt-1 space-y-2 rounded-sm border bg-surface-sunken p-3"
      >
        {labels.length > 0 && (
          <ul className="divide-y">
            {labels.map((label) => (
              <LabelRow
                key={label.id}
                workspaceId={workspaceId}
                label={label}
                holdDraft={holdDraft}
                holdRequest={holdRequest}
                blocked={blocked}
                // 行が消えるため、追加の入力欄へフォーカスを移す。
                onDeleted={() => nameRef.current?.focus()}
              />
            ))}
          </ul>
        )}
        <LabelForm
          nameRef={nameRef}
          nameLabel="新しいラベル名"
          submitLabel="追加"
          holdDraft={holdDraft}
          holdRequest={holdRequest}
          blocked={blocked}
          onSubmit={async (data) => onCreated((await create(data)).id)}
        />
        <p className="text-xs text-subtle-foreground">
          ラベルはワークスペースで共有します。追加・変更・削除はすぐに反映されます。
        </p>
      </div>
    </div>
  );
}

function useCreateLabelAndRefresh(workspaceId: string) {
  const client = useQueryClient();
  const create = useCreateLabel({
    mutation: {
      onSuccess: (response) => cacheLabel(client, workspaceId, response.data),
      onError: () => invalidateLabels(client, workspaceId),
    },
  });
  return async (data: LabelInput) => (await create.mutateAsync({ workspaceId, data })).data;
}

function LabelRow({
  workspaceId,
  label,
  holdDraft,
  holdRequest,
  blocked,
  onDeleted,
}: {
  workspaceId: string;
  label: Label;
  holdDraft: Hold;
  holdRequest: Hold;
  blocked: boolean;
  onDeleted: () => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const client = useQueryClient();
  const update = useUpdateLabel({
    mutation: {
      onSuccess: (response) => cacheLabel(client, workspaceId, response.data),
      onError: () => invalidateLabels(client, workspaceId),
    },
  });
  const remove = useDeleteLabel({
    mutation: {
      onSuccess: async () => {
        await removeCachedLabel(client, workspaceId, label.id);
        // 再取得を待つ間にフォーカスを失わないよう、行が消える前に移す。
        if (isFocusUnmoved(rowRef.current)) onDeleted();
      },
      onSettled: () => invalidateLabels(client, workspaceId, { deleted: true }),
    },
  });
  const rowRef = useRef<HTMLLIElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  // 編集や確認を閉じたら、開いたボタンへフォーカスを戻す。
  const returnTo = useRef<typeof editRef | null>(null);
  useEffect(() => {
    if (mode !== "view") return;
    returnTo.current?.current?.focus();
    returnTo.current = null;
  }, [mode]);
  const close = (button: typeof editRef) => {
    returnTo.current = button;
    setMode("view");
  };
  const cancelDelete = () => {
    if (remove.isPending) return;
    remove.reset();
    close(deleteRef);
  };

  if (mode === "edit")
    return (
      <li ref={rowRef} className="py-2">
        <LabelForm
          initial={label}
          nameLabel={`「${label.name}」の新しい名前`}
          submitLabel="保存"
          holdDraft={holdDraft}
          holdRequest={holdRequest}
          blocked={blocked}
          onCancel={() => close(editRef)}
          onSubmit={async (data) => {
            await update.mutateAsync({ workspaceId, labelId: label.id, data });
            // 名前順の並べ替えを描画してから戻す。先に戻すと、行の移動でフォーカスを失う。
            await new Promise((resolve) => setTimeout(resolve));
            // 待つ間に別の欄へ移っていたら、フォーカスを奪わない。
            if (isFocusUnmoved(rowRef.current)) close(editRef);
            else setMode("view");
          }}
        />
      </li>
    );

  return (
    <li ref={rowRef} className="py-1">
      <div className="flex items-center gap-1">
        <span
          aria-hidden
          className="size-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: label.color }}
        />
        <span className="ml-1 min-w-0 flex-1 text-[13px] break-words">{label.name}</span>
        <Button
          ref={editRef}
          type="button"
          variant="ghost"
          size="icon-sm"
          className="aria-disabled:opacity-50 pointer-coarse:min-w-11"
          aria-label={`ラベル「${label.name}」を編集`}
          // 削除中に編集へ切り替えると、入力や削除に失敗した理由が失われる。
          aria-disabled={remove.isPending || undefined}
          onClick={() => {
            if (!remove.isPending) setMode("edit");
          }}
        >
          <Pencil aria-hidden />
        </Button>
        <Button
          ref={deleteRef}
          type="button"
          variant="ghost"
          size="icon-sm"
          className="pointer-coarse:min-w-11"
          aria-label={`ラベル「${label.name}」を削除`}
          aria-expanded={mode === "delete"}
          onClick={() => setMode("delete")}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>
      {mode === "delete" && (
        <div
          role="group"
          aria-label="ラベルの削除の確認"
          className="flex flex-wrap items-center justify-end gap-2 pb-1"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            // ダイアログは閉じず、確認だけを取りやめる。
            event.preventDefault();
            cancelDelete();
          }}
        >
          <p role="alert" className="min-w-0 flex-1 basis-48 text-[13px] break-words text-danger">
            {remove.error
              ? failureMessage(remove.error)
              : `「${label.name}」を削除しますか？付けているすべてのタスクから外れます。`}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            autoFocus
            className="aria-disabled:opacity-50"
            aria-disabled={remove.isPending}
            onClick={cancelDelete}
          >
            やめる
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="aria-disabled:opacity-50"
            aria-disabled={remove.isPending}
            onClick={async () => {
              if (remove.isPending) return;
              const release = holdRequest();
              try {
                await remove.mutateAsync({ workspaceId, labelId: label.id });
              } catch {
                // 理由は remove.error で表示する。
              } finally {
                release();
              }
            }}
          >
            {remove.isPending ? "削除中…" : "削除する"}
          </Button>
        </div>
      )}
    </li>
  );
}

// タスクのフォームの中に置くため、formは使わず、Enterと保存ボタンで送る。
function LabelForm({
  initial,
  nameRef,
  nameLabel,
  submitLabel,
  onSubmit,
  onCancel,
  holdDraft,
  holdRequest,
  blocked,
}: {
  initial?: LabelInput;
  nameRef?: React.RefObject<HTMLInputElement | null>;
  nameLabel: string;
  submitLabel: string;
  onSubmit: (input: LabelInput) => Promise<void>;
  onCancel?: () => void;
  holdDraft: Hold;
  holdRequest: Hold;
  blocked: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState(initial?.color ?? DEFAULT_COLOR);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const errorId = useId();
  // 編集は開いた時点の値と比べる。
  const [start] = useState(initial);
  const dirty = start
    ? name.trim() !== start.name || color.toLowerCase() !== start.color.toLowerCase()
    : name.trim() !== "";
  useLayoutEffect(() => (dirty ? holdDraft() : undefined), [dirty, holdDraft]);
  const noticeId = useId();
  const notice =
    blocked &&
    dirty &&
    (start
      ? "タスクを保存する前に、このラベルを「保存」するか「やめる」を押してください。"
      : "タスクを保存する前に、「追加」を押すか名前を消してください。");

  const submit = async () => {
    if (submitting.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("ラベル名を入力してください");
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(null);
    const release = holdRequest();
    try {
      await onSubmit({ name: trimmed, color });
      if (!initial) setName("");
    } catch (cause) {
      setError(failureMessage(cause));
    } finally {
      release();
      submitting.current = false;
      setPending(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // 日本語入力の確定と取消は、送信や取りやめにしない。
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      // 外側のタスクのフォームは送信しない。
      event.preventDefault();
      if (event.target.type === "color") event.target.click();
      else void submit();
    } else if (event.key === "Escape" && onCancel) {
      event.preventDefault();
      if (!submitting.current) onCancel();
    }
  };
  return (
    <div onKeyDown={onKeyDown}>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={nameRef}
          aria-label={nameLabel}
          placeholder={nameLabel}
          autoFocus={!!initial}
          maxLength={50}
          readOnly={pending}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            [error && errorId, notice && noticeId].filter(Boolean).join(" ") || undefined
          }
          data-label-draft={dirty || undefined}
          className={cn(fieldClass, "flex-1 basis-40")}
          value={name}
          onChange={(event) => {
            setError(null);
            setName(event.target.value);
          }}
        />
        <input
          type="color"
          aria-label="ラベルの色"
          className="h-10 w-12 cursor-pointer rounded-sm border border-input bg-surface p-1 disabled:cursor-default disabled:opacity-50 pointer-coarse:h-11"
          // 通信中に選んだ色は、行を閉じると失われる。
          disabled={pending}
          value={color.toLowerCase()}
          onChange={(event) => setColor(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="aria-disabled:opacity-50"
          aria-disabled={pending}
          onClick={() => void submit()}
        >
          {!initial && <Plus aria-hidden />}
          {submitLabel}
        </Button>
        {onCancel && (
          <Button
            type="button"
            variant="ghost"
            size="lg"
            className="aria-disabled:opacity-50"
            aria-disabled={pending}
            // 通信中に閉じて開き直すと、前の保存の完了で新しい入力が閉じる。
            onClick={() => {
              if (!submitting.current) onCancel();
            }}
          >
            やめる
          </Button>
        )}
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-1.5 text-[13px] text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p id={noticeId} role="alert" className="mt-1.5 text-[13px] text-danger">
          {notice}
        </p>
      )}
    </div>
  );
}
