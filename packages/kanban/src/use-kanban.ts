import { Cause, Effect, Result } from "effect";
import { useRef, useState, type DragEvent } from "react";
import { columnItems, type KanbanAccessors, type KanbanMove } from "./items";

export type KanbanOptions<Item, ColumnId extends string, E = unknown> = KanbanAccessors<
  Item,
  ColumnId
> & {
  // 表示する順の列。
  columns: readonly ColumnId[];
  items: readonly Item[];
  // 移動を実行する。移動の指示と同じ処理の中で、同期的に呼ぶ。失敗（reject、Effect の失敗）は failure に入る。
  // Effect と Promise は、1つの関数の中で混ぜない（failure.error の型を保つため）。
  onMove:
    | ((move: KanbanMove<ColumnId>) => void | Promise<void>)
    | ((move: KanbanMove<ColumnId>) => Effect.Effect<void, E>);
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

// defect が true の失敗は、想定外の例外か中断で、error の型は分からない。
export type KanbanFailure<ColumnId extends string, E = unknown> = {
  move: KanbanMove<ColumnId>;
} & ({ defect?: false; error: E } | { defect: true; error: unknown });

export type Kanban<Item, ColumnId extends string, E = unknown> = {
  columns: KanbanColumn<Item, ColumnId>[];
  moving: boolean;
  // useKanban に渡した disabled。
  disabled: boolean;
  draggingId: string | null;
  failure: KanbanFailure<ColumnId, E> | null;
  move: (move: KanbanMove<ColumnId>) => Promise<void>;
  retry: () => Promise<void>;
  getItemProps: (itemId: string) => KanbanDropProps;
  getHandleProps: (itemId: string) => KanbanHandleProps;
};

// 利用側の関数をすぐに呼び、結果が Effect でも Promise でも値でも、1つの Effect にそろえる。
const attempt = <E>(run: () => unknown): Effect.Effect<void, E> => {
  let result: unknown;
  try {
    result = run();
  } catch (error) {
    // Effect を返す前の例外は、型 E の失敗ではないため、defect にする。
    return Effect.die(error);
  }
  if (Effect.isEffect(result)) return result as Effect.Effect<void, E>;
  const pending = Promise.resolve(result);
  return Effect.tryPromise({
    try: async () => {
      await pending;
    },
    catch: (error) => error as E,
  });
};

const toFailure = <ColumnId extends string, E>(
  cause: Cause.Cause<E>,
  move: KanbanMove<ColumnId>,
): KanbanFailure<ColumnId, E> => {
  const error = Cause.findError(cause);
  return !Cause.hasDies(cause) && Result.isSuccess(error)
    ? { error: error.success, move }
    : { error: Cause.squash(cause), defect: true, move };
};

export const useKanban = <Item, ColumnId extends string, E = unknown>(
  options: KanbanOptions<Item, ColumnId, E>,
): Kanban<Item, ColumnId, E> => {
  const { columns, items, getItemId, onMove, onSettled, disabled = false } = options;
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<KanbanFailure<ColumnId, E> | null>(null);
  const [moving, setMoving] = useState(false);
  // 再描画の前に二重に呼ばれても、1回だけ実行する。
  const locked = useRef(false);

  const has = (itemId: string) => items.some((item) => getItemId(item) === itemId);

  // コンポーネントがなくなっても中断しない。送信中の保存は最後まで進める。
  const move = (command: KanbanMove<ColumnId>): Promise<void> => {
    if (locked.current || disabled || !has(command.itemId)) return Promise.resolve();
    locked.current = true;
    setMoving(true);
    setFailure(null);
    return Effect.runPromise(
      attempt<E>(() => onMove(command)).pipe(
        Effect.catchCause((cause) => Effect.sync(() => setFailure(toFailure(cause, command)))),
        Effect.andThen(Effect.suspend(() => attempt<unknown>(() => onSettled?.(command)))),
        Effect.ensuring(
          Effect.sync(() => {
            locked.current = false;
            setMoving(false);
          }),
        ),
      ),
    );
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
    disabled,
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
