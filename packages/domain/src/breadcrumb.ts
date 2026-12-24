export type View = "map" | "board" | "timeline";

// タブと同じ呼び方にする。
export const VIEW_LABEL: Record<View, string> = {
  map: "学びのマップ",
  board: "ステップ一覧",
  timeline: "学習スケジュール",
};

// Workspace > Project > Roadmap > 画面 の順。名前が取得できないときはIDの代わりに「…」を出す。
export const buildBreadcrumb = (names: {
  workspace?: string;
  project?: string;
  roadmap?: string;
  view?: View;
}) => {
  const items: string[] = [names.workspace ?? "…", names.project ?? "…"];
  if (names.roadmap !== undefined || names.view !== undefined) items.push(names.roadmap ?? "…");
  if (names.view !== undefined) items.push(VIEW_LABEL[names.view]);
  return items;
};
