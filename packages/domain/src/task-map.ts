import type { Edge, Node } from "@xyflow/react";
import type { Task } from "@roadmapper/api-contract/models";

export type MapSide = "top" | "right" | "bottom" | "left";
export type MapNodeData =
  | { kind: "summary"; title: string; total: number; completed: number }
  | { kind: "task"; task: Task; side: MapSide };
export type RoadmapNode = Node<MapNodeData, "roadmap">;

// マップで上から時計回りに並べる順序。画像の番号にも同じ順序を使う。
export const orderMapTasks = (tasks: readonly Task[]) =>
  [...tasks].sort((a, b) =>
    a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : a.id.localeCompare(b.id),
  );

// カードの中心どうしの間隔。カードの大きさ（横252・狭い画面では200、縦は最大で約180）に余白を足したもの。
const PITCH_X = 276;
const PITCH_X_COMPACT = 224;
const PITCH_Y = 208;
export const MAP_CARD_WIDTH = 252;
export const MAP_CARD_WIDTH_COMPACT = 200;
const SIDE_X = 316;

// 上下の段に並べる列数。横長の画面に全体を収めたときに、カードがなるべく大きく見える数を選ぶ。
const landscapeColumns = (count: number) => {
  let best = { columns: 1, scale: 0 };
  for (let columns = 1; columns <= Math.max(1, count); columns++) {
    const rings = Math.max(1, Math.ceil((count - 2) / (columns * 2)));
    const width = Math.max(columns * PITCH_X, SIDE_X * 2 + PITCH_X);
    const scale = Math.min(1300 / width, 560 / ((rings * 2 + 1) * PITCH_Y), 1);
    if (scale > best.scale) best = { columns, scale };
  }
  return best.columns;
};

// ステータスで列を作らず、中央のロードマップを囲むように、上の段・右・下の段・左の順で時計回りに置く。
// compactは縦長の画面用で、左右には置かず2列にする。
// 線は所属を表し、APIにないタスク間の依存関係は推測しない。
export function buildTaskMap(tasks: Task[], name: string, compact = false) {
  const nodes: RoadmapNode[] = [
    {
      id: "summary",
      type: "roadmap",
      position: { x: -140, y: -60 },
      draggable: false,
      data: {
        kind: "summary",
        title: name,
        total: tasks.length,
        completed: tasks.filter((task) => task.status === "done").length,
      },
    },
  ];
  const edges: Edge[] = [];
  const ordered = orderMapTasks(tasks);
  const columns = compact ? 2 : landscapeColumns(ordered.length);
  const pitchX = compact ? PITCH_X_COMPACT : PITCH_X;
  const cardWidth = compact ? MAP_CARD_WIDTH_COMPACT : MAP_CARD_WIDTH;
  const place = (task: Task, x: number, y: number, sourceSide: MapSide, side: MapSide) => {
    const id = `task:${task.id}`;
    nodes.push({
      id,
      type: "roadmap",
      position: { x: Math.round(x - cardWidth / 2), y: Math.round(y - 84) },
      data: { kind: "task", task, side },
    });
    edges.push({
      id: `summary-${id}`,
      source: "summary",
      sourceHandle: sourceSide,
      target: id,
      type: "default",
    });
  };

  let offset = 0;
  for (let ring = 1; offset < ordered.length; ring++) {
    const rest = ordered.length - offset;
    const sides = ring > 1 || compact || rest === 1 ? 0 : 2;
    const count = Math.min(columns * 2 + sides, rest);
    const above = Math.ceil((count - sides) / 2);
    const below = count - sides - above;
    const next = () => ordered[offset++];
    const row = (length: number, vertical: "top" | "bottom") => {
      for (let index = 0; index < length; index++) {
        // 時計回りにするため、下の段は右から左へ並べる。
        const column = vertical === "top" ? index : length - 1 - index;
        const x = (column - (length - 1) / 2) * pitchX;
        // 縦長では中央のまわりを詰めて、最初の画面に入るカードを増やす。
        const distance = ring * PITCH_Y - (compact ? 24 : 0);
        const y = vertical === "top" ? -distance : distance;
        // 縦長の配置では、線を2列の間に通して内側から入れ、手前のカードに隠れないようにする。
        const side: MapSide =
          compact && x !== 0 ? (x < 0 ? "right" : "left") : vertical === "top" ? "bottom" : "top";
        place(next(), x, y, vertical, side);
      }
    };
    row(above, "top");
    if (sides) place(next(), SIDE_X, 0, "right", "left");
    row(below, "bottom");
    if (sides) place(next(), -SIDE_X, 0, "left", "right");
  }
  return { nodes, edges };
}
