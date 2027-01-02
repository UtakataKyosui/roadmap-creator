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
  // カードの版。渡すと、保存中に動かしたカードの新しい版が届いたとき、指示した位置より優先して表示する。
  getItemVersion?: (item: Item) => unknown;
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
  getItemVersion,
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
  const [sentVersion, setSentVersion] = useState<unknown>();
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
  // 掴んでから放すまで。dnd-kit の dragover は、dragend より後に届くことがある。
  const active = useRef(false);
  // 移動を指示してから描き直すまでの、次の指示を止める印。
  const sending = useRef(false);
  const wasLocked = useRef(false);
  // 一度表示した題名。カードが消えた後の読み上げと失敗の表示で使う。
  const knownLabels = useRef(new Map<string, string>());
  for (const column of board.columns) {
    for (const item of column.items) knownLabels.current.set(getItemId(item), getItemLabel(item));
  }

  const locked = board.moving || board.disabled === true || disabled;
  // 失敗した後は、onSettled（再取得など）が終わる前でも、元の並びを出す。
  const pending = board.moving && !board.failure ? sent : null;
  const versionOf = (itemId: string) => {
    const item = board.columns
      .flatMap((column) => column.items)
      .find((candidate) => getItemId(candidate) === itemId);
    return item && getItemVersion?.(item);
  };
  const replaced = pending !== null && versionOf(pending.itemId) !== sentVersion;
  // 保存中の移動を反映した並びに、ドラッグの仮の位置を重ねる。
  // 掴んでいる間に受け付けなくなったら、仮の位置は出さない。
  const columns = applyMove(
    applyMove(board.columns, replaced ? null : pending, getItemId),
    locked ? null : preview,
    getItemId,
  );

  const itemLabel = (itemId: string) => knownLabels.current.get(itemId) ?? itemId;
  // 落としても移動しないか。読み上げと onDragEnd で、同じ判断をする。
  const refused = (itemId: string, target: unknown, canceled: boolean) =>
    canceled || !target || locked || !locate(board.columns, itemId, getItemId);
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
  const latest = useRef({ labels, describe, refused });
  latest.current = { labels, describe, refused };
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
                latest.current.refused(String(source.id), target, canceled)
                  ? latest.current.labels.cancelled
                  : latest.current.labels.dropped,
                String(source.id),
              )
            : undefined,
      },
    }),
  );

  const send = (move: KanbanMoveCommand<ColumnId>) => {
    if (locked || sending.current) return;
    sending.current = true;
    setSent(move);
    setSentVersion(versionOf(move.itemId));
    setAnnouncement("");
    void board.move(move);
  };

  const onDragStart = ({ operation }: DragStartEvent) => {
    if (!operation.source) return;
    active.current = true;
    setPreview(null);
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
    // 放した後に届いた dragover で仮の位置を置くと、並びが古いまま残る。
    if (!active.current) return;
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
    if (locked) return;
    setAnnouncement(describe(labels.movedTo, itemId, applyMove(board.columns, next, getItemId)));
  };

  const onDragEnd = ({ operation, canceled }: DragEndEvent) => {
    const move = previewRef.current;
    active.current = false;
    setPreview(null);
    setDraggingId(null);
    setKeyboardDragging(false);
    setAnnouncement("");
    // Escape、列の外で離したとき、受け付けないときは、何も送らない。
    if (!move || refused(move.itemId, operation.target, canceled)) return;
    const from = locate(board.columns, move.itemId, getItemId);
    // 掴んでいる間にカードが減ると位置がはみ出すため、反映した後の位置で比べる。
    const to = locate(applyMove(board.columns, move, getItemId), move.itemId, getItemId);
    if (!from || !to || (from.columnId === to.columnId && from.index === to.index)) return;
    send({ ...move, index: to.index });
  };

  useLayoutEffect(() => {
    // ドラッグ中に仮の位置を消すか戻したら、いまの位置を伝え直す。
    if (wasLocked.current !== locked) {
      wasLocked.current = locked;
      if (preview && locate(columns, preview.itemId, getItemId)) {
        setAnnouncement(describe(labels.movedTo, preview.itemId));
      }
    }

    // 移動が終わったか、無視されたら、指示した移動を捨てる。残すと、後の保存中に表示してしまう。
    if (!board.moving) {
      if (sent) {
        // 指示した位置に state が並んでいるときだけ、移動したと伝える。
        const at = locate(board.columns, sent.itemId, getItemId);
        if (!board.failure && at?.columnId === sent.columnId && at.index === sent.index) {
          setAnnouncement(describe(labels.saved, sent.itemId, board.columns));
        }
        setSent(null);
      }
      sending.current = false;
    }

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
    locked,
    dragging: draggingId !== null,
    itemLabel,
    columnTitle,
    count: (columnId) => columns.find((column) => column.id === columnId)?.items.length ?? 0,
    position: (itemId) => locate(columns, itemId, getItemId),
    move: (move) => {
      if (draggingId !== null) return;
      if (move.control) focusRequest.current = { itemId: move.itemId, control: move.control };
      send(move as KanbanMoveCommand<ColumnId>);
    },
    retry: () => {
      if (!board.failure || locked || sending.current || draggingId !== null) return;
      sending.current = true;
      // 失敗した移動を指示した部品へ戻す。ドラッグなら、つまみ。
      const { itemId, control = "handle" } = board.failure.move;
      focusRequest.current = { itemId, control };
      setSent(board.failure.move);
      setSentVersion(versionOf(itemId));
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
          {/* 掴んでいない間も要素が残るため、並びの余白（gap）に数えないようにする。 */}
          <div className="absolute">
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
          </div>
        </div>
      </DragDropProvider>
    </KanbanContext>
  );
}
