import { useRef, useState, type DragEvent } from "react";
import { columnItems, type KanbanAccessors, type KanbanMove } from "./items";

export type KanbanOptions<Item, ColumnId extends string> = KanbanAccessors<Item, ColumnId> & {
  // 表示する順の列。
  columns: readonly ColumnId[];
  items: readonly Item[];
  // 移動を実行する。移動の指示と同じ処理の中で、同期的に呼ぶ。reject すると failure に入る。
  onMove: (move: KanbanMove<ColumnId>) => void | Promise<void>;
  // onMove の成功・失敗の後に呼ぶ。終わるまで次の移動を受け付けない（再取得などに使う）。
  onSettled?: (move: KanbanMove<ColumnId>) => void | Promise<void>;
  // true の間は、移動もドラッグも受け付けない。
  disabled?: boolean;
};

export type KanbanDropProps = {
  onDragOver: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
};

export type KanbanHandleProps = {
  draggable: boolean;
  onDragStart: (event: DragEvent) => void;
  onDragEnd: () => void;
};

export type KanbanColumn<Item, ColumnId extends string> = {
  id: ColumnId;
  items: Item[];
  props: KanbanDropProps;
};

export type KanbanFailure<ColumnId extends string> = {
  error: unknown;
  move: KanbanMove<ColumnId>;
};

export type Kanban<Item, ColumnId extends string> = {
  columns: KanbanColumn<Item, ColumnId>[];
  moving: boolean;
  draggingId: string | null;
  failure: KanbanFailure<ColumnId> | null;
  move: (move: KanbanMove<ColumnId>) => Promise<void>;
  retry: () => Promise<void>;
  getItemProps: (itemId: string) => KanbanDropProps;
  getHandleProps: (itemId: string) => KanbanHandleProps;
};

export const useKanban = <Item, ColumnId extends string>(
  options: KanbanOptions<Item, ColumnId>,
): Kanban<Item, ColumnId> => {
  const { columns, items, getItemId, onMove, onSettled, disabled = false } = options;
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<KanbanFailure<ColumnId> | null>(null);
  const [moving, setMoving] = useState(false);
  // 再描画の前に二重に呼ばれても、1回だけ実行する。
  const locked = useRef(false);

  const has = (itemId: string) => items.some((item) => getItemId(item) === itemId);

  const move = async (command: KanbanMove<ColumnId>) => {
    if (locked.current || disabled || !has(command.itemId)) return;
    locked.current = true;
    setMoving(true);
    setFailure(null);
    try {
      try {
        await onMove(command);
      } catch (error) {
        setFailure({ error, move: command });
      }
      await onSettled?.(command);
    } finally {
      locked.current = false;
      setMoving(false);
    }
  };

  const retry = async () => {
    if (!failure || locked.current || disabled) return;
    // 対象のカードがなくなっていれば、失敗の表示だけを消す。
    if (!has(failure.move.itemId)) {
      setFailure(null);
      return;
    }
    await move(failure.move);
  };

  const accepting = draggingId !== null && !moving && !disabled;

  const grouped = columns.map((id) => ({ id, items: columnItems(items, id, options) }));

  // 落とした先の列で、動かすカードを除いて数える。target がなければ末尾。
  const drop = (columnId: ColumnId, targetId?: string) => {
    if (draggingId === null) return;
    const siblings = (grouped.find((column) => column.id === columnId)?.items ?? []).filter(
      (item) => getItemId(item) !== draggingId,
    );
    const index =
      targetId === undefined
        ? siblings.length
        : siblings.findIndex((item) => getItemId(item) === targetId);
    if (index < 0) return;
    setDraggingId(null);
    void move({ itemId: draggingId, columnId, index });
  };

  return {
    columns: grouped.map((column) => ({
      ...column,
      props: {
        onDragOver: (event) => {
          if (accepting) event.preventDefault();
        },
        onDrop: (event) => {
          event.preventDefault();
          if (accepting) drop(column.id);
        },
      },
    })),
    moving,
    draggingId,
    failure,
    move,
    retry,
    getItemProps: (itemId) => ({
      onDragOver: (event) => {
        if (accepting) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      onDrop: (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!accepting || draggingId === itemId) return;
        const column = grouped.find((candidate) =>
          candidate.items.some((item) => getItemId(item) === itemId),
        );
        if (column) drop(column.id, itemId);
      },
    }),
    getHandleProps: (itemId) => ({
      draggable: !moving && !disabled,
      onDragStart: (event) => {
        if (moving || disabled) return;
        event.dataTransfer.setData("text/plain", itemId);
        event.dataTransfer.effectAllowed = "move";
        setDraggingId(itemId);
      },
      onDragEnd: () => setDraggingId(null),
    }),
  };
};
