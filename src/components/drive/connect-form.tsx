import { useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";

// Googleの許可画面へ移るのは、利用者が選んだときだけ。サーバーが次の画面へ送るため、フォームで送る。
export function ConnectForm({ children, className }: { children: ReactNode; className?: string }) {
  const returnTo = useRouterState({
    select: ({ location }) => {
      const url = new URL(location.href, "http://localhost");
      // 前の結果を残さない。
      url.searchParams.delete("drive");
      return `${url.pathname}${url.search}${url.hash}`;
    },
  });
  return (
    <form method="post" action="/drive/connect" className={className}>
      <input type="hidden" name="returnTo" value={returnTo} />
      {children}
    </form>
  );
}

const MESSAGES: Record<string, (email: string) => string> = {
  denied: () => "Google Driveと連携していません。続けるには、Googleの画面で許可してください。",
  permission_missing: () =>
    "Google Driveへの保存の許可が必要です。Googleの画面で、Google Driveの項目にチェックを入れて続けてください。",
  wrong_account: (email) => `ログイン中と同じGoogleアカウント（${email}）を選んでください。`,
  expired: () => "連携できませんでした。もう一度お試しください。",
  failed: () => "連携できませんでした。もう一度お試しください。",
};

/** Googleの画面から戻ったときの、失敗の説明。URLの値はそのまま表示しない。 */
export const useConnectFailure = (email: string) => {
  const result = useRouterState({
    select: ({ location }) => (location.search as { drive?: unknown }).drive,
  });
  return typeof result === "string" && Object.hasOwn(MESSAGES, result)
    ? MESSAGES[result](email)
    : undefined;
};
