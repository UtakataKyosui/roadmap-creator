import { describe, expect, test } from "vite-plus/test";
import type { Label, Task } from "@roadmapper/api-contract/models";
import {
  imageScale,
  isSmallScale,
  layoutRoadmapImage,
  MAX_IMAGE_AREA,
  MAX_IMAGE_SIDE,
  roadmapImageFileName,
  wrapText,
  type MeasureText,
} from "./roadmap-image";

// 全角を1em、半角を0.5emとみなす。絵文字は結合していても1文字の幅。
const measure: MeasureText = (text, { size }) =>
  Array.from(new Intl.Segmenter("ja").segment(text)).reduce(
    (sum, { segment }) => sum + (/^[ -~]$/.test(segment) ? 0.5 : 1) * size,
    0,
  );
const font = { size: 10, weight: 400 } as const;

const task = (index: number, over: Partial<Task> = {}): Task => ({
  id: `t${String(index).padStart(5, "0")}`,
  status: "todo",
  sortOrder: "a0",
  title: `ステップ${index}`,
  description: "説明の本文",
  priority: "medium",
  assigneeId: "担当者",
  startDate: null,
  dueDate: null,
  labelIds: [],
  commentCount: 987,
  version: 1,
  roadmapId: "r",
  workspaceId: "w",
  createdBy: "u",
  createdAt: "2026-10-21T00:00:00Z",
  updatedAt: "2026-10-21T00:00:00Z",
  ...over,
});
const label = (id: string, name: string): Label => ({
  id,
  name,
  color: "#123456",
  workspaceId: "w",
  createdAt: "2026-10-21T00:00:00Z",
  updatedAt: "2026-10-21T00:00:00Z",
});
const layout = (tasks: Task[], name = "学習計画", labels: Label[] = []) =>
  layoutRoadmapImage(
    {
      roadmap: { name, startDate: null, dueDate: null },
      tasks,
      labels,
      today: "2026-12-23",
    },
    measure,
  );
const texts = (result: ReturnType<typeof layout>) =>
  result.shapes.flatMap((shape) => (shape.kind === "text" ? [shape.text] : []));

// カードは幅が等しい白い矩形。中の文字がはみ出さず、カードどうしも重ならないことを確かめる。
const expectNoOverflow = (result: ReturnType<typeof layout>) => {
  const boxes = result.shapes.flatMap((shape) =>
    shape.kind === "rect" && shape.radius === 18 ? [shape] : [],
  );
  for (const [index, a] of boxes.entries()) {
    expect(a.x + a.width).toBeLessThanOrEqual(result.width);
    expect(a.y + a.height).toBeLessThanOrEqual(result.height);
    for (const b of boxes.slice(index + 1)) {
      expect(
        a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y,
      ).toBe(true);
    }
  }
  for (const shape of result.shapes) {
    if (shape.kind !== "text" || shape.text.endsWith("時点")) continue;
    const box = boxes.find(
      (item) =>
        shape.x >= item.x &&
        shape.x < item.x + item.width &&
        shape.y >= item.y &&
        shape.y < item.y + item.height,
    );
    expect(box, shape.text).toBeDefined();
    if (!box) continue;
    expect(shape.x + measure(shape.text, shape.font), shape.text).toBeLessThanOrEqual(
      box.x + box.width,
    );
    expect(shape.y + shape.font.size / 2).toBeLessThanOrEqual(box.y + box.height);
  }
};

describe("折り返し", () => {
  test("幅を超えず、文字を失わない", () => {
    const text = "参考書の第1章を読んで、大事な言葉を単語カードにまとめる";
    const lines = wrapText(text, 80, font, measure);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((line) => measure(line, font) <= 80)).toBe(true);
    expect(lines.join("")).toBe(text);
  });

  test("句読点を行頭に、開き括弧を行末に置かない", () => {
    expect(wrapText("あいうえ、お", 40, font, measure)).toEqual(["あいう", "え、お"]);
    expect(wrapText("あいう「え」", 40, font, measure)).toEqual(["あいう", "「え」"]);
  });

  test("英単語は途中で切らず、幅を超える語だけ文字単位で切る", () => {
    expect(wrapText("learn React hooks", 60, font, measure)).toEqual(["learn React", "hooks"]);
    const url = "a".repeat(30);
    const lines = wrapText(url, 50, font, measure);
    expect(lines).toEqual(["a".repeat(10), "a".repeat(10), "a".repeat(10)]);
  });

  test("結合した絵文字を途中で切らない", () => {
    const family = "👨‍👩‍👧‍👦";
    expect(wrapText(family.repeat(3), 20, font, measure)).toEqual([family.repeat(2), family]);
  });

  test("改行や連続した空白は1つの空白にする", () => {
    expect(wrapText(" あ\n\t い ", 100, font, measure)).toEqual(["あ い"]);
  });
});

describe("画像の配置", () => {
  test.each([0, 1, 2, 5, 150])("%i件の全ステップを、はみ出さずに1回ずつ入れる", (count) => {
    const result = layout(Array.from({ length: count }, (_, index) => task(index)));
    const all = texts(result);
    for (let index = 0; index < count; index++) {
      expect(all.filter((text) => text === `ステップ${index}`)).toHaveLength(1);
    }
    expect(all.includes("まだステップがありません")).toBe(count === 0);
    expectNoOverflow(result);
  });

  test("上限の長さの名称・タイトル・ラベルも省略しない", () => {
    const title = "長".repeat(200);
    const name = "👨‍👩‍👧‍👦計画".repeat(8);
    const labels = [label("a", "札".repeat(50)), label("b", "短い"), label("c", "Z".repeat(50))];
    const result = layout(
      [task(0, { title, labelIds: ["a", "b", "c"], status: "in_progress" }), task(1), task(2)],
      name,
      labels,
    );
    const all = texts(result).join("");
    expect(all.split("長").length - 1).toBe(200);
    expect(all.split("札").length - 1).toBe(50);
    expect(all.split("Z").length - 1).toBe(50);
    expect(all).toContain("短い");
    expect(all.split("👨‍👩‍👧‍👦").length - 1).toBe(8);
    expectNoOverflow(result);
  });

  test("マップと同じ順序で番号を付ける", () => {
    const all = texts(
      layout([task(1, { sortOrder: "a2" }), task(2, { sortOrder: "a1" }), task(3)]),
    ).filter((text) => /^(\d\d|ステップ\d)$/.test(text));
    expect(all).toEqual(["01", "ステップ3", "02", "ステップ2", "03", "ステップ1"]);
  });

  test("期間は設定時だけ入れ、進み具合と期限の超過を示す", () => {
    const tasks = [
      task(0, { status: "done", dueDate: "2026-12-01" }),
      task(1, { dueDate: "2026-12-01" }),
      task(2, { dueDate: "2026-12-23" }),
    ];
    const all = texts(layout(tasks));
    expect(all.some((text) => text.includes("期間"))).toBe(false);
    expect(all).toEqual(
      expect.arrayContaining([
        "33%",
        "1 / 3 ステップ達成",
        "期限 2026-12-01",
        "期限 2026-12-01（超過）",
        "期限 2026-12-23",
        "2026-12-23 時点",
      ]),
    );
    const withPeriod = layoutRoadmapImage(
      {
        roadmap: { name: "計画", startDate: "2026-12-01", dueDate: "2026-12-31" },
        tasks,
        labels: [],
        today: "2026-12-23",
      },
      measure,
    );
    expect(texts(withPeriod)).toContain("2026-12-01 〜 2026-12-31（31日間）");
  });

  test("説明、担当者、学習メモの件数は入れない", () => {
    const all = texts(layout([task(0)])).join("\n");
    expect(all).not.toMatch(/説明の本文|担当者|987/);
  });
});

describe("倍率", () => {
  test.each([1, 150, 1000, 5000])("%i件でもcanvasの上限を超えない", (count) => {
    const { width, height } = layout(Array.from({ length: count }, (_, index) => task(index)));
    const scale = imageScale(width, height);
    expect(scale).toBeGreaterThan(0);
    expect(width * scale * height * scale).toBeLessThanOrEqual(MAX_IMAGE_AREA * 1.000001);
    expect(Math.max(width, height) * scale).toBeLessThanOrEqual(MAX_IMAGE_SIDE);
    if (count === 1) expect(scale).toBe(2);
    if (count === 150) expect(scale).toBeGreaterThan(1.4);
    expect(isSmallScale(scale)).toBe(count >= 1000);
  });
});

describe("ファイル名", () => {
  test.each([
    ["英語の学習", "英語の学習.png"],
    ['a/b\\c:d*e?f"g<h>i|j', "a b c d e f g h i j.png"],
    ["..計画. ", "計画.png"],
    ["???", "ロードマップ.png"],
    ["計画\u202Egnp\n2", "計画 gnp 2.png"],
    ["CON", "_CON.png"],
    ["👨‍👩‍👧‍👦の計画", "👨‍👩‍👧‍👦の計画.png"],
  ])("%s → %s", (name, expected) => {
    expect(roadmapImageFileName(name)).toBe(expected);
  });

  test("長い名前は、ファイル名の上限（255バイト）に収まるように文字の途中を避けて短くする", () => {
    const fileName = roadmapImageFileName("👨‍👩‍👧‍👦".repeat(12));
    expect(new TextEncoder().encode(fileName).length).toBeLessThanOrEqual(255);
    expect(fileName).toBe(`${"👨‍👩‍👧‍👦".repeat(8)}.png`);
  });
});
