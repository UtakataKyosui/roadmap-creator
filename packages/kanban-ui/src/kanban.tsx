"use client";

import { Accessibility, PointerActivationConstraints } from "@dnd-kit/dom";
import {
  DragDropProvider,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/react";
import { GripVertical } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { applyMove, locate, moveOver } from "./columns";
import { KanbanContext, type KanbanContextValue } from "./context";
import { format, kanbanLabels, type KanbanLabels } from "./labels";
import type { KanbanBoardState, KanbanColumnState, KanbanMoveCommand } from "./types";
import { cn } from "./ui-deps";

export type KanbanProps<Item, ColumnId extends string> = Omit<ComponentProps<"div">, "children"> & {
  // useKanban の戻り値。
  board: KanbanBoardState<Item, ColumnId>;
  // 列の見出し（データ）。
  columnTitles: Record<ColumnId, string>;
  labels?: Partial<KanbanLabels>;
  getItemId: (item: Item) => string;
  getItemLabel: (item: Item) => string;
  // true の間は、ドラッグもボタンでの移動もできない。
  disabled?: boolean;
  // ドラッグ中に指に付いてくる表示。省くと題名だけ。
  renderOverlay?: (item: Item) => ReactNode;
  // 画面に出す順の列を受け取り、列とカードを描く。
  children: (columns: KanbanColumnState<Item, ColumnId>[]) => ReactNode;
};

// タッチでは、つまみに触れて少し動かすと掴む（つまみは touch-action: none）。
const sensors = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === "touch"
        ? [new PointerActivationConstraints.Distance({ value: 4 })]
        : undefined,
  }),
  KeyboardSensor,
];

export function Kanban<Item, ColumnId extends string>({
  board,
  columnTitles,
  labels: overrides,
  getItemId,
  getItemLabel,
  disabled = false,
  renderOverlay,
  children,
  className,
  ...props
}: KanbanProps<Item, ColumnId>) {
  const labels = { ...kanbanLabels, ...overrides };
  // ドラッグ中の移動先と、指示して保存を待っている移動。
  const [preview, setPreviewState] = useState<KanbanMoveCommand<ColumnId> | null>(null);
  const [sent, setSent] = useState<KanbanMoveCommand<ColumnId> | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [keyboardDragging, setKeyboardDragging] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // dnd-kit の出来事は再描画より先に続くため、最新の移動先を ref にも持つ。
  const previewRef = useRef(preview);
  const setPreview = (next: KanbanMoveCommand<ColumnId> | null) => {
    previewRef.current = next;
    setPreviewState(next);
  };
  const root = useRef<HTMLDivElement>(null);
  // 別の列へ移るとカードの要素が作り直されるため、戻し先のフォーカスを覚えておく。
  const focusRequest = useRef<{ itemId: string; control: string } | null>(null);
  const wasMoving = useRef(board.moving);

  const pending = board.moving ? sent : null;
  const columns = applyMove(board.columns, preview ?? pending, getItemId);

  const itemLabel = (itemId: string) => {
    const item = board.columns
      .flatMap((column) => column.items)
      .find((candidate) => getItemId(candidate) === itemId);
    return item === undefined ? itemId : getItemLabel(item);
  };
  const columnTitle = (columnId: string) => columnTitles[columnId as ColumnId] ?? columnId;
  const describe = (template: string, itemId: string, view = columns) => {
    const at = locate(view, itemId, getItemId);
    return format(template, {
      item: itemLabel(itemId),
      column: at ? columnTitle(at.columnId) : "",
      position: at ? at.index + 1 : "",
      total: at ? at.total : "",
    });
  };
  // 読み上げの部品は一度だけ作り、文言は最新のものを ref から読む。
  const latest = useRef({ labels, describe });
  latest.current = { labels, describe };
  const [accessibility] = useState(() =>
    Accessibility.configure({
      screenReaderInstructions: {
        get draggable() {
          return latest.current.labels.instructions;
        },
      },
      announcements: {
        dragstart: ({ operation: { source } }: DragStartEvent) =>
          source
            ? latest.current.describe(latest.current.labels.pickedUp, String(source.id))
            : undefined,
        dragend: ({ operation: { source, target }, canceled }: DragEndEvent) =>
          source
            ? latest.current.describe(
                canceled || !target
                  ? latest.current.labels.cancelled
                  : latest.current.labels.dropped,
                String(source.id),
              )
            : undefined,
      },
    }),
  );

  const send = (move: KanbanMoveCommand<ColumnId>) => {
    if (board.moving || disabled) return;
    setSent(move);
    setAnnouncement("");
    void board.move(move);
  };

  const onDragStart = ({ operation }: DragStartEvent) => {
    if (!operation.source) return;
    setDraggingId(String(operation.source.id));
    setAnnouncement("");
    const keyboard = operation.activatorEvent instanceof KeyboardEvent;
    setKeyboardDragging(keyboard);
    focusRequest.current = keyboard
      ? { itemId: String(operation.source.id), control: "handle" }
      : null;
  };

  const onDragOver = ({ operation }: DragOverEvent) => {
    const { source, target, position } = operation;
    if (!source || !target) return;
    const itemId = String(source.id);
    const view = applyMove(board.columns, previewRef.current, getItemId);
    const columnId = (target.data as { columnId?: ColumnId }).columnId;
    const next = moveOver(
      view,
      itemId,
      target.type === "column" && columnId !== undefined
        ? { columnId }
        : {
            itemId: String(target.id),
            below: position.current.y > (target.shape?.center.y ?? Infinity),
          },
      getItemId,
    );
    if (!next) return;
    setPreview(next);
    setAnnouncement(describe(labels.movedTo, itemId, applyMove(board.columns, next, getItemId)));
  };

  const onDragEnd = ({ operation, canceled }: DragEndEvent) => {
    const move = previewRef.current;
    setPreview(null);
    setDraggingId(null);
    setKeyboardDragging(false);
    setAnnouncement("");
    // Escape と、列の外で離したときは、何も送らない。
    if (canceled || !operation.target || !move) return;
    const from = locate(board.columns, move.itemId, getItemId);
    if (!from || (from.columnId === move.columnId && from.index === move.index)) return;
    send(move);
  };

  useLayoutEffect(() => {
    if (wasMoving.current && !board.moving && sent) {
      // 指示した位置に state が並んでいるときだけ、移動したと伝える。
      const at = locate(board.columns, sent.itemId, getItemId);
      if (!board.failure && at?.columnId === sent.columnId && at.index === sent.index) {
        setAnnouncement(describe(labels.saved, sent.itemId, board.columns));
      }
      setSent(null);
    }
    wasMoving.current = board.moving;

    const request = focusRequest.current;
    const container = root.current;
    if (!request || !container) return;
    const { activeElement, body } = container.ownerDocument;
    if (!activeElement || activeElement === body) {
      [...container.querySelectorAll<HTMLElement>("[data-kanban-control]")]
        .find(
          (element) =>
            element.dataset.kanbanItem === request.itemId &&
            element.dataset.kanbanControl === request.control,
        )
        ?.focus();
    }
    if (draggingId === null && !board.moving) focusRequest.current = null;
  });

  const context: KanbanContextValue = {
    labels,
    locked: board.moving || disabled,
    itemLabel,
    columnTitle,
    count: (columnId) => columns.find((column) => column.id === columnId)?.items.length ?? 0,
    position: (itemId) => locate(columns, itemId, getItemId),
    move: (move) => {
      if (move.control) focusRequest.current = { itemId: move.itemId, control: move.control };
      send(move as KanbanMoveCommand<ColumnId>);
    },
    retry: () => {
      if (!board.failure || board.moving || disabled) return;
      focusRequest.current = { itemId: board.failure.move.itemId, control: "handle" };
      setSent(board.failure.move);
      setAnnouncement("");
      void board.retry();
    },
    keyboardDragging,
    pendingId: pending?.itemId ?? null,
    failure: board.failure?.move ?? null,
  };

  const dragged =
    draggingId === null
      ? undefined
      : board.columns
          .flatMap((column) => column.items)
          .find((item) => getItemId(item) === draggingId);

  return (
    <KanbanContext value={context}>
      <DragDropProvider
        sensors={sensors}
        plugins={(defaults) => [...defaults, accessibility]}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
      >
        <div
          {...props}
          ref={root}
          data-slot="kanban"
          className={cn("flex min-w-0 flex-col gap-3", className)}
        >
          {children(columns)}
          <p role="status" data-slot="kanban-announcement" className="sr-only">
            {announcement}
          </p>
        </div>
        <DragOverlay>
          {dragged === undefined ? null : (
            <div
              data-slot="kanban-overlay"
              className="flex cursor-grabbing items-start gap-2 rounded-lg border bg-card p-3 text-sm text-card-foreground shadow-lg ring-2 ring-ring"
            >
              {renderOverlay ? (
                renderOverlay(dragged)
              ) : (
                <>
                  <GripVertical aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 wrap-anywhere">{getItemLabel(dragged)}</span>
                </>
              )}
            </div>
          )}
        </DragOverlay>
      </DragDropProvider>
    </KanbanContext>
  );
}
