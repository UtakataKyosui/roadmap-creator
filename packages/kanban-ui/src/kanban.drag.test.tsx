// @vitest-environment jsdom
// dnd-kit の出来事を直接呼び、jsdom では起こせないドラッグ中の順序を確かめる。
import { Accessibility } from "@dnd-kit/dom";
import { useKanban, type Kanban as Board } from "@roadmapper/kanban";
import { act, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { KanbanCard, KanbanMoveButtons } from "./card";
import { KanbanCards, KanbanColumn } from "./column";
import { Kanban } from "./kanban";
import { kanbanLabelsJa } from "./labels";
import { KanbanStatus } from "./status";

type Provider = ComponentProps<typeof import("@dnd-kit/react").DragDropProvider>;
const dnd = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("@dnd-kit/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/react")>();
  return {
    ...actual,
    DragDropProvider: (props: Provider) => {
      dnd.current = props;
      return <actual.DragDropProvider {...props} />;
    },
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => {
  Object.assign(globalThis, {
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
});

type Card = { id: string; column: "todo" | "done"; version?: number };

const unmounts: (() => void)[] = [];
afterEach(() => {
  unmounts.splice(0).forEach((unmount) => act(unmount));
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const render = (
  onMove: () => Promise<void> = () => new Promise<void>(() => {}),
  onSettled?: () => Promise<void>,
) => {
  const configure = vi.spyOn(Accessibility, "configure");
  const moves: unknown[] = [];
  let board!: Board<Card, Card["column"]>;
  let setCards!: (cards: Card[]) => void;
  let setDisabled!: (disabled: boolean) => void;
  function App() {
    const [cards, set] = useState<Card[]>([
      { id: "x", column: "todo" },
      { id: "y", column: "todo" },
      { id: "z", column: "todo" },
    ]);
    const [disabled, disable] = useState(false);
    setCards = set;
    setDisabled = disable;
    board = useKanban({
      columns: ["todo", "done"] as const,
      items: cards,
      getItemId: (card) => card.id,
      getColumnId: (card) => card.column,
      disabled,
      onMove: (move) => {
        moves.push(move);
        return onMove();
      },
      onSettled,
    });
    return (
      <Kanban
        board={board}
        columnTitles={{ todo: "未着手", done: "完了" }}
        labels={kanbanLabelsJa}
        getItemId={(card) => card.id}
        getItemLabel={(card) => `カード${card.id}`}
        getItemVersion={(card) => card.version}
      >
        {(columns) => [
          <KanbanStatus key="status" />,
          ...columns.map((column) => (
            <KanbanColumn key={column.id} columnId={column.id}>
              <KanbanCards>
                {column.items.map((card) => (
                  <KanbanCard key={card.id} itemId={card.id}>
                    <KanbanMoveButtons />
                  </KanbanCard>
                ))}
              </KanbanCards>
            </KanbanColumn>
          )),
        ]}
      </Kanban>
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<App />));
  unmounts.push(() => root.unmount());

  const provider = () => dnd.current as Record<string, (event: unknown) => void>;
  const column = (id: string) => ({
    id: `kanban-column:${id}`,
    type: "column",
    data: { columnId: id },
  });
  const card = (id: string) => ({ id, type: "card", data: {} });
  const operation = (id: string, target: unknown) => ({
    source: { id },
    target,
    activatorEvent: null,
    position: { current: { x: 0, y: 0 } },
  });
  const order = () =>
    ["todo", "done"]
      .map((id) =>
        [...container.querySelectorAll(`[data-column="${id}"] [data-card]`)]
          .map((element) => element.getAttribute("data-card"))
          .join(""),
      )
      .join("|");
  // dnd-kit の読み上げは、onDragEnd より先に呼ばれる。
  const drop = (id: string, target: unknown) => {
    const event = { operation: operation(id, target), canceled: false };
    const announcements = configure.mock.calls[0][0].announcements!;
    const spoken = (announcements.dragend as (event: unknown) => string)(event);
    act(() => provider().onDragEnd(event));
    return spoken;
  };
  const retry = () => container.querySelector('[role="alert"] button')!;
  const alert = () => container.querySelector('[role="alert"]')?.textContent;
  const press = (name: string) =>
    act(() => container.querySelector<HTMLElement>(`[aria-label="${name}"]`)!.click());
  return {
    retry,
    alert,
    press,
    // 利用側が useKanban の move を直接呼ぶ。
    move: (command: Parameters<typeof board.move>[0]) => act(() => void board.move(command)),
    get board() {
      return board;
    },
    moves,
    order,
    drop,
    start: (id: string) => act(() => provider().onDragStart({ operation: operation(id, null) })),
    over: (id: string, target: unknown) =>
      act(() => provider().onDragOver({ operation: operation(id, target) })),
    column,
    card,
    setCards: (cards: Card[]) => act(() => setCards(cards)),
    setDisabled: (value: boolean) => act(() => setDisabled(value)),
  };
};

describe("Kanban の失敗の後", () => {
  test("onSettled が終わる前でも元の並びを出し、再試行はまだ受け付けない", async () => {
    const view = render(
      () => Promise.reject(new Error("失敗")),
      () => new Promise<void>(() => {}),
    );
    view.press("「カードz」を上へ");
    await act(async () => {});
    expect(view.board.moving).toBe(true);
    expect(view.order()).toBe("xyz|");
    expect(view.retry().getAttribute("aria-disabled")).toBe("true");
  });

  test("カードが消えても、失敗の表示は題名を使う", async () => {
    const view = render(() => Promise.reject(new Error("失敗")));
    view.press("「カードz」を上へ");
    await act(async () => {});
    view.setCards([{ id: "x", column: "todo" }]);
    expect(view.alert()).toContain("「カードz」の移動を保存できませんでした。");
  });
});

describe("Kanban の保存中", () => {
  test("動かしたカードの新しい版が届いたら、指示した位置より優先する", () => {
    const view = render();
    view.press("「カードz」を上へ");
    expect(view.order()).toBe("xzy|");
    // ほかのカードだけが変わっても、移動後の並びを出し続ける。
    view.setCards([
      { id: "x", column: "done", version: 2 },
      { id: "y", column: "todo" },
      { id: "z", column: "todo" },
    ]);
    expect(view.order()).toBe("yz|x");
    view.setCards([
      { id: "x", column: "todo", version: 3 },
      { id: "y", column: "todo" },
      { id: "z", column: "todo", version: 2 },
    ]);
    expect(view.order()).toBe("xyz|");
    expect(view.board.moving).toBe(true);
  });
});

describe("Kanban のドラッグ中の順序", () => {
  test("放した後に届いた dragover では、並びを変えない", () => {
    const view = render();
    view.start("x");
    view.drop("x", null);
    view.over("x", view.column("done"));
    expect(view.order()).toBe("xyz|");
    // 次のドラッグへ持ち越さず、重ねずに放しても送らない。
    view.start("x");
    view.drop("x", view.column("done"));
    expect(view.moves).toEqual([]);
  });

  test("ドラッグ中は上下のボタンを受け付けない（仮の並びから位置を数えない）", () => {
    const view = render();
    view.start("x");
    view.over("x", view.column("done"));
    view.press("「カードz」を上へ");
    expect(view.moves).toEqual([]);
  });

  test("ドラッグ中に別の移動の保存が始まったら、その移動を表示し、落としても送らず取り消しと伝える", () => {
    const view = render();
    view.start("x");
    view.move({ itemId: "z", columnId: "todo", index: 1 });
    view.over("x", view.column("done"));
    // 利用側が直接呼んだ移動は state の並びのままで、ドラッグの仮の位置は出ない。
    expect(view.order()).toBe("xyz|");
    const spoken = view.drop("x", view.column("done"));
    expect(spoken).toBe("取り消しました。「カードx」は動かしていません。");
    expect(view.moves).toHaveLength(1);
  });

  test("掴んで別の列へ重ねた後に保存が始まったら、仮の位置を消し、終わったら戻して、どちらも読み上げる", async () => {
    let finish!: () => void;
    const view = render(() => new Promise<void>((resolve) => (finish = resolve)));
    const spoken = () => document.querySelector("[data-slot=kanban-announcement]")?.textContent;
    view.start("x");
    view.over("x", view.column("done"));
    expect(view.order()).toBe("yz|x");
    expect(spoken()).toBe("「カードx」は完了の1件中1番目です。");
    view.move({ itemId: "z", columnId: "todo", index: 1 });
    expect(view.order()).toBe("xyz|");
    expect(spoken()).toBe("「カードx」は未着手の3件中1番目です。");
    await act(async () => finish());
    expect(view.order()).toBe("yz|x");
    expect(spoken()).toBe("「カードx」は完了の1件中1番目です。");
  });

  test("useKanban の disabled で無視される移動を、後から表示しない", () => {
    const view = render();
    view.setDisabled(true);
    view.start("y");
    view.over("y", view.column("done"));
    expect(view.drop("y", view.column("done"))).toContain("取り消しました");
    view.setDisabled(false);
    act(() => void view.board.move({ itemId: "z", columnId: "todo", index: 0 }));
    // 保存していない y の移動は、出ない。
    expect(view.order()).toBe("xyz|");
  });

  test("掴んでいる間にカードが減り、同じ位置になったドロップは送らない", () => {
    const view = render();
    view.start("y");
    view.over("y", view.card("z"));
    view.setCards([
      { id: "x", column: "todo" },
      { id: "y", column: "todo" },
    ]);
    view.drop("y", view.card("z"));
    expect(view.moves).toEqual([]);
  });

  test("掴んでいる間に消えたカードは、置いたと伝えない", () => {
    const view = render();
    view.start("y");
    view.over("y", view.column("done"));
    view.setCards([{ id: "x", column: "todo" }]);
    expect(view.drop("y", view.column("done"))).toBe(
      "取り消しました。「カードy」は動かしていません。",
    );
    expect(view.moves).toEqual([]);
  });
});
