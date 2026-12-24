import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { invalidateLabels } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import {
  useCreateLabel,
  useDeleteLabel,
  useUpdateLabel,
} from "@/api/generated/endpoints/labels/labels";
import { ApiError } from "@/api/http";
import type { Label, LabelInput } from "@roadmapper/api-contract/models";
import { Button } from "@roadmapper/ui/components/ui/button";
import { fieldClass } from "@roadmapper/ui/lib/field";
import { cn } from "@roadmapper/ui/lib/utils";

const DEFAULT_COLOR = "#347359";

const failureMessage = (error: unknown) =>
  error instanceof ApiError && error.isValidationFailed
    ? (error.details[0]?.message ?? apiErrorMessage(error))
    : apiErrorMessage(error);

// タスクの編集画面の中でラベルを作成・変更・削除する。タスクの保存とは独立して、すぐに反映する。
export function LabelManager({
  workspaceId,
  labels,
  onCreated,
  onDirty,
}: {
  workspaceId: string;
  labels: Label[];
  onCreated: (labelId: string) => void;
  // 追加していない名前が残っているか。閉じる前の確認に使う。
  onDirty: (dirty: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const create = useCreateLabelAndRefresh(workspaceId);
  return (
    <div className="mt-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-2.5 text-muted-foreground"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Tags aria-hidden />
        ラベルを作成・管理
      </Button>
      {open && (
        <div
          id={panelId}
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
            onDirty={onDirty}
            onSubmit={async (data) => onCreated((await create(data)).id)}
          />
          <p className="text-xs text-subtle-foreground">
            ラベルはワークスペースで共有します。追加・変更・削除はすぐに反映されます。
          </p>
        </div>
      )}
    </div>
  );
}

function useCreateLabelAndRefresh(workspaceId: string) {
  const client = useQueryClient();
  const create = useCreateLabel({
    mutation: { onSettled: () => invalidateLabels(client, workspaceId) },
  });
  return async (data: LabelInput) => (await create.mutateAsync({ workspaceId, data })).data;
}

function LabelRow({
  workspaceId,
  label,
  onDeleted,
}: {
  workspaceId: string;
  label: Label;
  onDeleted: () => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const client = useQueryClient();
  const update = useUpdateLabel({
    mutation: { onSettled: () => invalidateLabels(client, workspaceId) },
  });
  const remove = useDeleteLabel({
    mutation: { onSettled: () => invalidateLabels(client, workspaceId, { deleted: true }) },
  });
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
      <li className="py-2">
        <LabelForm
          initial={label}
          nameLabel={`「${label.name}」の新しい名前`}
          submitLabel="保存"
          onCancel={() => close(editRef)}
          onSubmit={async (data) => {
            await update.mutateAsync({ workspaceId, labelId: label.id, data });
            // 名前順の並べ替えを描画してから戻す。先に戻すと、行の移動でフォーカスを失う。
            await new Promise((resolve) => setTimeout(resolve));
            close(editRef);
          }}
        />
      </li>
    );

  return (
    <li className="py-1">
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
          className="pointer-coarse:min-w-11"
          aria-label={`ラベル「${label.name}」を編集`}
          onClick={() => setMode("edit")}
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
              try {
                // 行は再取得で消える。mutateのコールバックは呼ばれないことがあるため、待って移す。
                await remove.mutateAsync({ workspaceId, labelId: label.id });
                onDeleted();
              } catch {
                // 理由は remove.error で表示する。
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
  onDirty,
}: {
  initial?: LabelInput;
  nameRef?: React.RefObject<HTMLInputElement | null>;
  nameLabel: string;
  submitLabel: string;
  onSubmit: (input: LabelInput) => Promise<void>;
  onCancel?: () => void;
  onDirty?: (dirty: boolean) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState(initial?.color ?? DEFAULT_COLOR);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const errorId = useId();
  const dirty = !initial && name.trim() !== "";
  useLayoutEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);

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
    try {
      await onSubmit({ name: trimmed, color });
      if (!initial) setName("");
    } catch (cause) {
      setError(failureMessage(cause));
    } finally {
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
          aria-describedby={error ? errorId : undefined}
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
          className="h-10 w-12 cursor-pointer rounded-sm border border-input bg-surface p-1 pointer-coarse:h-11"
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
          <Button type="button" variant="ghost" size="lg" onClick={onCancel}>
            やめる
          </Button>
        )}
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-1.5 text-[13px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
