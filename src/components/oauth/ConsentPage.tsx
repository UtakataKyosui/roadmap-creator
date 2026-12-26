import { useState } from "react";
import { type ConsentRequest, answerConsent } from "@/api/oauth";
import { BrandedPanel } from "@/components/layout/Brand";
import { Notice } from "@/components/state/StateViews";
import { scopeLabel } from "@roadmapper/domain/oauth";
import { Button } from "@roadmapper/ui/components/ui/button";

// 外部のアプリ（Claudeなど）に、ロードマップの利用を許可する画面。
export function ConsentPage({
  request,
  userEmail,
}: {
  request: ConsentRequest | null;
  userEmail: string;
}) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!request) {
    return (
      <BrandedPanel>
        <h1 className="text-[22px] font-bold">接続を続けられません</h1>
        <Notice tone="error" role="alert">
          リンクの期限が切れたか、内容が正しくありません。接続元のアプリからやり直してください。
        </Notice>
      </BrandedPanel>
    );
  }

  const answer = async (accept: boolean) => {
    setSending(true);
    setFailed(false);
    try {
      // 接続元のアプリへ移るため、成功したときはボタンを戻さない。
      window.location.assign(await answerConsent(request.oauthQuery, accept));
    } catch {
      setFailed(true);
      setSending(false);
    }
  };

  return (
    <BrandedPanel>
      <div className="flex flex-col gap-2">
        <h1 className="text-[22px] font-bold">アプリの接続を許可しますか？</h1>
        <p className="text-sm text-muted-foreground">
          「{request.clientName ?? "名前のないアプリ"}」が、{userEmail}
          として次の操作をできるようになります。
        </p>
      </div>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
        {request.scopes.map((scope) => (
          <li key={scope}>{scopeLabel(scope)}</li>
        ))}
      </ul>
      <p className="text-sm">
        許可した後の戻り先：<strong className="break-all">{request.redirectHost}</strong>
      </p>
      <p className="text-[13px] text-muted-foreground">
        アプリの名前は接続元の自己申告です。戻り先に心当たりがなければ、拒否してください。
        {request.loopback && "この戻り先は、お使いの端末で動いているアプリです。"}
      </p>
      {failed && (
        <Notice tone="error" role="alert">
          送信できませんでした。もう一度押しても進まなければ、接続元のアプリからやり直してください。
        </Notice>
      )}
      <div className="flex flex-col gap-2 sm:flex-row-reverse">
        <Button size="lg" className="flex-1" disabled={sending} onClick={() => answer(true)}>
          許可する
        </Button>
        <Button
          size="lg"
          variant="outline"
          className="flex-1"
          disabled={sending}
          onClick={() => answer(false)}
        >
          拒否する
        </Button>
      </div>
    </BrandedPanel>
  );
}
