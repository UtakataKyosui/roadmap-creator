import { describe, expect, test } from "vite-plus/test";
import { columnItems, resolveMove } from "./items";

type Card = { id: string; column: "a" | "b"; order: number };

const accessors = {
  getItemId: (card: Card) => card.id,
  getColumnId: (card: Card) => card.column,
};
const ordered = { ...accessors, compareItems: (x: Card, y: Card) => x.order - y.order };
const cards: Card[] = [
  { id: "3", column: "a", order: 3 },
  { id: "1", column: "a", order: 1 },
  { id: "9", column: "b", order: 1 },
  { id: "2", column: "a", order: 2 },
];
const ids = (items: Card[]) => items.map((card) => card.id);

describe("columnItems", () => {
  test("列のカードを、指定した順か元の順で返し、items は並べ替えない", () => {
    expect(ids(columnItems(cards, "a", ordered))).toEqual(["1", "2", "3"]);
    expect(ids(columnItems(cards, "a", accessors))).toEqual(["3", "1", "2"]);
    expect(ids(cards)).toEqual(["3", "1", "9", "2"]);
  });
});

describe("resolveMove", () => {
  const resolve = (itemId: string, columnId: "a" | "b", index: number) => {
    const found = resolveMove(cards, { itemId, columnId, index }, ordered);
    return found && [found.index, found.before?.id ?? null, found.after?.id ?? null];
  };

  test("動かすカードを除いて両隣を求め、位置を範囲に丸める", () => {
    expect(resolve("3", "a", 1)).toEqual([1, "1", "2"]);
    expect(resolve("1", "a", 1)).toEqual([1, "2", "3"]);
    expect(resolve("1", "b", 99)).toEqual([1, "9", null]);
    expect(resolve("1", "b", -1)).toEqual([0, null, "9"]);
  });

  test("存在しないカードは null", () => {
    expect(resolve("x", "a", 0)).toBeNull();
  });
});
