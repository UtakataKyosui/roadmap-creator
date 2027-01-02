"use client";

import { useDroppable } from "@dnd-kit/react";
import type { ComponentProps } from "react";
import { ColumnContext, useColumnId, useKanbanContext } from "./context";
import { format } from "./labels";
import { cn } from "./ui-deps";

// 列を横に並べる。狭い画面では横にスクロールする。
export function KanbanBoard({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="kanban-board"
      className={cn("relative flex min-w-0 items-stretch gap-3 overflow-x-auto p-1", className)}
      {...props}
    />
  );
}

export function KanbanColumn({
  columnId,
  className,
  children,
  ...props
}: ComponentProps<"section"> & { columnId: string }) {
  const { columnTitle, keyboardDragging } = useKanbanContext();
  // ポインターでは、余白にも落とせる。カードより優先度を下げる。
  // キーボードでは、列全体が移動先になると位置がずれるため使わない。
  const { ref, isDropTarget } = useDroppable({
    id: `kanban-column:${columnId}`,
    type: "column",
    accept: "card",
    collisionPriority: 1,
    disabled: keyboardDragging,
    data: { columnId },
  });
  return (
    <ColumnContext value={columnId}>
      <section
        {...props}
        ref={ref}
        aria-label={columnTitle(columnId)}
        data-slot="kanban-column"
        data-column={columnId}
        data-drop-target={isDropTarget || undefined}
        className={cn(
          "flex w-[80%] max-w-80 shrink-0 flex-col gap-2 rounded-xl border border-transparent bg-muted p-2 data-drop-target:border-ring md:w-auto md:max-w-none md:min-w-56 md:flex-1 md:shrink md:basis-0",
          className,
        )}
      >
        {children}
      </section>
    </ColumnContext>
  );
}

export function KanbanColumnHeader({ className, children, ...props }: ComponentProps<"h2">) {
  const columnId = useColumnId();
  const { columnTitle, count, labels } = useKanbanContext();
  return (
    <h2
      data-slot="kanban-column-header"
      className={cn("flex items-center gap-2 px-1 pt-1 text-sm font-semibold", className)}
      {...props}
    >
      {children ?? <span className="min-w-0 wrap-anywhere">{columnTitle(columnId)}</span>}
      <span className="font-normal text-muted-foreground tabular-nums">
        <span aria-hidden>{count(columnId)}</span>
        <span className="sr-only">{format(labels.count, { count: count(columnId) })}</span>
      </span>
    </h2>
  );
}

// 空の列の移動先。カードと同じくらいの大きさと優先度にして、矢印キーでも選べるようにする。
function EmptySlot({ className, children, ...props }: ComponentProps<"p">) {
  const columnId = useColumnId();
  const { labels } = useKanbanContext();
  const { ref } = useDroppable({
    id: `kanban-empty:${columnId}`,
    type: "column",
    accept: "card",
    data: { columnId },
  });
  return (
    <p
      {...props}
      ref={ref}
      data-slot="kanban-empty"
      className={cn(
        "rounded-lg border border-dashed px-2 py-4 text-sm text-muted-foreground",
        className,
      )}
    >
      {children ?? labels.emptyColumn}
    </p>
  );
}

export function KanbanCards({
  empty,
  className,
  children,
  ...props
}: ComponentProps<"ol"> & {
  // 空の列の表示。省くと labels.emptyColumn。
  empty?: ComponentProps<"p">;
}) {
  const columnId = useColumnId();
  const { count } = useKanbanContext();
  return (
    <>
      <ol data-slot="kanban-cards" className={cn("flex flex-col gap-2", className)} {...props}>
        {children}
      </ol>
      {count(columnId) === 0 && <EmptySlot {...empty} />}
    </>
  );
}
