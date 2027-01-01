import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "@/api/auth-client";
import { BrandedPanel } from "@/components/layout/Brand";
import { Notice } from "@/components/state/StateViews";
import { Button } from "@roadmapper/ui/components/ui/button";
import { loginErrorMessage, loginUrl, safeRedirect } from "@roadmapper/domain/auth-redirect";

export const Route = createFileRoute("/login")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { redirect?: string; error?: string; reauth?: true } => ({
    ...(typeof search.redirect === "string" && { redirect: search.redirect }),
    ...(typeof search.error === "string" && { error: search.error }),
    ...(search.reauth === true && { reauth: true }),
  }),
  // ログイン済みなら戻り先へ進む。再認証を求められたときは、もう一度ログインしてもらう。
  beforeLoad: ({ context, search }) => {
    if (context.user && !search.reauth) throw redirect({ href: safeRedirect(search.redirect) });
  },
  head: () => ({ meta: [{ title: "ログイン | Roadmap Studio" }] }),
  component: LoginPage,
});

function LoginPage() {
  const search = Route.useSearch();
  const target = safeRedirect(search.redirect);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const message = failure ?? loginErrorMessage(search.error);

  const continueWithGoogle = async () => {
    setPending(true);
    setFailure(undefined);
    try {
      // 成功すると、このページから Google の認証画面へ遷移する。
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL: target,
        errorCallbackURL: loginUrl(target, { reauth: search.reauth }),
      });
      if (result.error) {
        setFailure(loginErrorMessage("unknown"));
        setPending(false);
      }
    } catch {
      setFailure(loginErrorMessage("network"));
      setPending(false);
    }
  };

  return (
    <BrandedPanel>
      <div className="flex flex-col gap-2">
        <h1 className="text-[22px] font-bold">登録・ログイン</h1>
        <p className="text-sm text-muted-foreground">
          目標までの道のりを小さなステップに分けて、自分やチームのペースで学べます。
        </p>
        <p className="text-sm text-muted-foreground">
          Googleアカウントで登録・ログインします。初めての方はアカウントが自動で作成されます。
        </p>
      </div>
      {search.reauth && (
        <p className="text-sm">接続するアプリの求めにより、もう一度ログインしてください。</p>
      )}
      {message && (
        <Notice tone="error" role="alert">
          {message}
        </Notice>
      )}
      <Button size="lg" disabled={pending} onClick={continueWithGoogle}>
        {pending ? "Googleへ移動しています…" : message ? "もう一度Googleで続行" : "Googleで続行"}
      </Button>
    </BrandedPanel>
  );
}
