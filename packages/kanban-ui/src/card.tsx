"use client";

import { pointerIntersection } from "@dnd-kit/collision";
import { SortableKeyboardPlugin } from "@dnd-kit/dom/sortable";
import { useSortable } from "@dnd-kit/react/sortable";
import { ArrowDown, ArrowUp, GripVertical, LoaderCircle, TriangleAlert } from "lucide-react";
import type { ComponentProps } from "react";
import { CardContext, useCardContext, useColumnId, useKanbanContext } from "./context";
import { format } from "./labels";
import { Button, cn } from "./ui-deps";

// 既定の OptimisticSortingPlugin は DOM を直接並べ替え、React の再描画と食い違うため使わない。
const plugins = [SortableKeyboardPlugin];

export function KanbanCard({
  itemId,
  className,
  children,
  ...props
}: ComponentProps<"li"> & { itemId: string }) {
  const columnId = useColumnId();
  const { locked, position, pendingId, failure, labels, itemLabel } = useKanbanContext();
  const { ref, handleRef, isDragSource } = useSortable({
    id: itemId,
    index: position(itemId)?.index ?? 0,
    group: columnId,
    type: "card",
    accept: "card",
    disabled: locked,
    plugins,
    // 重なりはポインターの位置で決める。形の重なりでは、空の列の上で隣の列のカードが選ばれる。
    collisionDetector: pointerIntersection,
  });
  const pending = pendingId === itemId;
  const failed = failure?.itemId === itemId;
  const Icon = pending ? LoaderCircle : failed ? TriangleAlert : null;
  return (
    <CardContext value={{ itemId, handleRef }}>
      <li
        {...props}
        ref={ref}
        data-slot="kanban-card"
        data-card={itemId}
        data-dragging={isDragSource || undefined}
        data-pending={pending || undefined}
        data-failed={failed || undefined}
        className={cn(
          "flex min-w-0 items-start gap-1 rounded-lg border bg-card p-2 text-sm text-card-foreground shadow-xs data-dragging:border-dashed data-dragging:opacity-50 data-failed:border-destructive data-pending:border-dashed",
          className,
        )}
      >
        {children}
        {Icon && (
          <span className="shrink-0 p-1">
            <Icon
              aria-hidden
              className={cn(
                "size-4",
                pending ? "animate-spin motion-reduce:animate-none" : "text-destructive",
              )}
            />
            <span className="sr-only">
              {format(pending ? labels.saving : labels.failed, { item: itemLabel(itemId) })}
            </span>
          </span>
        )}
      </li>
    </CardContext>
  );
}

// つまみ。ここだけで掴むので、カードの上では縦にスクロールできる。
export function KanbanCardHandle({ className, ...props }: ComponentProps<typeof Button>) {
  const { itemId, handleRef } = useCardContext();
  const { labels, itemLabel, locked } = useKanbanContext();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      {...props}
      ref={handleRef}
      aria-label={format(labels.handle, { item: itemLabel(itemId) })}
      aria-disabled={locked}
      data-slot="kanban-card-handle"
      data-kanban-item={itemId}
      data-kanban-control="handle"
      className={cn(
        "size-8 shrink-0 cursor-grab touch-none text-muted-foreground aria-disabled:cursor-default aria-disabled:opacity-50 pointer-coarse:size-11",
        className,
      )}
    >
      <GripVertical aria-hidden />
    </Button>
  );
}

// ドラッグできない人と、ドラッグしづらい場面のための上下の移動。
export function KanbanMoveButtons({ className, ...props }: ComponentProps<"div">) {
  const { itemId } = useCardContext();
  const { labels, itemLabel, locked, dragging, position, move } = useKanbanContext();
  const at = position(itemId);
  const button = (control: "up" | "down") => {
    const index = (at?.index ?? 0) + (control === "up" ? -1 : 1);
    const unavailable = locked || dragging || !at || index < 0 || index >= at.total;
    const Icon = control === "up" ? ArrowUp : ArrowDown;
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={format(control === "up" ? labels.moveUp : labels.moveDown, {
          item: itemLabel(itemId),
        })}
        // disabled にするとフォーカスを失うため、aria-disabled にする。
        aria-disabled={unavailable}
        className="size-8 text-muted-foreground aria-disabled:opacity-40 pointer-coarse:size-11"
        data-kanban-item={itemId}
        data-kanban-control={control}
        onClick={() => {
          if (!unavailable) move({ itemId, columnId: at.columnId, index, control });
        }}
      >
        <Icon aria-hidden />
      </Button>
    );
  };
  return (
    <div data-slot="kanban-move-buttons" className={cn("flex shrink-0", className)} {...props}>
      {button("up")}
      {button("down")}
    </div>
  );
}
