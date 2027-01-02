import { describe, expect, test } from "vite-plus/test";
import { applyMove, moveOver } from "./columns";

const columns = [
  { id: "todo", items: ["a", "b", "c"] },
  { id: "done", items: ["d", "e"] },
  { id: "empty", items: [] as string[] },
];
const id = (item: string) => item;
const items = (view: typeof columns) => view.map((column) => column.items.join(""));

describe("columns", () => {
  test("移動先の位置は、動かすカードを除いて数える", () => {
    expect(items(applyMove(columns, { itemId: "a", columnId: "todo", index: 2 }, id))).toEqual([
      "bca",
      "de",
      "",
    ]);
    expect(items(applyMove(columns, { itemId: "b", columnId: "empty", index: 0 }, id))).toEqual([
      "ac",
      "de",
      "b",
    ]);
    expect(applyMove(columns, { itemId: "x", columnId: "done", index: 0 }, id)).toBe(columns);
  });

  test("重なった相手から移動先を求める", () => {
    // 同じ列では相手の位置へ。
    expect(moveOver(columns, "a", { itemId: "c", below: false }, id)).toMatchObject({ index: 2 });
    // 別の列では相手の前か後ろへ。
    expect(moveOver(columns, "a", { itemId: "d", below: false }, id)).toMatchObject({
      columnId: "done",
      index: 0,
    });
    expect(moveOver(columns, "a", { itemId: "d", below: true }, id)).toMatchObject({ index: 1 });
    // 列の余白は末尾。自分の列と自分自身の上では変えない。
    expect(moveOver(columns, "a", { columnId: "done" }, id)).toMatchObject({ index: 2 });
    expect(moveOver(columns, "a", { columnId: "todo" }, id)).toBeNull();
    expect(moveOver(columns, "a", { itemId: "a", below: true }, id)).toBeNull();
  });
});
