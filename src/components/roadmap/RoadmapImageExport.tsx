import { useMutation } from "@tanstack/react-query";
import { ImageDown, RefreshCw } from "lucide-react";
import { useRef } from "react";
import { Notice } from "@/components/state/StateViews";
import { Button } from "@roadmapper/ui/components/ui/button";
import type { RoadmapImageInput } from "@roadmapper/domain/roadmap-image";

// 学びのマップを画像で保存する操作。ボタンは画面の見出し、結果の通知はその下に置く。
// inputがnullの間（ステップやラベルの取得前）は実行できない。
export function useRoadmapImageExport(input: RoadmapImageInput | null) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const exporting = useMutation({
    mutationFn: async (value: RoadmapImageInput) => {
      const { downloadRoadmapImage } = await import("@/lib/roadmap-image");
      const labelIds = new Set(value.labels.map((label) => label.id));
      return {
        ...(await downloadRoadmapImage(value)),
        missingLabels: value.tasks.some((task) => task.labelIds.some((id) => !labelIds.has(id))),
      };
    },
  });
  const run = () => {
    if (input && !exporting.isPending) exporting.mutate(input);
  };
  const close = () => {
    exporting.reset();
    buttonRef.current?.focus();
  };

  const button = (
    <Button
      ref={buttonRef}
      variant="outline"
      // 作成中もフォーカスを失わないように、disabled属性ではなくaria-disabledにする。
      focusableWhenDisabled
      disabled={!input || exporting.isPending}
      className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
      onClick={run}
    >
      <ImageDown aria-hidden />
      {exporting.isPending ? "画像を作成中…" : "画像で保存"}
    </Button>
  );

  // 読み上げを確実にするため、role="status" の要素は通知がないときも置いておく。
  const notice = (
    <>
      <div role="status">
        {exporting.isPending && <span className="sr-only">画像を作成しています</span>}
        {exporting.data && (
          <div className="px-(--gutter) pb-3">
            <Notice tone="info">
              <span className="min-w-0 flex-1 break-words">
                「{exporting.data.fileName}
                」を書き出しました。担当者と学習メモは画像に含まれません。
                {exporting.data.small &&
                  "ステップが多いため、文字が小さくなっています。拡大してご覧ください。"}
                {exporting.data.missingLabels &&
                  "一部のラベルを取得できなかったため、画像に入っていません。"}
              </span>
              <Button variant="ghost" size="sm" onClick={close}>
                閉じる
              </Button>
            </Notice>
          </div>
        )}
      </div>
      {exporting.isError && (
        <div className="px-(--gutter) pb-3">
          <Notice tone="error" role="alert">
            <span className="min-w-0 flex-1">
              画像を作成できませんでした。続けて失敗するときは、ページを再読み込みしてください。
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                // 押した「再試行」は消えるため、フォーカスを元のボタンへ戻す。
                buttonRef.current?.focus();
                run();
              }}
            >
              <RefreshCw aria-hidden />
              再試行
            </Button>
          </Notice>
        </div>
      )}
    </>
  );
  return { button, notice };
}
