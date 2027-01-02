// @vitest-environment jsdom
// 固定した種の乱数で、ドラッグ、ボタン、再試行、応答、別の人の変更を任意の順に与え、
// 画面の並びと送る内容を確かめる。dnd-kit の出来事は直接呼ぶ。実際のドラッグはブラウザーで確かめる。
import { useKanban, type Kanban as Board, type KanbanMove } from "@roadmapper/kanban";
import { act, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { KanbanCard, KanbanMoveButtons } from "./card";
import { applyMove } from "./columns";
import { KanbanCards, KanbanColumn } from "./column";
import { Kanban } from "./kanban";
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

const COLUMNS = ["a", "b"] as const;
type Column = (typeof COLUMNS)[number];
type Card = { id: string; column: Column };
const IDS = ["x", "y", "z"];
const SEEDS = 150;
const STEPS = 60;
// operations の中の位置。
const RESPOND = 6;
const SETTLE = 7;
const getItemId = (card: Card) => card.id;

const random = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const order = (cards: readonly Card[]) =>
  COLUMNS.map((column) =>
    cards
      .filter((card) => card.column === column)
      .map(getItemId)
      .join(""),
  ).join("|");

const run = async (seed: number) => {
  const next = random(seed);
  const pick = <T,>(values: readonly T[]) => values[Math.floor(next() * values.length)];
  const log: string[] = [];
  let server: Card[] = IDS.map((id) => ({ id, column: "a" }));
  let saving: { move: KanbanMove<Column>; finish: (ok: boolean) => void } | null = null;
  let settle: (() => void) | null = null;
  let dragging: string | null = null;
  let sends = 0;
  // 利用側が直接呼んだ移動は、部品が保存中の並びを知らない。
  let external = false;
  // 再試行は、別の人が同じ位置へ動かした後でも、指示どおりに送る。
  let retrying = false;
  const violations: string[] = [];
  // ドラッグで落とす直前に見えていた並び。送る内容は、これと一致する。
  let seen: string | null = null;

  let board!: Board<Card, Column>;
  let cards!: Card[];
  let setCards!: (cards: Card[]) => void;
  let setDisabled!: (value: boolean) => void;
  const App = () => {
    const [items, set] = useState(server);
    const [disabled, disable] = useState(false);
    cards = items;
    setCards = set;
    setDisabled = disable;
    board = useKanban({
      columns: COLUMNS,
      items,
      disabled,
      getItemId,
      getColumnId: (card: Card) => card.column,
      onMove: (move: KanbanMove<Column>) => {
        if (saving || settle) violations.push("前の保存が終わる前に送った");
        if (disabled) violations.push("disabled の間に送った");
        const groups = COLUMNS.map((id) => ({ id, items: items.filter((c) => c.column === id) }));
        const moved = applyMove(groups, move, getItemId);
        if (!retrying && JSON.stringify(moved) === JSON.stringify(groups)) {
          violations.push(`並びが変わらない移動を送った: ${JSON.stringify(move)}`);
        }
        if (seen !== null && order(moveIn(items, move)) !== seen) {
          violations.push(`見えていた並びは ${seen}、送った並びは ${order(moveIn(items, move))}`);
        }
        sends++;
        return new Promise<void>((resolve, reject) => {
          saving = {
            move,
            finish: (ok) => {
              saving = null;
              if (ok) resolve();
              else reject(new Error("失敗"));
            },
          };
        });
      },
      onSettled: () =>
        new Promise<void>((resolve) => {
          settle = () => {
            settle = null;
            setCards(server);
            resolve();
          };
        }),
    });
    return (
      <Kanban
        board={board}
        columnTitles={{ a: "A", b: "B" }}
        getItemId={getItemId}
        getItemLabel={getItemId}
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
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<App />));

  const provider = () => dnd.current as Record<string, (event: unknown) => void>;
  const operation = (target: unknown, canceled = false) => ({
    operation: {
      source: { id: dragging },
      target,
      activatorEvent: null,
      position: { current: { x: 0, y: 0 } },
    },
    canceled,
  });
  const someTarget = () =>
    next() < 0.4
      ? { id: "column", type: "column", data: { columnId: pick(COLUMNS) } }
      : { id: pick(IDS), type: "card", data: {} };
  const buttons = () => [
    ...container.querySelectorAll<HTMLElement>('[data-slot="kanban-move-buttons"] button'),
  ];

  const shownColumns = () =>
    [...container.querySelectorAll('[data-slot="kanban-column"]')].map((column) =>
      [...column.querySelectorAll("[data-card]")]
        .map((element) => element.getAttribute("data-card"))
        .join(""),
    );
  const shownOrder = () => shownColumns().join("|");

  const operations: (() => void)[] = [
    () => {
      const card = pick(cards);
      // dnd-kit の並べ替えは、受け付けない間は掴めない。
      if (dragging || board.moving || board.disabled || !card) return;
      dragging = card.id;
      log.push(`掴む ${card.id}`);
      provider().onDragStart(operation(null));
    },
    () => {
      if (!dragging) return;
      const target = someTarget();
      log.push(`重ねる ${JSON.stringify(target)}`);
      provider().onDragOver(operation(target));
    },
    () => {
      if (!dragging) return;
      const canceled = next() < 0.2;
      log.push(canceled ? "取り消す" : "落とす");
      seen = shownOrder();
      provider().onDragEnd(operation(someTarget(), canceled));
      seen = null;
      dragging = null;
    },
    () => {
      const button = pick(buttons());
      if (!button) return;
      log.push(`ボタン ${button.getAttribute("aria-label")}`);
      const before = sends;
      button.click();
      button.click();
      if (dragging && sends > before) violations.push("ドラッグ中にボタンで送った");
    },
    () => {
      const retry = container.querySelector<HTMLElement>('[role="alert"] button');
      if (!retry) return;
      log.push("再試行");
      retrying = true;
      retry.click();
      retry.click();
      retrying = false;
    },
    () => {
      if (saving || settle || board.disabled || cards.length === 0) return;
      const move = { itemId: pick(cards).id, columnId: pick(COLUMNS), index: pick([0, 1, 2]) };
      // 直接の呼び出しは指示のまま送るため、並びが変わる指示だけを作る。
      const groups = COLUMNS.map((id) => ({ id, items: cards.filter((c) => c.column === id) }));
      const moved = applyMove(groups, move, getItemId);
      if (JSON.stringify(moved) === JSON.stringify(groups)) return;
      log.push(`直接 move ${move.itemId} -> ${move.columnId}:${move.index}`);
      external = true;
      void board.move(move);
    },
    () => {
      if (!saving) return;
      const ok = next() < 0.6;
      log.push(ok ? "成功" : "失敗");
      if (ok) server = moveIn(server, saving.move);
      saving.finish(ok);
    },
    () => {
      if (!settle) return;
      log.push("再取得が終わる");
      settle();
      external = false;
    },
    () => {
      const card = pick(server);
      if (!card) return;
      const column = pick(COLUMNS);
      log.push(`別の人が ${card.id} を ${column} へ`);
      server = moveIn(server, { itemId: card.id, columnId: column, index: 0 });
      setCards(server);
    },
    () => {
      if (server.length < 2 || next() < 0.7) return;
      const card = pick(server);
      log.push(`別の人が ${card.id} を削除`);
      server = server.filter((candidate) => candidate !== card);
      setCards(server);
    },
    () => {
      if (!board.disabled && next() < 0.7) return;
      log.push("disabled の切り替え");
      setDisabled(!board.disabled);
    },
  ];

  const check = () => {
    const shown = shownColumns();
    const screen = shown.join("|");
    const ids = shown.join("").split("").sort().join("");
    if (ids !== cards.map(getItemId).sort().join("")) violations.push(`画面のカードが ${screen}`);
    if (!board.moving && !dragging && screen !== order(cards)) {
      violations.push(`画面が ${screen}、state は ${order(cards)}`);
    }
    // 保存中は、送った移動の後の並び。直接の呼び出しは、state のまま。
    if (saving && !dragging) {
      const expected = order(external ? cards : moveIn(cards, saving.move));
      if (screen !== expected) violations.push(`保存中の画面が ${screen}、期待 ${expected}`);
    }
    if (board.failure && !container.querySelector('[role="alert"]')) {
      violations.push("失敗を表示していない");
    }
    if (violations.length > 0) {
      throw new Error(`種 ${seed}\n${log.join("\n")}\n違反: ${violations.join(" / ")}`);
    }
  };

  for (let step = 0; step < STEPS; step++) {
    // 応答と再取得を進めて、保存の前後の操作を増やす。
    const waiting = saving ? operations[RESPOND] : settle ? operations[SETTLE] : null;
    const operation = waiting && next() < 0.3 ? waiting : pick(operations);
    await act(async () => operation());
    check();
  }
  await act(async () => {
    if (dragging) provider().onDragEnd(operation(null, true));
    dragging = null;
    saving?.finish(true);
  });
  await act(async () => settle?.());
  external = false;
  check();
  if (board.moving) throw new Error(`種 ${seed}\n${log.join("\n")}\n違反: 移動が終わらない`);
  act(() => root.unmount());
  container.remove();
  return sends;
};

// サーバーと同じ順の扱い。index は、動かすカードを除いて数える。
function moveIn(cards: readonly Card[], { itemId, columnId, index }: KanbanMove<Column>) {
  const card = cards.find((candidate) => candidate.id === itemId);
  if (!card) return [...cards];
  const rest = cards.filter((candidate) => candidate !== card);
  const target = rest.filter((candidate) => candidate.column === columnId)[index];
  rest.splice(target ? rest.indexOf(target) : rest.length, 0, { ...card, column: columnId });
  return rest;
}

describe("Kanban の無作為な操作", () => {
  test(
    "カードは増減せず、画面の並びは state か保存中の移動と一致し、同時に送るのは1つ",
    { timeout: 60_000 },
    async () => {
      let sent = 0;
      for (let seed = 1; seed <= SEEDS; seed++) sent += await run(seed);
      expect(sent).toBeGreaterThan(SEEDS * 2);
    },
  );
});
