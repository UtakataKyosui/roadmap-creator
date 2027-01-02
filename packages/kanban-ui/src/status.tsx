"use client";

import { LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useKanbanContext } from "./context";
import { format } from "./labels";
import { Button, cn } from "./ui-deps";

// 保存中と失敗の表示。失敗には再試行のボタンを出す。
export function KanbanStatus({
  detail,
  className,
  ...props
}: ComponentProps<"div"> & {
  // 失敗の理由や、次にできること。
  detail?: ReactNode;
}) {
  const { labels, itemLabel, locked, pendingId, failure, retry } = useKanbanContext();
  if (pendingId !== null) {
    return (
      <div
        role="status"
        data-slot="kanban-status"
        data-state="saving"
        className={cn(
          "flex items-center gap-2 rounded-lg border bg-muted px-3 py-2 text-sm text-muted-foreground",
          className,
        )}
        {...props}
      >
        <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
        {format(labels.saving, { item: itemLabel(pendingId) })}
      </div>
    );
  }
  if (!failure) return null;
  return (
    <div
      role="alert"
      data-slot="kanban-status"
      data-state="failed"
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-lg border border-destructive bg-card px-3 py-2 text-sm text-card-foreground",
        className,
      )}
      {...props}
    >
      <TriangleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 basis-48 wrap-anywhere">
        <p>{format(labels.failed, { item: itemLabel(failure.itemId) })}</p>
        {detail && <p className="text-muted-foreground">{detail}</p>}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="ml-auto aria-disabled:opacity-50"
        aria-disabled={locked}
        onClick={retry}
      >
        <RefreshCw aria-hidden />
        {labels.retry}
      </Button>
    </div>
  );
}
