// @vitest-environment jsdom
import { act, type DragEvent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { useKanban, type Kanban, type KanbanOptions } from "./use-kanban";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Card = { id: string; column: "todo" | "done" };
type Column = Card["column"];
type Options = Partial<KanbanOptions<Card, Column>>;

const initial: Card[] = [
  { id: "a", column: "todo" },
  { id: "b", column: "todo" },
  { id: "c", column: "todo" },
  { id: "d", column: "done" },
];

const unmounts: (() => void)[] = [];
afterEach(() => unmounts.splice(0).forEach((unmount) => act(unmount)));

const render = (options: Options = {}) => {
  let board!: Kanban<Card, Column>;
  let current = options;
  const onMove = vi.fn(options.onMove ?? (() => {}));
  const Probe = () => {
    board = useKanban({
      columns: ["todo", "done"],
      items: initial,
      getItemId: (card) => card.id,
      getColumnId: (card) => card.column,
      ...current,
      onMove,
    });
    return null;
  };
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  unmounts.push(() => root.unmount());
  return {
    get board() {
      return board;
    },
    onMove,
    update: (next: Options) => {
      current = { ...current, ...next };
      act(() => root.render(<Probe />));
    },
    unmount: () => act(() => root.unmount()),
  };
};

const event = () => {
  const mock = {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    dataTransfer: { setData: vi.fn(), effectAllowed: "none" },
  };
  return { mock, value: mock as unknown as DragEvent };
};

type Rendered = ReturnType<typeof render>;
const drag = (view: Rendered, itemId: string) =>
  act(() => view.board.getHandleProps(itemId).onDragStart(event().value));
const dropOnColumn = (view: Rendered, columnId: Column) =>
  act(async () => view.board.columns.find((c) => c.id === columnId)!.props.onDrop(event().value));
const dropOnItem = (view: Rendered, itemId: string) =>
  act(async () => view.board.getItemProps(itemId).onDrop(event().value));

const deferred = () => {
  let resolve = () => {};
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};

describe("useKanban", () => {
  test("列ごとに、compareItems の順で並べる", () => {
    const view = render({ compareItems: (x, y) => y.id.localeCompare(x.id) });
    expect(view.board.columns.map((c) => [c.id, c.items.map((card) => card.id)])).toEqual([
      ["todo", ["c", "b", "a"]],
      ["done", ["d"]],
    ]);
  });

  test("ドラッグの開始で、データと移動の種類を設定する", () => {
    const view = render();
    const start = event();
    act(() => view.board.getHandleProps("a").onDragStart(start.value));
    expect(start.mock.dataTransfer.setData).toHaveBeenCalledWith("text/plain", "a");
    expect(start.mock.dataTransfer.effectAllowed).toBe("move");
    expect(view.board.draggingId).toBe("a");
    act(() => view.board.getHandleProps("a").onDragEnd());
    expect(view.board.draggingId).toBeNull();
  });

  test("列に落とすと末尾、カードに落とすとそのカードの位置へ移す", async () => {
    const view = render();
    drag(view, "a");
    await dropOnColumn(view, "todo");
    drag(view, "a");
    await dropOnColumn(view, "done");
    drag(view, "c");
    await dropOnItem(view, "b");
    expect(view.onMove.mock.calls.map(([move]) => move)).toEqual([
      { itemId: "a", columnId: "todo", index: 2 },
      { itemId: "a", columnId: "done", index: 1 },
      { itemId: "c", columnId: "todo", index: 1 },
    ]);
    expect(view.board.draggingId).toBeNull();
  });

  test("自分自身の上と、ドラッグしていないときは何もしない", async () => {
    const view = render();
    await dropOnColumn(view, "done");
    await dropOnItem(view, "b");
    drag(view, "a");
    await dropOnItem(view, "a");
    expect(view.onMove).not.toHaveBeenCalled();
    expect(view.board.draggingId).toBe("a");
  });

  test("移動中は、同期的な二重の呼び出しも次の移動も受け付けない", async () => {
    const moving = deferred();
    const settling = deferred();
    const onSettled = vi.fn(() => settling.promise);
    const view = render({ onMove: () => moving.promise, onSettled });
    const command = { itemId: "a", columnId: "done", index: 0 } as const;
    act(() => {
      void view.board.move(command);
      void view.board.move(command);
    });
    expect(view.board.moving).toBe(true);
    expect(view.board.getHandleProps("b").draggable).toBe(false);
    drag(view, "b");
    expect(view.board.draggingId).toBeNull();
    await act(async () => moving.resolve());
    // onSettled が終わるまでは、受け付けない。
    await act(() => view.board.move(command));
    expect(view.onMove).toHaveBeenCalledOnce();
    await act(async () => settling.resolve());
    expect(view.board.moving).toBe(false);
  });

  test("失敗を保持し、onSettled の後に再試行できる。再試行は最新の処理を呼ぶ", async () => {
    const error = new Error("失敗");
    const onSettled = vi.fn();
    const view = render({
      onMove: vi.fn().mockRejectedValueOnce(error).mockResolvedValue(undefined),
      onSettled,
    });
    const command = { itemId: "a", columnId: "done", index: 0, control: "button" } as const;
    await act(() => view.board.move(command));
    expect(view.board.failure).toEqual({ error, move: command });
    expect(view.board.moving).toBe(false);
    expect(onSettled).toHaveBeenCalledWith(command);

    // 再描画で渡した最新の items を使う。
    const seen: string[][] = [];
    view.update({
      items: [...initial, { id: "e", column: "done" }],
      onSettled: () => {},
    });
    view.onMove.mockImplementation(() => {
      seen.push(view.board.columns[1].items.map((card) => card.id));
    });
    await act(() => view.board.retry());
    expect(view.onMove).toHaveBeenLastCalledWith(command);
    expect(seen).toEqual([["d", "e"]]);
    expect(view.board.failure).toBeNull();
  });

  test("消えたカードの再試行は、失敗だけを消す", async () => {
    const view = render({
      onMove: () => {
        throw new Error("失敗");
      },
    });
    await act(() => view.board.move({ itemId: "a", columnId: "done", index: 0 }));
    view.update({ items: initial.slice(1) });
    await act(() => view.board.retry());
    expect(view.board.failure).toBeNull();
    expect(view.onMove).toHaveBeenCalledOnce();
  });

  test("onSettled が失敗しても、ロックを外す", async () => {
    const view = render({ onSettled: () => Promise.reject(new Error("再取得の失敗")) });
    const command = { itemId: "a", columnId: "done", index: 0 } as const;
    await act(() => expect(view.board.move(command)).rejects.toThrow("再取得の失敗"));
    expect(view.board.moving).toBe(false);
    await act(() => expect(view.board.move(command)).rejects.toThrow());
    expect(view.onMove).toHaveBeenCalledTimes(2);
  });

  test("disabled の間と、存在しないカードは、何もしない", async () => {
    const view = render({ disabled: true });
    await act(() => view.board.move({ itemId: "a", columnId: "done", index: 0 }));
    expect(view.board.getHandleProps("a").draggable).toBe(false);
    drag(view, "a");
    expect(view.board.draggingId).toBeNull();
    view.update({ disabled: false });
    await act(() => view.board.move({ itemId: "x", columnId: "done", index: 0 }));
    expect(view.onMove).not.toHaveBeenCalled();
  });

  test("移動中にアンマウントしても、後処理まで終える", async () => {
    const moving = deferred();
    const onSettled = vi.fn();
    const view = render({ onMove: () => moving.promise, onSettled });
    let done!: Promise<void>;
    act(() => {
      done = view.board.move({ itemId: "a", columnId: "done", index: 0 });
    });
    view.unmount();
    unmounts.length = 0;
    await act(async () => moving.resolve());
    await done;
    expect(onSettled).toHaveBeenCalledOnce();
  });
});
