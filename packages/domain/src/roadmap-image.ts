import type { Label, Roadmap, Task } from "@roadmapper/api-contract/models";
import { isOverdue } from "./calendar-date";
import { roadmapPeriodLabel } from "./roadmap";
import { PRIORITY_LABEL, STATUS_LABEL, TASK_STATUSES } from "./task";
import { orderMapTasks } from "./task-map";

// ロードマップを1枚の画像にするときの配置。canvasやDOMには触れず、描く図形の一覧だけを返す。

// 色は src/styles/app.css のトークン名で指定し、実際の値は描画側が読む。
export type ImageColor =
  | "bg-app"
  | "surface"
  | "surface-subtle"
  | "border"
  | "border-strong"
  | "text-primary"
  | "text-secondary"
  | "text-tertiary"
  | "indigo"
  | "indigo-tint"
  | "teal"
  | "teal-tint"
  | "amber"
  | "amber-tint"
  | "danger"
  | "danger-tint";
export type ImageFont = { size: number; weight: 400 | 600 | 700 };
export type ImageShape =
  | {
      kind: "rect";
      x: number;
      y: number;
      width: number;
      height: number;
      radius: number;
      // ラベルの色だけは利用者が決めた #RRGGBB を使う。
      fill?: ImageColor | `#${string}`;
      stroke?: ImageColor;
    }
  // yは文字の上下中央。
  | { kind: "text"; x: number; y: number; text: string; font: ImageFont; color: ImageColor };
export type MeasureText = (text: string, font: ImageFont) => number;
export type RoadmapImageInput = {
  roadmap: Pick<Roadmap, "name" | "startDate" | "dueDate">;
  tasks: readonly Task[];
  labels: readonly Label[];
  today: string;
};
export type RoadmapImageLayout = {
  width: number;
  height: number;
  shapes: ImageShape[];
};

const segmenter = new Intl.Segmenter("ja");
const graphemes = (text: string) => Array.from(segmenter.segment(text), ({ segment }) => segment);

// 行頭に置かない約物と、行末に置かない開き括弧。
const NO_LINE_START =
  /^[、。，．・：；？！?!,.:;)\]}）］｝〕〉》」』】ーぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ々…]/u;
const NO_LINE_END = /[([{（［｛〔〈《「『【]$/u;
const LATIN = /^[\p{Script=Latin}\p{Nd}\p{M}'’_-]+$/u;

// 切り離さずに扱う単位（英単語、約物と隣の文字）にまとめる。
const wrapUnits = (text: string) => {
  const units: string[] = [];
  for (const char of graphemes(text)) {
    const last = units.at(-1);
    if (
      last !== undefined &&
      last !== " " &&
      char !== " " &&
      ((LATIN.test(last) && LATIN.test(char)) || NO_LINE_START.test(char) || NO_LINE_END.test(last))
    ) {
      units[units.length - 1] = last + char;
    } else units.push(char);
  }
  return units;
};

// 幅に収まるように折り返す。1語が幅を超えるときは、絵文字などの途中を避けて文字単位で切る。
export const wrapText = (
  text: string,
  maxWidth: number,
  font: ImageFont,
  measure: MeasureText,
): string[] => {
  const lines: string[] = [];
  let line = "";
  const push = (piece: string) => {
    if (measure((line + piece).trimEnd(), font) <= maxWidth) {
      line += piece;
      return true;
    }
    return false;
  };
  const breakLine = () => {
    if (line.trim()) lines.push(line.trim());
    line = "";
  };
  for (const unit of wrapUnits(text.replace(/\s+/gu, " ").trim())) {
    if (push(unit)) continue;
    breakLine();
    if (unit === " " || push(unit)) continue;
    for (const char of graphemes(unit)) {
      if (push(char)) continue;
      breakLine();
      line = char;
    }
  }
  breakLine();
  return lines;
};

const STATUS_COLORS = {
  todo: ["text-secondary", "surface-subtle", "text-tertiary"],
  in_progress: ["indigo", "indigo-tint", "indigo"],
  review: ["amber", "amber-tint", "amber"],
  done: ["teal", "teal-tint", "teal"],
} as const satisfies Record<Task["status"], readonly [ImageColor, ImageColor, ImageColor]>;

const PRIORITY_COLORS = {
  low: ["text-tertiary", "surface-subtle"],
  medium: ["text-secondary", "surface-subtle"],
  high: ["amber", "amber-tint"],
  urgent: ["danger", "danger-tint"],
} as const satisfies Record<Task["priority"], readonly [ImageColor, ImageColor]>;

const PADDING = 48;
const GAP = 16;
const CARD_WIDTH = 300;
const CARD_PADDING = 18;
const TITLE: ImageFont = { size: 15, weight: 600 };
const META: ImageFont = { size: 12, weight: 400 };
const BADGE: ImageFont = { size: 11, weight: 600 };
const LABEL: ImageFont = { size: 11, weight: 400 };
const TITLE_LINE = 23;
const LABEL_LINE = 16;

// 件数が増えても縦や横に伸びすぎないように列数を決める。画面の幅は使わない。
export const imageColumns = (count: number) =>
  count <= 1 ? 1 : count <= 4 ? 2 : Math.max(3, Math.ceil(Math.sqrt(count / 3)));

type Block = { height: number; shapes: ImageShape[] };

const moveShapes = (shapes: ImageShape[], dx: number, dy: number) =>
  shapes.map((shape) => ({ ...shape, x: shape.x + dx, y: shape.y + dy }));

const badge = (
  text: string,
  x: number,
  [color, fill]: readonly [ImageColor, ImageColor, ...ImageColor[]],
  measure: MeasureText,
) => {
  const width = Math.ceil(measure(text, BADGE)) + 14;
  const shapes: ImageShape[] = [
    { kind: "rect", x, y: 0, width, height: 22, radius: 6, fill },
    { kind: "text", x: x + 7, y: 11, text, font: BADGE, color },
  ];
  return { width, shapes };
};

// 長いラベルも省略せず、枠の中で折り返す。
const labelChips = (labels: readonly Label[], maxWidth: number, measure: MeasureText): Block => {
  const shapes: ImageShape[] = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const label of labels) {
    const lines = wrapText(label.name, maxWidth - 26, LABEL, measure);
    const width = Math.ceil(Math.max(...lines.map((line) => measure(line, LABEL)))) + 26;
    const height = lines.length * LABEL_LINE + 6;
    if (x > 0 && x + width > maxWidth) {
      x = 0;
      y += rowHeight + 6;
      rowHeight = 0;
    }
    shapes.push(
      { kind: "rect", x, y, width, height, radius: 6, fill: "surface", stroke: "border" },
      {
        kind: "rect",
        x: x + 8,
        y: y + 8,
        width: 6,
        height: 6,
        radius: 3,
        fill: label.color as `#${string}`,
      },
      ...lines.map((text, index): ImageShape => ({
        kind: "text",
        x: x + 19,
        y: y + 3 + LABEL_LINE * (index + 0.5),
        text,
        font: LABEL,
        color: "text-secondary",
      })),
    );
    x += width + 6;
    rowHeight = Math.max(rowHeight, height);
  }
  return { height: y + rowHeight, shapes };
};

const taskCard = (
  task: Task,
  number: string,
  labels: readonly Label[],
  today: string,
  width: number,
  measure: MeasureText,
) => {
  const inner = width - CARD_PADDING * 2;
  const shapes: ImageShape[] = [];
  const numberFont: ImageFont = { size: 14, weight: 700 };
  shapes.push({ kind: "text", x: 0, y: 11, text: number, font: numberFont, color: "indigo" });
  const priority = badge(
    `優先度 ${PRIORITY_LABEL[task.priority]}`,
    Math.ceil(measure(number, numberFont)) + 10,
    PRIORITY_COLORS[task.priority],
    measure,
  );
  const status = badge(STATUS_LABEL[task.status], 0, STATUS_COLORS[task.status], measure);
  shapes.push(...priority.shapes, ...moveShapes(status.shapes, inner - status.width, 0));

  let y = 34;
  const titleLines = wrapText(task.title, inner, TITLE, measure);
  titleLines.forEach((text, index) =>
    shapes.push({
      kind: "text",
      x: 0,
      y: y + TITLE_LINE * (index + 0.5),
      text,
      font: TITLE,
      color: "text-primary",
    }),
  );
  y += titleLines.length * TITLE_LINE;
  const chips = labelChips(
    labels.filter((label) => task.labelIds.includes(label.id)),
    inner,
    measure,
  );
  if (chips.shapes.length > 0) {
    shapes.push(...moveShapes(chips.shapes, 0, y + 10));
    y += 10 + chips.height;
  }
  const overdue = isOverdue(task.dueDate, task.status, today);
  const due: ImageShape = {
    kind: "text",
    x: 0,
    y: 0,
    text: `期限 ${task.dueDate ?? "未設定"}${overdue ? "（超過）" : ""}`,
    font: overdue ? { ...META, weight: 600 } : META,
    color: overdue ? "danger" : "text-tertiary",
  };
  // 期限は、同じ段のカードと高さをそろえたうえで下端に置く。
  return { contentHeight: y, shapes, due };
};

const header = (
  { roadmap, tasks }: RoadmapImageInput,
  width: number,
  large: boolean,
  measure: MeasureText,
): Block => {
  const padding = 32;
  const inner = width - padding * 2;
  const shapes: ImageShape[] = [];
  const text = (value: string, y: number, font: ImageFont, color: ImageColor, x = 0) =>
    shapes.push({ kind: "text", x: padding + x, y, text: value, font, color });

  const name: ImageFont = { size: large ? 44 : 30, weight: 700 };
  const lineHeight = name.size * 1.4;
  const lines = wrapText(roadmap.name, inner, name, measure);
  lines.forEach((line, index) =>
    text(line, padding + lineHeight * (index + 0.5), name, "text-primary"),
  );
  let y = padding + lines.length * lineHeight;
  if (roadmap.startDate || roadmap.dueDate) {
    text(roadmapPeriodLabel(roadmap), y + 18, { size: 14, weight: 400 }, "text-secondary");
    y += 28;
  }

  const completed = tasks.filter((task) => task.status === "done").length;
  const percent = tasks.length ? Math.round((completed / tasks.length) * 100) : 0;
  y += 32;
  const percentText = `${percent}%`;
  const percentFont: ImageFont = { size: 22, weight: 700 };
  text(percentText, y, percentFont, "indigo");
  text(
    `${completed} / ${tasks.length} ステップ達成`,
    y + 2,
    { size: 14, weight: 400 },
    "text-secondary",
    Math.ceil(measure(percentText, percentFont)) + 12,
  );
  y += 22;
  shapes.push({
    kind: "rect",
    x: padding,
    y,
    width: inner,
    height: 8,
    radius: 4,
    fill: "surface",
  });
  if (completed > 0) {
    shapes.push({
      kind: "rect",
      x: padding,
      y,
      width: Math.max(8, (inner * completed) / tasks.length),
      height: 8,
      radius: 4,
      fill: "indigo",
    });
  }
  y += 30;
  let x = 0;
  for (const status of TASK_STATUSES) {
    const count = tasks.filter((task) => task.status === status).length;
    const legend = `${STATUS_LABEL[status]} ${count}`;
    shapes.push({
      kind: "rect",
      x: padding + x,
      y: y - 4,
      width: 8,
      height: 8,
      radius: 4,
      fill: STATUS_COLORS[status][2],
    });
    text(legend, y, META, "text-secondary", x + 14);
    x += 14 + Math.ceil(measure(legend, META)) + 22;
  }
  const height = y + padding - 8;
  return {
    height,
    shapes: [
      {
        kind: "rect",
        x: 0,
        y: 0,
        width,
        height,
        radius: 18,
        fill: "indigo-tint",
        stroke: "border-strong",
      },
      ...shapes,
    ],
  };
};

export const layoutRoadmapImage = (
  input: RoadmapImageInput,
  measure: MeasureText,
): RoadmapImageLayout => {
  const tasks = orderMapTasks(input.tasks);
  const columns = imageColumns(tasks.length);
  // 0件・1件でも見出しが窮屈にならないように、2列分の幅は確保する。
  const contentWidth = Math.max(2, columns) * (CARD_WIDTH + GAP) - GAP;
  const cardWidth = columns === 1 ? contentWidth : CARD_WIDTH;
  const width = contentWidth + PADDING * 2;
  const head = header(input, contentWidth, columns > 4, measure);
  const shapes = moveShapes(head.shapes, PADDING, PADDING);
  let y = PADDING + head.height + 24;

  if (tasks.length === 0) {
    const message = "まだステップがありません";
    shapes.push(
      {
        kind: "rect",
        x: PADDING,
        y,
        width: contentWidth,
        height: 120,
        radius: 18,
        fill: "surface",
        stroke: "border-strong",
      },
      {
        kind: "text",
        x: PADDING + (contentWidth - measure(message, TITLE)) / 2,
        y: y + 60,
        text: message,
        font: TITLE,
        color: "text-secondary",
      },
    );
    y += 120 + GAP;
  }

  const digits = Math.max(2, String(tasks.length).length);
  for (let start = 0; start < tasks.length; start += columns) {
    const row = tasks
      .slice(start, start + columns)
      .map((task, index) =>
        taskCard(
          task,
          String(start + index + 1).padStart(digits, "0"),
          input.labels,
          input.today,
          cardWidth,
          measure,
        ),
      );
    const contentHeight = Math.max(...row.map((card) => card.contentHeight));
    const height = CARD_PADDING + contentHeight + 48;
    row.forEach((card, index) => {
      const x = PADDING + index * (cardWidth + GAP);
      const innerX = x + CARD_PADDING;
      shapes.push(
        {
          kind: "rect",
          x,
          y,
          width: cardWidth,
          height,
          radius: 18,
          fill: "surface",
          stroke: "border-strong",
        },
        ...moveShapes(card.shapes, innerX, y + CARD_PADDING),
        {
          kind: "rect",
          x: innerX,
          y: y + height - 36,
          width: cardWidth - CARD_PADDING * 2,
          height: 1,
          radius: 0,
          fill: "border",
        },
        ...moveShapes([card.due], innerX, y + height - 18),
      );
    });
    y += height + GAP;
  }

  shapes.push({
    kind: "text",
    x: PADDING,
    y: y + 10,
    text: `${input.today} 時点`,
    font: META,
    color: "text-tertiary",
  });
  return { width, height: Math.ceil(y + 10 + 32), shapes };
};

// iOS Safariのcanvasは面積が16,777,216pxを超えると何も描かれない。端末によらず同じ画像にするため、常にこの範囲に収める。
export const MAX_IMAGE_AREA = 16_777_216;
export const MAX_IMAGE_SIDE = 16_384;

export const imageScale = (width: number, height: number) =>
  Math.min(
    2,
    Math.sqrt(MAX_IMAGE_AREA / (width * height)),
    MAX_IMAGE_SIDE / Math.max(width, height),
  );

// これより小さいと等倍で見ても文字が読みづらいため、利用者に知らせる。
export const isSmallScale = (scale: number) => scale < 0.8;

const MAX_FILE_NAME_BYTES = 200;

// WindowsとmacOSで使えない文字、見えない制御文字、予約名を避ける。絵文字の結合に使うU+200Dは残す。
export const roadmapImageFileName = (name: string) => {
  const cleaned = name
    .normalize("NFC")
    .replace(/[\\/:*?"<>|]/gu, " ")
    .replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[\s.]+/u, "");
  const encoder = new TextEncoder();
  let bytes = 0;
  let base = "";
  for (const char of graphemes(cleaned)) {
    bytes += encoder.encode(char).length;
    if (bytes > MAX_FILE_NAME_BYTES) break;
    base += char;
  }
  base = base.replace(/[\s.]+$/u, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu.test(base)) base = `_${base}`;
  return `${base || "ロードマップ"}.png`;
};
