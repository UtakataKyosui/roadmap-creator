// @vitest-environment jsdom
import { Data, Effect, Schedule } from "effect";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, expectTypeOf, test, vi } from "vite-plus/test";
import { useKanban, type Kanban, type KanbanOptions } from "./use-kanban";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class Offline extends Data.TaggedError("Offline") {}
class Forbidden extends Data.TaggedError("Forbidden") {}

type Card = { id: string; column: "todo" | "done" };
type Column = Card["column"];
type Failure = Offline | Forbidden;

const items: Card[] = [{ id: "a", column: "todo" }];
const command = { itemId: "a", columnId: "done", index: 0 } as const;

const unmounts: (() => void)[] = [];
afterEach(() => unmounts.splice(0).forEach((unmount) => act(unmount)));

const render = <E,>(onMove: KanbanOptions<Card, Column, E>["onMove"], onSettled?: () => void) => {
  let board!: Kanban<Card, Column, E>;
  const Probe = () => {
    board = useKanban({
      columns: ["todo", "done"],
      items,
      getItemId: (card) => card.id,
      getColumnId: (card) => card.column,
      onMove,
      onSettled,
    });
    return null;
  };
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  const unmount = () => act(() => root.unmount());
  unmounts.push(() => root.unmount());
  return {
    get board() {
      return board;
    },
    unmount: () => {
      unmounts.length = 0;
      unmount();
    },
  };
};

describe("useKanban と Effect", () => {
  test("move() の中で同期的に始め、成功したらロックを外す", async () => {
    const calls: string[] = [];
    const view = render(
      () =>
        Effect.gen(function* () {
          calls.push("開始");
          yield* Effect.promise(async () => {});
          calls.push("完了");
        }),
      () => calls.push("settled"),
    );
    let done!: Promise<void>;
    act(() => {
      done = view.board.move(command);
      calls.push("move の後");
    });
    await act(() => done);
    expect(calls).toEqual(["開始", "move の後", "完了", "settled"]);
    expect(view.board.failure).toBeNull();
    expect(view.board.moving).toBe(false);
  });

  test("型の付いた失敗を保持し、再試行できる", async () => {
    let attempts = 0;
    const view = render(() =>
      Effect.suspend((): Effect.Effect<void, Failure> =>
        ++attempts === 1 ? Effect.fail(new Offline()) : Effect.void,
      ),
    );
    await act(() => view.board.move(command));
    const failure = view.board.failure;
    expect(failure?.defect).toBeUndefined();
    expect(failure?.defect ? null : failure?.error._tag).toBe("Offline");
    expect(view.board.moving).toBe(false);
    await act(() => view.board.retry());
    expect(attempts).toBe(2);
    expect(view.board.failure).toBeNull();
  });

  test("Effect.retry を onMove に付けられる", async () => {
    let attempts = 0;
    const view = render(() =>
      Effect.suspend(() => (++attempts < 3 ? Effect.fail(new Offline()) : Effect.void)).pipe(
        Effect.retry(Schedule.recurs(3)),
      ),
    );
    await act(() => view.board.move(command));
    expect(attempts).toBe(3);
    expect(view.board.failure).toBeNull();
  });

  test.each([
    ["想定外の例外", Effect.die(new Error("壊れた"))],
    [
      "gen の中の throw",
      Effect.gen(function* () {
        yield* Effect.void;
        throw new Error("壊れた");
      }),
    ],
    ["中断", Effect.interrupt],
  ])("%sも失敗に残し、ロックを外す", async (_, effect) => {
    const onSettled = vi.fn();
    const view = render(() => effect, onSettled);
    await act(() => view.board.move(command));
    expect(view.board.failure).toMatchObject({ defect: true, move: command });
    expect(view.board.failure?.error).toBeDefined();
    expect(view.board.moving).toBe(false);
    expect(onSettled).toHaveBeenCalledOnce();
  });

  test("onMove が Effect を返す前に例外を投げたら、型の付いた失敗にせず defect にする", async () => {
    const error = new Error("組み立ての失敗");
    const view = render<Failure>(() => {
      throw error;
    });
    await act(() => view.board.move(command));
    expect(view.board.failure).toEqual({ error, defect: true, move: command });
    expect(view.board.moving).toBe(false);
  });

  test("アンマウントしても、送信中の保存を中断せず、後処理まで終える", async () => {
    let resolve = () => {};
    const request = new Promise<void>((done) => (resolve = done));
    const saved = vi.fn();
    const interrupted = vi.fn();
    const onSettled = vi.fn();
    const view = render(
      () =>
        Effect.promise(() => request).pipe(
          Effect.andThen(Effect.sync(saved)),
          Effect.onInterrupt(() => Effect.sync(interrupted)),
        ),
      onSettled,
    );
    let done!: Promise<void>;
    act(() => {
      done = view.board.move(command);
    });
    view.unmount();
    await act(async () => resolve());
    await done;
    expect(saved).toHaveBeenCalledOnce();
    expect(interrupted).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledOnce();
  });

  test("Effect と Promise は、どちらも渡せる。型は onMove の形で決まる", async () => {
    const error = new Error("失敗");
    const promise = render(() => Promise.reject(error));
    await act(() => promise.board.move(command));
    expect(promise.board.failure).toEqual({ error, move: command });

    // 型の確認だけを行う。
    const types = () => {
      const base = {
        columns: ["todo", "done"] as const,
        items,
        getItemId: (card: Card) => card.id,
        getColumnId: (card: Card) => card.column,
      };
      const typed = useKanban({
        ...base,
        onMove: (move) => (move.index ? Effect.fail(new Offline()) : Effect.void),
      });
      if (typed.failure && !typed.failure.defect)
        expectTypeOf(typed.failure.error).toEqualTypeOf<Offline>();
      const untyped = useKanban({ ...base, onMove: async () => {} });
      if (untyped.failure) expectTypeOf(untyped.failure.error).toEqualTypeOf<unknown>();
      useKanban({
        ...base,
        // @ts-expect-error 1つの関数で Effect と Promise は混ぜない。
        onMove: (move) => (move.index ? Effect.void : Promise.resolve()),
      });
    };
    expect(types).toBeTypeOf("function");
  });
});
