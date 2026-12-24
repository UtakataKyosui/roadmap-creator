import { Archive, ArchiveRestore } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { apiErrorMessage } from "@/api/error-message";
import { Notice } from "@/components/state/StateViews";
import { Button } from "@roadmapper/ui/components/ui/button";

// アーカイブ・復元の結果。操作したボタンは一覧から消えるため、ここへフォーカスを移す。
export function ArchiveResult({
  done,
  error,
}: {
  done?: { name: string; archivedAt?: string | null };
  error: unknown;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done || error) ref.current?.focus();
  }, [done, error]);
  if (!done && !error) return null;
  return (
    <div ref={ref} tabIndex={-1} className="rounded-sm">
      <Notice tone={error ? "error" : "info"} role={error ? "alert" : "status"}>
        <span className="min-w-0 break-words">
          {error
            ? apiErrorMessage(error)
            : done!.archivedAt
              ? `「${done!.name}」をアーカイブしました。下の「アーカイブ済み」から復元できます。`
              : `「${done!.name}」を復元しました。`}
        </span>
      </Notice>
    </div>
  );
}

// 折りたたんだアーカイブ済みの一覧。restoreを渡さなければ、見るだけにする。
export function ArchivedList<T extends { id: string; name: string }>({
  title,
  items,
  renderItem,
  restore,
  pending,
}: {
  title: string;
  items: T[];
  renderItem: (item: T) => ReactNode;
  restore?: (item: T) => void;
  pending: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <details className="group">
      <summary className="flex min-h-10 cursor-pointer items-center gap-2 rounded-sm text-[13px] text-muted-foreground hover:text-indigo pointer-coarse:min-h-11">
        <Archive aria-hidden className="size-4 shrink-0" />
        {title}
        <span className="tabular-nums">{items.length}</span>
      </summary>
      <ul className="divide-y rounded-sm border bg-surface">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-2 py-2 pr-2 pl-3">
            <div className="min-w-0 flex-1 text-sm break-words">{renderItem(item)}</div>
            {restore && (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                aria-label={`「${item.name}」を復元`}
                onClick={() => restore(item)}
              >
                <ArchiveRestore aria-hidden />
                復元
              </Button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

// アーカイブ済みのものをURLで直接開いたときの案内。
export function ArchivedNotice({
  message,
  restore,
  pending,
  error,
}: {
  message: string;
  restore?: () => void;
  pending: boolean;
  error: unknown;
}) {
  return (
    <Notice tone={error ? "error" : "info"} role="status">
      <span className="min-w-0 flex-1">{error ? apiErrorMessage(error) : message}</span>
      {restore && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={pending}
          onClick={restore}
        >
          <ArchiveRestore aria-hidden />
          復元
        </Button>
      )}
    </Notice>
  );
}
