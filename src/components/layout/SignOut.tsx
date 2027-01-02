import { useQueryClient } from "@tanstack/react-query";
import { useRouteContext, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { clearUserCache } from "@/api/cache";
import { keepFocus } from "@/lib/keep-focus";
import { DeviceNotClearedError, signOutAndClear, UnsavedChangesError } from "@/sync/sign-out";
import { endAgentSession } from "@/webmcp/screen-state";
import { Button } from "@roadmapper/ui/components/ui/button";

// ログアウトの手順。Driveに未保存の変更があれば、確認してから進める。
// 終わったら利用者のキャッシュを破棄してログイン画面へ移る。
export function useSignOut(redirect?: string) {
  const { user } = useRouteContext({ from: "__root__" });
  const queryClient = useQueryClient();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [unsaved, setUnsaved] = useState<UnsavedChangesError>();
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
    setUnsaved(undefined);
    const resumeAgentTools = endAgentSession();
    try {
      await signOutAndClear(user.id, acknowledged);
      await leave();
    } catch (error) {
      if (error instanceof UnsavedChangesError) return setUnsaved(error);
      setFailure(
        error instanceof DeviceNotClearedError
          ? "端末に保存した内容を消せませんでした。もう一度ログアウトしてください。"
          : "ログアウトできませんでした。もう一度お試しください。",
      );
    } finally {
      resumeAgentTools();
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
        count={unsaved.count}
        left={unsaved.left}
        onCancel={() => {
          setUnsaved(undefined);
          // ログアウトは済んでいるので、変更を残したままログイン画面へ移る。
          if (unsaved.left) void leave();
          else keepFocus(() => trigger.current);
        }}
        onConfirm={() => void run(unsaved.count)}
      />
    ) : null,
  };
}

function UnsavedConfirm({
  count,
  left,
  onCancel,
  onConfirm,
}: {
  count: number;
  // ログアウトは済んでいて、応答を待つ間に増えた変更が残っているか。
  left: boolean;
  onCancel: () => void;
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
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-xl bg-surface p-6 text-foreground shadow-[0_16px_40px_#26362e33] backdrop:bg-[#26362e]/50"
      onClose={(event) => {
        // Escapeで閉じた場合。部品が外れて閉じた後は何もしない。
        const { isConnected, open } = event.currentTarget;
        if (isConnected && !open) onCancel();
      }}
    >
      <h2 id={titleId} className="text-lg font-bold">
        {left
          ? "ログアウトしましたが、保存していない変更が残っています"
          : "Driveに保存していない変更があります"}
      </h2>
      <p id={messageId} className="mt-2 text-sm text-muted-foreground">
        {count}件のデータに、Google Driveへ保存していない変更があります。
        {left
          ? "ログアウトの途中で増えたため、まだ消していません。同じアカウントでもう一度ログインすると、保存を再開します。"
          : "ログアウトするとこの端末から消え、元に戻せません。"}
      </p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="lg" onClick={onCancel}>
          {left ? "残してログイン画面へ" : "ログアウトしない"}
        </Button>
        <Button type="button" variant="destructive" size="lg" onClick={onConfirm}>
          {left ? "変更を捨てる" : "変更を捨ててログアウト"}
        </Button>
      </div>
    </dialog>
  );
}
