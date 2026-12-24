import type { TaskPriority, TaskStatus } from "@roadmapper/api-contract/models";
import {
  PRIORITY_LABEL,
  PRIORITY_TONE,
  STATUS_FILL,
  STATUS_LABEL,
  STATUS_TONE,
} from "@roadmapper/domain/task";
import { cn } from "../lib/utils";

const base =
  "inline-flex shrink-0 items-center rounded-[5px] px-1.5 py-0.5 text-[11px] leading-4 font-semibold whitespace-nowrap";

export function StatusBadge({ status }: { status: TaskStatus }) {
  return <span className={cn(base, STATUS_TONE[status])}>{STATUS_LABEL[status]}</span>;
}

// 色だけに頼らないよう、必ずステータス名と並べて使う。
export function StatusDot({ status, className }: { status: TaskStatus; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", STATUS_FILL[status], className)}
    />
  );
}

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  return (
    <span className={cn(base, PRIORITY_TONE[priority])}>
      <span className="sr-only">優先度</span>
      {PRIORITY_LABEL[priority]}
    </span>
  );
}

export function LabelChip({ name, color }: { name: string; color: string }) {
  return (
    <span
      className={cn(
        base,
        "max-w-full min-w-0 shrink gap-1 border font-normal text-muted-foreground",
      )}
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <span className="truncate">{name}</span>
    </span>
  );
}
