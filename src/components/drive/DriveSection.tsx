import { useQueryClient } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { apiErrorMessage } from "@/api/error-message";
import {
  getGetDriveConnectionQueryKey,
  useGetDriveConnection,
} from "@/api/generated/endpoints/drive/drive";
import { Row, Section } from "@/components/settings/Section";
import { ErrorState, LoadingState, Notice, RefetchNotice } from "@/components/state/StateViews";
import { keepFocus } from "@/lib/keep-focus";
import { DeviceStoreError } from "@/sync/device-store";
import { folderName } from "@/sync/drive-session";
import {
  countUnsavedDocuments,
  DeviceNotClearedError,
  disconnectAndClear,
  UnsavedChangesError,
} from "@/sync/sign-out";
import { Button } from "@roadmapper/ui/components/ui/button";
import { ConnectForm, useConnectFailure } from "./connect-form";

const STATUS = {
  connected: "連携しています",
  reconnect_required: "再連携が必要です",
  disconnected: "連携していません",
};

const failureMessage = (error: unknown, left: boolean) => {
  if (error instanceof DeviceNotClearedError) {
    return "連携は解除しましたが、端末に保存した内容を消せませんでした。もう一度お試しください。";
  }
  if (error instanceof UnsavedChangesError) {
    return left
      ? "連携は解除しました。途中で増えた変更は、まだ消していません。"
      : "確認した後に、保存していない変更が増えました。まだ解除していません。";
  }
  // 解除は済んでいるので、残った変更を捨てる操作だけが失敗した。
  if (left) {
    return "連携は解除しましたが、残った変更を捨てられませんでした。もう一度お試しください。";
  }
  if (error instanceof DeviceStoreError) {
    return "端末に保存した内容を確かめられないため、連携を解除していません。もう一度お試しください。";
  }
  return `連携を解除できませんでした。${apiErrorMessage(error)}`;
};

// 設定画面の、Driveの連携の状態と解除。
export function DriveSection() {
  const { user } = useRouteContext({ from: "__root__" });
  const connection = useGetDriveConnection();
  const failure = useConnectFailure(user?.email ?? "");
  const queryClient = useQueryClient();
  const buttonRef = useRef<HTMLButtonElement>(null);
  // 解除すると失われる変更を持つワークスペースの数。数え終えてから確認を出す。
  const [unsaved, setUnsaved] = useState<number>();
  // 連携の解除は済み、途中で増えた変更だけが残っているか。
  const [left, setLeft] = useState(false);
  // 残っている変更が、端末に保存できているか。
  const [kept, setKept] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const status = connection.data?.data.status;

  if (!user) return null;

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: getGetDriveConnectionQueryKey() });
  const run = async (work: () => Promise<void>) => {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      await work();
    } catch (cause) {
      // 一度解除した後は、確かめ直しても「まだ解除していない」とは示さない。
      const done = left || (cause instanceof UnsavedChangesError && cause.left);
      if (cause instanceof UnsavedChangesError) {
        setUnsaved(cause.count);
        setLeft(done);
        setKept(cause.kept);
        if (cause.left) await refresh();
      }
      setError(failureMessage(cause, done));
    } finally {
      setPending(false);
    }
  };
  const close = () => {
    setUnsaved(undefined);
    setLeft(false);
    setError(undefined);
    keepFocus(() => buttonRef.current);
  };
  const disconnect = (acknowledged: number) =>
    run(async () => {
      await disconnectAndClear(user.id, acknowledged);
      await refresh();
      close();
    });

  return (
    <Section title="Google Drive">
      {connection.isError && status && (
        <RefetchNotice error={connection.error} onRetry={() => void connection.refetch()} />
      )}
      {connection.isPending ? (
        <LoadingState label="連携の状態を読み込み中…" />
      ) : !status ? (
        <ErrorState error={connection.error} onRetry={() => void connection.refetch()} />
      ) : (
        <div className="space-y-4">
          {failure && status !== "connected" && (
            <Notice tone="warning" role="alert">
              <span>{failure}</span>
            </Notice>
          )}
          <Row>
            <div className="min-w-0 flex-1 basis-60">
              <p role="status" className="text-sm font-semibold">
                {STATUS[status]}
              </p>
              <p className="text-[13px] break-words text-muted-foreground">
                {user.email} の「{folderName}」フォルダーに保存します
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {status !== "connected" && (
                <ConnectForm>
                  <Button type="submit" size="lg">
                    {status === "disconnected" ? "Google Driveと連携" : "再連携"}
                  </Button>
                </ConnectForm>
              )}
              {status !== "disconnected" && unsaved === undefined && (
                <Button
                  ref={buttonRef}
                  type="button"
                  variant="outline"
                  size="lg"
                  aria-disabled={pending}
                  className="aria-disabled:opacity-50"
                  onClick={() =>
                    void run(async () => setUnsaved(await countUnsavedDocuments(user.id)))
                  }
                >
                  {pending ? "確かめています…" : "連携を解除"}
                </Button>
              )}
            </div>
          </Row>
          {unsaved === undefined ? (
            error && (
              <p role="alert" className="text-[13px] font-semibold text-danger">
                {error}
              </p>
            )
          ) : (
            <DisconnectConfirm
              unsaved={unsaved}
              left={left}
              kept={kept}
              pending={pending}
              error={error}
              onCancel={close}
              onConfirm={() => void disconnect(unsaved)}
            />
          )}
        </div>
      )}
    </Section>
  );
}

function DisconnectConfirm({
  unsaved,
  left,
  kept,
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  unsaved: number;
  left: boolean;
  kept: boolean;
  pending: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const messageId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div
      role="alertdialog"
      aria-label="連携の解除の確認"
      aria-describedby={messageId}
      className="flex flex-wrap items-center justify-end gap-2 rounded-sm border border-danger/40 bg-danger-tint px-3 py-2.5 text-[13px]"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !pending) onCancel();
      }}
    >
      <div className="basis-full space-y-2">
        <div id={messageId} className="space-y-2">
          <p className="font-semibold">
            {left ? "保存していない変更を捨てますか？" : "Google Driveとの連携を解除しますか？"}
          </p>
          {unsaved > 0 && (
            <p className="font-semibold text-danger">
              {unsaved}件のデータに、Google Driveへ保存していない変更があります。
              {!left
                ? "解除すると失われます。"
                : kept
                  ? "残しておくと、連携し直したときに保存を再開します。"
                  : "この端末にも保存できていないため、このタブを閉じたり移動したりすると失われます。「残す」を選び、このタブを開いたまま、別のタブで連携し直してください。戻ると保存を再開します。"}
            </p>
          )}
          {!left && (
            <p>
              連携し直すまで、すべてのワークスペースの内容を開けません。Driveのファイルは残り、連携し直すと続きから使えます。
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="font-semibold text-danger">
            {error}
          </p>
        )}
      </div>
      {/* 実行中もフォーカスを残すため、disabledにはしない。 */}
      <Button
        ref={cancelRef}
        type="button"
        variant="outline"
        size="sm"
        className="aria-disabled:opacity-50"
        aria-disabled={pending}
        onClick={() => {
          if (!pending) onCancel();
        }}
      >
        {left ? "残す" : "やめる"}
      </Button>
      <Button
        type="button"
        variant="destructive"
        size="sm"
        className="aria-disabled:opacity-50"
        aria-disabled={pending}
        onClick={onConfirm}
      >
        {left
          ? pending
            ? "消しています…"
            : "変更を捨てる"
          : pending
            ? "解除しています…"
            : unsaved > 0
              ? "変更を捨てて解除"
              : "解除する"}
      </Button>
    </div>
  );
}
