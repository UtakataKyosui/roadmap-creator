import { CalendarDays, GripVertical, MessageSquare } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import type { Label, Task, User } from "@roadmapper/api-contract/models";
import { formatShortDate, isOverdue } from "@roadmapper/domain/calendar-date";
import { STATUS_ACCENT } from "@roadmapper/domain/task";
import { cn } from "../lib/utils";
import { Avatar } from "./Avatar";
import { LabelChip, PriorityBadge } from "./badges";

type Props = {
  task: Task;
  assignee?: Pick<User, "name" | "avatarUrl">;
  labels?: Label[];
  today: string;
  // ドラッグ用のハンドルに渡す属性（ボードが dnd のリスナーを渡す）。
  handleProps?: ComponentPropsWithoutRef<"button">;
  // カード下部の操作（ボードのステータス選択・並べ替えボタン）。
  footer?: ReactNode;
  className?: string;
  onOpen?: () => void;
};

// ボードのカード。長いタイトルは2行で省略し、担当者・期限が未設定でも崩れない。
export function TaskCard({
  task,
  assignee,
  labels = [],
  today,
  handleProps,
  footer,
  className,
  onOpen,
}: Props) {
  const overdue = isOverdue(task.dueDate, task.status, today);
  return (
    <article
      className={cn(
        "overflow-hidden rounded-lg border bg-surface text-sm shadow-[0_1px_2px_#26362e0f]",
        className,
      )}
    >
      <div className={cn("space-y-2.5 border-l-3 px-3 pt-3 pb-2", STATUS_ACCENT[task.status])}>
        <div className="flex items-start gap-1.5">
          {/* ドラッグはポインター専用のため、Tabの順には入れない。 */}
          <button
            type="button"
            tabIndex={-1}
            aria-label={`「${task.title}」を移動`}
            className="-ml-1 cursor-grab rounded-sm p-0.5 text-subtle-foreground hover:bg-surface-subtle disabled:cursor-default"
            {...handleProps}
          >
            <GripVertical className="size-3.5" />
          </button>
          <h3 className="line-clamp-2 min-w-0 flex-1 leading-[1.5] font-semibold break-words">
            {onOpen ? (
              <button
                type="button"
                data-task-title={task.id}
                className="text-left hover:text-indigo"
                onClick={onOpen}
              >
                {task.title}
              </button>
            ) : (
              task.title
            )}
          </h3>
        </div>
        {labels.length > 0 && (
          <ul className="flex min-w-0 flex-wrap gap-1">
            {labels.map((label) => (
              <li key={label.id} className="flex max-w-full">
                <LabelChip name={label.name} color={label.color} />
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-3 text-xs text-subtle-foreground">
          <PriorityBadge priority={task.priority} />
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1",
              overdue && "font-semibold text-danger",
            )}
          >
            <CalendarDays className="size-3.5" aria-hidden />
            <span className="sr-only">期限</span>
            {formatShortDate(task.dueDate)}
            {overdue && <span className="sr-only">（期限超過）</span>}
          </span>
          <span className="inline-flex shrink-0 items-center gap-1">
            <MessageSquare className="size-3.5" aria-hidden />
            <span className="sr-only">学習メモ</span>
            {task.commentCount}
          </span>
          <Avatar user={assignee} className="ml-auto" />
        </div>
        {footer && <div className="border-t pt-1.5">{footer}</div>}
      </div>
    </article>
  );
}
