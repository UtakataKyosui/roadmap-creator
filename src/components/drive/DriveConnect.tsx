import { useRouteContext } from "@tanstack/react-router";
import { HardDriveDownload, Info } from "lucide-react";
import { Notice } from "@/components/state/StateViews";
import { Button } from "@roadmapper/ui/components/ui/button";
import { ConnectForm, useConnectFailure } from "./connect-form";

const POINTS = [
  "使うのは、このアプリで作ったファイルと、あなたがアプリで開いたファイルだけです。",
  "メンバーの内容も、あなたのDriveに同じものを保存します。",
  "保存を続けるため、Driveを使う許可をこのアプリのサーバーが預かります。設定からいつでも解除できます。",
];

// 連携していないと内容を読めないため、内容の代わりに出す。
export function DriveConnect() {
  const { user } = useRouteContext({ from: "__root__" });
  const failure = useConnectFailure(user?.email ?? "");
  return (
    <section className="mx-auto flex w-full max-w-lg flex-col gap-5 px-5 py-10 sm:py-16">
      <span
        aria-hidden
        className="flex size-11 items-center justify-center rounded-full bg-indigo-tint text-indigo [&_svg]:size-5"
      >
        <HardDriveDownload />
      </span>
      <div className="space-y-2">
        <h1 className="text-xl font-bold text-balance [word-break:auto-phrase]">
          ロードマップの保存先を連携してください
        </h1>
        <p className="text-sm text-muted-foreground">
          ロードマップは、あなた自身のGoogle
          Driveに保存します。連携すると、このワークスペースの内容を開けます。
        </p>
      </div>
      {failure && (
        <Notice tone="warning" role="alert">
          <span>{failure}</span>
        </Notice>
      )}
      <ul className="space-y-2 rounded-lg border bg-surface p-4 text-[13px]">
        {POINTS.map((point) => (
          <li key={point} className="flex gap-2">
            <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-indigo" />
            {point}
          </li>
        ))}
      </ul>
      <ConnectForm>
        <Button type="submit" size="lg" className="max-sm:w-full">
          {failure ? "もう一度連携" : "Google Driveと連携"}
        </Button>
      </ConnectForm>
    </section>
  );
}
