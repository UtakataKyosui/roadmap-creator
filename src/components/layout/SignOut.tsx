import { useQueryClient } from "@tanstack/react-query";
import { useRouteContext, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { clearUserCache } from "@/api/cache";
import { keepFocus } from "@/lib/keep-focus";
import {
  areUnsavedChangesKept,
  DeviceNotClearedError,
  signOutAndClear,
  UnsavedChangesError,
} from "@/sync/sign-out";
import { endAgentSession } from "@/webmcp/screen-state";
import { Button } from "@roadmapper/ui/components/ui/button";

type Unsaved = Pick<UnsavedChangesError, "count" | "left" | "kept">;

// ログアウトの手順。Driveに未保存の変更があれば、確認してから進める。
// 終わったら利用者のキャッシュを破棄してログイン画面へ移る。
export function useSignOut(redirect?: string) {
  const { user } = useRouteContext({ from: "__root__" });
  const queryClient = useQueryClient();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [unsaved, setUnsaved] = useState<Unsaved>();
  // 確認している間はボタンが無効になりフォーカスが外れるため、やめたときに戻す先を覚える。
  const trigger = useRef<HTMLElement>(null);

  const leave = async () => {
    clearUserCache(queryClient);
    await router.navigate({ to: "/login", search: { redirect }, replace: true });
  };

  const run = async (acknowledged: number) => {
    if (!user) return;
    setPending(true);
    setFailure(undefined);
    const resumeAgentTools = endAgentSession();
    try {
      await signOutAndClear(user.id, acknowledged);
      await leave();
    } catch (error) {
      const notCleared = error instanceof DeviceNotClearedError;
      if (error instanceof UnsavedChangesError) {
        // 一度ログアウトした後は、確かめ直しても「まだログアウトしていない」とは示さない。
        const { count, kept } = error;
        setUnsaved({ count, kept, left: error.left || unsaved?.left === true });
        return;
      }
      if (notCleared || !unsaved?.left) setUnsaved(undefined);
      setFailure(
        notCleared
          ? "端末に保存した内容を消せませんでした。もう一度ログアウトしてください。"
          : unsaved?.left
            ? "残った変更を処理できませんでした。もう一度お試しください。"
            : "ログアウトできませんでした。もう一度お試しください。",
      );
    } finally {
      resumeAgentTools();
      setPending(false);
    }
  };

  // ログアウトは済んでいるので、変更を残したままログイン画面へ移る。
  const leaveKeeping = async (current: Unsaved) => {
    if (!user) return;
    setPending(true);
    try {
      // 確認を出している間にも変わる。端末に残せていなければ移らない。
      const kept = await areUnsavedChangesKept(user.id);
      if (kept) await leave();
      else setUnsaved({ ...current, kept });
    } finally {
      setPending(false);
    }
  };

  return {
    signOut: () => {
      const active = document.activeElement;
      trigger.current = active instanceof HTMLElement ? active : null;
      void run(0);
    },
    pending,
    failure,
    confirm: unsaved ? (
      <UnsavedConfirm
        unsaved={unsaved}
        pending={pending}
        failure={failure}
        onCancel={() => {
          if (unsaved.left) return void leaveKeeping(unsaved);
          setUnsaved(undefined);
          keepFocus(() => trigger.current);
        }}
        onRetry={() => void run(0)}
        onConfirm={() => void run(unsaved.count)}
      />
    ) : null,
  };
}

function UnsavedConfirm({
  unsaved: { count, left, kept },
  pending,
  failure,
  onCancel,
  onRetry,
  onConfirm,
}: {
  // leftは、ログアウトは済んでいて、応答を待つ間に増えた変更が残っていること。
  unsaved: Unsaved;
  pending: boolean;
  failure?: string;
  onCancel: () => void;
  onRetry: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const messageId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  // ログアウトは済み、変更はこのページだけにある。閉じて移ると失われる。
  const stuck = left && !kept;
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-xl bg-surface p-6 text-foreground shadow-[0_16px_40px_#26362e33] backdrop:bg-[#26362e]/50"
      onClose={(event) => {
        // Escapeで閉じた場合。部品が外れて閉じた後は何もしない。
        const dialog = event.currentTarget;
        if (!dialog.isConnected || dialog.open) return;
        if (left || pending) dialog.showModal();
        if (!stuck && !pending) onCancel();
      }}
    >
      <h2 id={titleId} className="text-lg font-bold">
        {left
          ? "ログアウトしましたが、保存していない変更が残っています"
          : "Driveに保存していない変更があります"}
      </h2>
      <p id={messageId} className="mt-2 text-sm text-muted-foreground">
        {count}件のデータに、Google Driveへ保存していない変更があります。
        {stuck
          ? "この端末にも保存できていないため、このタブを閉じたり移動したりすると失われます。別のタブで同じアカウントにログインしてから、もう一度保存してください。保存できたら、ログアウトを終えます。"
          : left
            ? "ログアウトの途中で増えたため、まだ消していません。同じアカウントでもう一度ログインすると、保存を再開します。"
            : "ログアウトするとこの端末から消え、元に戻せません。"}
      </p>
      {stuck && (
        <p className="mt-2 text-sm">
          <a href="/login" target="_blank" rel="noopener" className="font-semibold underline">
            ログイン画面を別のタブで開く
          </a>
        </p>
      )}
      {left && failure && (
        <p role="alert" className="mt-2 text-sm font-semibold text-danger">
          {failure}
        </p>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        {/* 実行中もフォーカスを残すため、disabledにはしない。 */}
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="aria-disabled:opacity-50"
          aria-disabled={pending}
          onClick={() => {
            if (!pending) (stuck ? onRetry : onCancel)();
          }}
        >
          {stuck
            ? pending
              ? "確かめています…"
              : "もう一度保存"
            : left
              ? "残してログイン画面へ"
              : "ログアウトしない"}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="lg"
          className="aria-disabled:opacity-50"
          aria-disabled={pending}
          onClick={() => {
            if (!pending) onConfirm();
          }}
        >
          {left ? "変更を捨てる" : "変更を捨ててログアウト"}
        </Button>
      </div>
    </dialog>
  );
}
