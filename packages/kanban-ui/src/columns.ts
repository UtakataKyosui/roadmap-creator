// 列の並びを扱う純粋な関数。
import type { KanbanColumnState, KanbanMoveCommand } from "./types";

export type KanbanPosition<ColumnId extends string> = {
  columnId: ColumnId;
  index: number;
  total: number;
};

export const locate = <Item, ColumnId extends string>(
  columns: readonly KanbanColumnState<Item, ColumnId>[],
  itemId: string,
  getItemId: (item: Item) => string,
): KanbanPosition<ColumnId> | null => {
  for (const column of columns) {
    const index = column.items.findIndex((item) => getItemId(item) === itemId);
    if (index >= 0) return { columnId: column.id, index, total: column.items.length };
  }
  return null;
};

// 移動の指示を反映した並びを返す。対象がなければ、そのまま返す。
export const applyMove = <Item, ColumnId extends string>(
  columns: KanbanColumnState<Item, ColumnId>[],
  move: KanbanMoveCommand<ColumnId> | null,
  getItemId: (item: Item) => string,
): KanbanColumnState<Item, ColumnId>[] => {
  if (!move) return columns;
  const item = columns
    .flatMap((column) => column.items)
    .find((candidate) => getItemId(candidate) === move.itemId);
  if (item === undefined || !columns.some((column) => column.id === move.columnId)) return columns;
  return columns.map((column) => {
    const items = column.items.filter((candidate) => getItemId(candidate) !== move.itemId);
    if (column.id === move.columnId) items.splice(Math.max(0, move.index), 0, item);
    return { ...column, items };
  });
};

// ドラッグ中のカードが重なった相手から、次の移動先を求める。変わらなければ null。
export const moveOver = <Item, ColumnId extends string>(
  columns: readonly KanbanColumnState<Item, ColumnId>[],
  itemId: string,
  over: { columnId: ColumnId } | { itemId: string; below: boolean },
  getItemId: (item: Item) => string,
): KanbanMoveCommand<ColumnId> | null => {
  const from = locate(columns, itemId, getItemId);
  if (!from) return null;
  if ("columnId" in over) {
    // 列の余白。別の列から来たときだけ、末尾に入れる。
    if (over.columnId === from.columnId) return null;
    const column = columns.find((candidate) => candidate.id === over.columnId);
    return column ? { itemId, columnId: column.id, index: column.items.length } : null;
  }
  const to = over.itemId === itemId ? null : locate(columns, over.itemId, getItemId);
  if (!to) return null;
  // 同じ列では相手の位置と入れ替わり、別の列では相手の前か後ろに入る。
  const offset = to.columnId !== from.columnId && over.below ? 1 : 0;
  return { itemId, columnId: to.columnId, index: to.index + offset };
};
