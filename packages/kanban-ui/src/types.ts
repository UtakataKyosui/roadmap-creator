// kanban-ui が使う分だけの型。@roadmapper/kanban の useKanban の戻り値が、そのまま当てはまる。

export type KanbanMoveCommand<ColumnId extends string = string> = {
  itemId: string;
  columnId: ColumnId;
  // 動かすカードを除いて数えた移動先の位置。
  index: number;
  // 移動を指示した部品の名前。
  control?: string;
};

export type KanbanColumnState<Item, ColumnId extends string = string> = {
  id: ColumnId;
  items: Item[];
};

export type KanbanBoardState<Item, ColumnId extends string = string> = {
  columns: KanbanColumnState<Item, ColumnId>[];
  moving: boolean;
  // true の間は move を受け付けない（useKanban の disabled）。
  disabled?: boolean;
  failure: { move: KanbanMoveCommand<ColumnId>; error: unknown; defect?: boolean } | null;
  move: (move: KanbanMoveCommand<ColumnId>) => Promise<void>;
  retry: () => Promise<void>;
};
