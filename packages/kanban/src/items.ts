// 列と並びを求める純粋な関数。

export type KanbanAccessors<Item, ColumnId extends string> = {
  getItemId: (item: Item) => string;
  getColumnId: (item: Item) => ColumnId;
  // 列の中の並び順。省くと items の順のまま。
  compareItems?: (a: Item, b: Item) => number;
};

// 移動の指示。index は、動かすカードを除いて数えた移動先の位置。
export type KanbanMove<ColumnId extends string> = {
  itemId: string;
  columnId: ColumnId;
  index: number;
  // 移動を指示した部品の名前。移動後のフォーカスの戻し先などに、利用側が使う。
  control?: string;
};

export type KanbanDestination<Item, ColumnId extends string> = {
  item: Item;
  columnId: ColumnId;
  // 列の範囲に丸めた位置。
  index: number;
  // 移動先の両隣。before が直前、after が直後のカード。端では null。
  before: Item | null;
  after: Item | null;
};

export const columnItems = <Item, ColumnId extends string>(
  items: readonly Item[],
  columnId: ColumnId,
  { getColumnId, compareItems }: KanbanAccessors<Item, ColumnId>,
): Item[] => {
  const column = items.filter((item) => getColumnId(item) === columnId);
  return compareItems ? column.sort(compareItems) : column;
};

// 移動の指示から、移動先の両隣を求める。カードがなければ null。
export const resolveMove = <Item, ColumnId extends string>(
  items: readonly Item[],
  { itemId, columnId, index }: KanbanMove<ColumnId>,
  accessors: KanbanAccessors<Item, ColumnId>,
): KanbanDestination<Item, ColumnId> | null => {
  const item = items.find((candidate) => accessors.getItemId(candidate) === itemId);
  if (item === undefined) return null;
  const siblings = columnItems(items, columnId, accessors).filter(
    (candidate) => accessors.getItemId(candidate) !== itemId,
  );
  const at = Math.max(0, Math.min(index, siblings.length));
  return {
    item,
    columnId,
    index: at,
    before: siblings[at - 1] ?? null,
    after: siblings[at] ?? null,
  };
};
