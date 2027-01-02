// @vitest-environment jsdom
import { useKanban } from "@roadmapper/kanban";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test } from "vite-plus/test";
import { KanbanCard, KanbanCardHandle, KanbanMoveButtons } from "./card";
import { KanbanBoard, KanbanCards, KanbanColumn, KanbanColumnHeader } from "./column";
import { Kanban } from "./kanban";
import { kanbanLabelsJa } from "./labels";
import { KanbanStatus } from "./status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => {
  // jsdom にないもの。
  Object.assign(globalThis, {
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
});

type Card = { id: string; title: string; column: "todo" | "done" };

const initial: Card[] = [
  { id: "a", title: "本を読む", column: "todo" },
  { id: "b", title: "問題を解く", column: "todo" },
];

const unmounts: (() => void)[] = [];
afterEach(() => {
  unmounts.splice(0).forEach((unmount) => act(unmount));
  document.body.replaceChildren();
});

const render = () => {
  const requests: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const moves: unknown[] = [];
  function Board() {
    const [cards, setCards] = useState(initial);
    const board = useKanban({
      columns: ["todo", "done"] as const,
      items: cards,
      getItemId: (card) => card.id,
      getColumnId: (card) => card.column,
      // 楽観的な更新はせず、保存が成功してから並べ替える。
      onMove: async (move) => {
        moves.push(move);
        await new Promise<void>((resolve, reject) => requests.push({ resolve, reject }));
        setCards((current) => {
          const moved = { ...current.find((card) => card.id === move.itemId)! };
          const rest = current.filter((card) => card.id !== move.itemId);
          moved.column = move.columnId;
          const siblings = rest.filter((card) => card.column === move.columnId);
          const after = siblings[move.index];
          return rest.toSpliced(after ? rest.indexOf(after) : rest.length, 0, moved);
        });
      },
    });
    return (
      <Kanban
        board={board}
        columnTitles={{ todo: "未着手", done: "完了" }}
        labels={kanbanLabelsJa}
        getItemId={(card) => card.id}
        getItemLabel={(card) => card.title}
      >
        {(columns) => (
          <>
            <KanbanStatus detail="通信できませんでした。" />
            <KanbanBoard>
              {columns.map((column) => (
                <KanbanColumn key={column.id} columnId={column.id}>
                  <KanbanColumnHeader />
                  <KanbanCards>
                    {column.items.map((card) => (
                      <KanbanCard key={card.id} itemId={card.id}>
                        <KanbanCardHandle />
                        <span data-title>{card.title}</span>
                        <KanbanMoveButtons />
                      </KanbanCard>
                    ))}
                  </KanbanCards>
                </KanbanColumn>
              ))}
            </KanbanBoard>
          </>
        )}
      </Kanban>
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<Board />));
  unmounts.push(() => root.unmount());
  const order = (columnId: string) =>
    [...container.querySelectorAll(`[data-column="${columnId}"] [data-title]`)].map(
      (element) => element.textContent,
    );
  const button = (name: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
  const status = () => container.querySelector("[data-slot=kanban-status]");
  return { container, requests, moves, order, button, status };
};

describe("Kanban", () => {
  test("保存中は移動後の並びを出し、失敗したら元に戻して再試行できる", async () => {
    const view = render();
    const down = view.button("「本を読む」を下へ");
    down.focus();
    await act(async () => down.click());
    expect(view.moves).toEqual([{ itemId: "a", columnId: "todo", index: 1, control: "down" }]);
    expect(view.order("todo")).toEqual(["問題を解く", "本を読む"]);
    expect(view.status()?.textContent).toContain("保存中");
    // 保存中は次の移動を受け付けない。
    await act(async () => view.button("「問題を解く」を下へ").click());
    expect(view.moves).toHaveLength(1);

    await act(async () => view.requests[0].reject(new Error("失敗")));
    expect(view.order("todo")).toEqual(["本を読む", "問題を解く"]);
    expect(view.status()?.getAttribute("role")).toBe("alert");
    expect(view.status()?.textContent).toContain("「本を読む」の移動を保存できませんでした。");
    expect(view.status()?.textContent).toContain("通信できませんでした。");

    const retry = [...view.container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("再試行"),
    )!;
    await act(async () => retry.click());
    expect(view.order("todo")).toEqual(["問題を解く", "本を読む"]);
    await act(async () => view.requests[1].resolve());
    expect(view.order("todo")).toEqual(["問題を解く", "本を読む"]);
    expect(view.status()).toBeNull();
    expect(view.container.querySelector("[data-slot=kanban-announcement]")?.textContent).toBe(
      "「本を読む」を未着手の2件中2番目へ移動しました。",
    );
  });

  test("端のボタンはフォーカスを保てる aria-disabled にし、空の列を示す", async () => {
    const view = render();
    const up = view.button("「本を読む」を上へ");
    expect(up.getAttribute("aria-disabled")).toBe("true");
    expect(up.disabled).toBe(false);
    await act(async () => up.click());
    expect(view.moves).toEqual([]);
    expect(view.container.querySelector('[data-column="done"]')?.textContent).toContain(
      "カードはありません",
    );
    expect(view.button("「本を読む」をドラッグ")).not.toBeNull();
  });
});
