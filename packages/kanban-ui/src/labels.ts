// 画面と読み上げの文言。すべて文字列で、{item} などは表示するときに置き換える。
export type KanbanLabels = {
  handle: string;
  moveUp: string;
  moveDown: string;
  count: string;
  emptyColumn: string;
  instructions: string;
  pickedUp: string;
  movedTo: string;
  dropped: string;
  cancelled: string;
  saving: string;
  saved: string;
  failed: string;
  retry: string;
};

export const kanbanLabels: KanbanLabels = {
  handle: "Drag {item}",
  moveUp: "Move {item} up",
  moveDown: "Move {item} down",
  count: "{count} cards",
  emptyColumn: "No cards",
  instructions:
    "Press space or enter to pick up a card. Use the arrow keys to move it, space or enter to drop it, and escape to cancel.",
  pickedUp: "Picked up {item}. {column}, position {position} of {total}.",
  movedTo: "{item}: {column}, position {position} of {total}.",
  dropped: "Dropped {item}.",
  cancelled: "Cancelled. {item} was not moved.",
  saving: "Saving the move of {item}…",
  saved: "Moved {item} to {column}, position {position} of {total}.",
  failed: "Couldn't save the move of {item}.",
  retry: "Retry",
};

export const kanbanLabelsJa: KanbanLabels = {
  handle: "「{item}」をドラッグ",
  moveUp: "「{item}」を上へ",
  moveDown: "「{item}」を下へ",
  count: "{count}件",
  emptyColumn: "カードはありません",
  instructions:
    "スペースかEnterでカードを掴みます。矢印キーで動かし、スペースかEnterで置きます。Escapeで取り消します。",
  pickedUp: "「{item}」を掴みました。{column}の{total}件中{position}番目です。",
  movedTo: "「{item}」は{column}の{total}件中{position}番目です。",
  dropped: "「{item}」を置きました。",
  cancelled: "取り消しました。「{item}」は動かしていません。",
  saving: "「{item}」の移動を保存中…",
  saved: "「{item}」を{column}の{total}件中{position}番目へ移動しました。",
  failed: "「{item}」の移動を保存できませんでした。",
  retry: "再試行",
};

export const format = (template: string, values: Record<string, string | number>): string =>
  template.replaceAll(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(values, key) ? String(values[key]) : match,
  );
