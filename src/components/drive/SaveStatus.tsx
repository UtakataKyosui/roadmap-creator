import { useRouterState } from "@tanstack/react-router";
import {
  Check,
  ChevronDown,
  Cloud,
  CloudOff,
  HardDrive,
  LoaderCircle,
  TriangleAlert,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { loginUrl } from "@roadmapper/domain/auth-redirect";
import { Button, buttonVariants } from "@roadmapper/ui/components/ui/button";
import { cn } from "@roadmapper/ui/lib/utils";
import { Notice } from "@/components/state/StateViews";
import { ConnectForm } from "./connect-form";
import type { SaveAction, SaveTone, SaveView } from "./save-state";

const TONE: Record<SaveTone, readonly [LucideIcon, string]> = {
  saved: [Check, "text-muted-foreground"],
  saving: [LoaderCircle, "text-muted-foreground"],
  waiting: [CloudOff, "text-muted-foreground"],
  attention: [TriangleAlert, "font-semibold text-amber"],
  danger: [TriangleAlert, "font-semibold text-danger"],
};

/** 画面の移動を伴わない操作。呼び出す側が、文書の保存や作り直しを行う。 */
export type RunSaveAction = (type: Exclude<SaveAction, "reconnect" | "login">) => void;

// ヘッダーの2段目に置く、保存と共有の状態。押すと詳細を開く。
export function SaveStatus({ view, onAction }: { view: SaveView; onAction: RunSaveAction }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const detailId = useId();
  const [Icon, color] = TONE[view.tone];
  // 狭い画面では1つだけ出す。保存できていれば、次に知りたい「未共有」を優先する。
  const onlyUnshared = view.unshared && view.tone === "saved";

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="save-status relative shrink-0 max-sm:static"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        buttonRef.current?.focus();
      }}
      onBlur={(event) => {
        // 詳細の外へTabで移ったら閉じ、移った先を隠さない。
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      {/* 保存のたびには読み上げない。操作が要る状態は、内容の上の通知が読み上げる。 */}
      <span role="status" className="sr-only">
        {view.tone === "waiting" ? view.label : ""}
      </span>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? detailId : undefined}
        aria-label={`保存の状態：${view.label}${view.unshared ? "、他のメンバーには未共有" : ""}`}
        className={cn(
          "flex h-9 items-center gap-1.5 rounded-sm px-2 text-[13px] whitespace-nowrap hover:bg-surface-subtle pointer-coarse:min-h-11",
          color,
        )}
        onClick={() => setOpen(!open)}
      >
        {onlyUnshared && <Users aria-hidden className="size-4 lg:hidden" />}
        <Icon
          aria-hidden
          className={cn(
            "size-4",
            view.tone === "saving" && "motion-safe:animate-spin",
            onlyUnshared && "max-lg:hidden",
          )}
        />
        <span className="lg:hidden">{onlyUnshared ? "未共有" : view.shortLabel}</span>
        <span className="max-lg:hidden">{view.label}</span>
        {view.unshared && (
          <span className="ml-1 flex items-center gap-1.5 border-l border-border-strong pl-2.5 font-normal text-muted-foreground max-lg:hidden">
            <Users aria-hidden className="size-4" />
            他のメンバーには未共有
          </span>
        )}
        <ChevronDown aria-hidden className="size-3.5 max-lg:hidden" />
      </button>
      {open && (
        <div
          id={detailId}
          role="region"
          aria-label="保存の詳細"
          className="absolute top-full right-0 z-30 mt-1 w-80 rounded-lg border bg-surface px-4 py-2 shadow-[0_8px_24px_#26362e26] max-sm:inset-x-(--gutter) max-sm:w-auto"
        >
          <ul className="divide-y">
            <Detail
              icon={HardDrive}
              title="この端末"
              text={view.device}
              warn={view.tone === "danger"}
            />
            <Detail
              icon={Cloud}
              title="あなたのGoogle Drive"
              text={view.drive}
              warn={view.tone === "attention"}
            />
            <Detail icon={Users} title="他のメンバー" text={view.members} />
          </ul>
          {view.action && (
            <div className="border-t py-3">
              <ActionButton action={view.action} onAction={onAction} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Detail({
  icon: Icon,
  title,
  text,
  warn = false,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  warn?: boolean;
}) {
  return (
    <li className="flex gap-3 py-2.5 text-[13px]">
      <Icon
        aria-hidden
        className={cn("mt-0.5 size-4 shrink-0", warn ? "text-amber" : "text-indigo")}
      />
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        <p className="text-muted-foreground">{text}</p>
      </div>
    </li>
  );
}

// 利用者の操作が要るときだけ、内容の上に出す。
export function SaveNotice({ view, onAction }: { view: SaveView; onAction: RunSaveAction }) {
  if (!view.notice) return null;
  return (
    <div className="px-(--gutter) py-3">
      <Notice
        tone={view.tone === "danger" ? "error" : "warning"}
        role="alert"
        className="flex-wrap"
      >
        <span className="min-w-0 flex-1 basis-56">{view.notice}</span>
        {view.action && <ActionButton action={view.action} onAction={onAction} outline />}
      </Notice>
    </div>
  );
}

function ActionButton({
  action,
  onAction,
  outline = false,
}: {
  action: NonNullable<SaveView["action"]>;
  onAction: RunSaveAction;
  outline?: boolean;
}) {
  const href = useRouterState({ select: ({ location }) => location.href });
  const variant = outline ? "outline" : "default";
  const className = outline ? "text-foreground" : undefined;
  const { type, label } = action;
  if (type === "reconnect") {
    return (
      <ConnectForm>
        <Button type="submit" size="sm" variant={variant} className={className}>
          {label}
        </Button>
      </ConnectForm>
    );
  }
  if (type === "login") {
    // ログイン中の利用者を読み直すため、ページごと移る。
    return (
      <a href={loginUrl(href)} className={cn(buttonVariants({ size: "sm", variant }), className)}>
        {label}
      </a>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={className}
      onClick={() => onAction(type)}
    >
      {label}
    </Button>
  );
}
