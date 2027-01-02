import {
  CircleAlert,
  CloudOff,
  Inbox,
  Info,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { apiErrorMessage, isRetryable } from "@/api/error-message";
import { Button } from "@roadmapper/ui/components/ui/button";
import { cn } from "@roadmapper/ui/lib/utils";

// 読み込み中・0件・取得失敗を区別して表示する共通部品。
export function LoadingState({ label = "読み込み中…" }: { label?: string }) {
  return (
    <div role="status" className="mx-auto flex w-full max-w-md flex-col gap-2.5 p-8">
      <span
        aria-hidden
        className="h-3 w-44 rounded-full bg-surface-subtle motion-safe:animate-pulse"
      />
      <span
        aria-hidden
        className="h-3 w-full rounded-full bg-surface-subtle motion-safe:animate-pulse"
      />
      <span
        aria-hidden
        className="h-3 w-56 rounded-full bg-surface-subtle motion-safe:animate-pulse"
      />
      <span className="text-center text-[13px] text-subtle-foreground">{label}</span>
    </div>
  );
}

function StateIcon({ children, className }: { children: ReactNode; className: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-11 items-center justify-center rounded-full [&_svg]:size-5",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon = <Inbox />,
  titleAs: Title = "p",
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
  /** 画面全体がこの表示だけのときは "h1" にして、画面の見出しにする。 */
  titleAs?: "p" | "h1";
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <StateIcon className="bg-indigo-tint text-indigo">{icon}</StateIcon>
      <Title className="text-base font-bold">{title}</Title>
      {description && <p className="max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <StateIcon className="bg-danger-tint text-danger">
        <CloudOff />
      </StateIcon>
      <p className="text-base font-bold">読み込めませんでした</p>
      <p className="max-w-sm text-sm text-muted-foreground">{apiErrorMessage(error)}</p>
      {onRetry && isRetryable(error) && (
        <Button variant="outline" onClick={onRetry}>
          <RefreshCw aria-hidden />
          再試行
        </Button>
      )}
    </div>
  );
}

// 取得済みの内容を残したまま、裏の再取得に失敗したことを知らせる。
// 全画面のErrorStateに差し替えると、入力中のフォームごと失われるため、データがあるときはこちらを使う。
export function RefetchNotice({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <Notice tone="error" role="alert">
      <span className="min-w-0 flex-1">
        最新の内容を取得できませんでした。{apiErrorMessage(error)}
      </span>
      {isRetryable(error) && (
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw aria-hidden />
          再試行
        </Button>
      )}
    </Notice>
  );
}

const NOTICE_TONE = {
  error: ["border-danger/25 bg-danger-tint text-danger", CircleAlert],
  warning: ["border-amber/30 bg-amber-tint text-amber", TriangleAlert],
  progress: ["border-transparent bg-indigo-tint font-semibold text-indigo", LoaderCircle],
  info: ["border-transparent bg-surface-subtle text-muted-foreground", Info],
} as const;

// 画面上部に出す1行の通知（保存中、失敗と再試行、補足）。
export function Notice({
  tone,
  children,
  className,
  ...props
}: { tone: keyof typeof NOTICE_TONE } & ComponentPropsWithoutRef<"div">) {
  const [color, Icon] = NOTICE_TONE[tone];
  return (
    <div
      {...props}
      className={cn(
        "flex items-center gap-2.5 rounded-sm border px-3 py-2 text-[13px]",
        color,
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn("size-4 shrink-0", tone === "progress" && "motion-safe:animate-spin")}
      />
      {children}
    </div>
  );
}
