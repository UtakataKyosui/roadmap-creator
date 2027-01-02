// @vitest-environment jsdom
// 固定した種の乱数で操作を任意の順に与え、use-kanban.tla.ts と同じ性質を実装で確かめる。
import { Data, Effect } from "effect";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, test } from "vite-plus/test";
import type { KanbanMove } from "./items";
import { useKanban, type Kanban } from "./use-kanban";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class Offline extends Data.TaggedError("Offline") {}

const COLUMNS = ["a", "b", "c"] as const;
type Column = (typeof COLUMNS)[number];
type Card = { id: string; column: Column; version: number };
const IDS = ["x", "y", "z"];
const SEEDS = 1000;
const STEPS = 60;

// mulberry32。同じ種は同じ列になる。
const random = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

type Outcome = "ok" | "error" | "defect";
type Sending = {
  move: KanbanMove<Column>;
  phase: "saving" | "settling";
  base: number;
  finish: (outcome: Outcome) => void;
};

const run = async (seed: number) => {
  const next = random(seed);
  const pick = <T,>(values: readonly T[]) => values[Math.floor(next() * values.length)];
  const useEffectValue = next() < 0.5;
  const log: string[] = [useEffectValue ? "onMove は Effect" : "onMove は Promise"];
  let server: Card[] = IDS.map((id) => ({ id, column: "a", version: 1 }));
  let sending: Sending | null = null;
  let settle: ((ok: boolean) => void) | null = null;
  let expected: { move: KanbanMove<Column>; defect: boolean } | null = null;
  let requested: KanbanMove<Column> | null = null;
  let throwNext = false;
  let sends = 0;
  let mounted = true;
  const violations: string[] = [];
  const results: Promise<unknown>[] = [];
  let unsettled = 0;

  let board!: Kanban<Card, Column, unknown>;
  let cards!: Card[];
  let setCards!: (cards: Card[]) => void;
  let setDisabled!: (update: (value: boolean) => boolean) => void;
  const Probe = () => {
    const [items, set] = useState(server);
    const [disabled, disable] = useState(false);
    cards = items;
    setCards = set;
    setDisabled = disable;
    board = useKanban({
      columns: COLUMNS,
      items,
      disabled,
      getItemId: (card) => card.id,
      getColumnId: (card) => card.column,
      // 種によって Effect か Promise を返すため、型は合わせる。
      onMove: ((move: KanbanMove<Column>) => {
        if (sending) violations.push("前の保存が終わる前に送った");
        if (disabled) violations.push("disabled の間に送った");
        if (JSON.stringify(move) !== JSON.stringify(requested)) {
          violations.push(`指示と違う移動を送った: ${JSON.stringify(move)}`);
        }
        expected = null;
        sends++;
        const seen = items.find((card) => card.id === move.itemId)!.version;
        const state: Sending = { move, phase: "saving", base: seen, finish: () => {} };
        sending = state;
        if (throwNext) {
          throwNext = false;
          expected = { move, defect: true };
          state.phase = "settling";
          throw new Error("組み立ての失敗");
        }
        const pending = new Promise<Outcome>((resolve) => {
          state.finish = (outcome) => {
            state.phase = "settling";
            resolve(outcome);
          };
        });
        if (useEffectValue) {
          return Effect.promise(() => pending).pipe(
            Effect.flatMap((outcome) =>
              outcome === "ok"
                ? Effect.void
                : outcome === "error"
                  ? Effect.fail(new Offline())
                  : Effect.die(new Error("想定外")),
            ),
          );
        }
        return pending.then((outcome) => {
          if (outcome !== "ok") throw new Offline();
        });
      }) as (move: KanbanMove<Column>) => Promise<void>,
      onSettled: () =>
        new Promise<void>((resolve, reject) => {
          settle = (ok) => {
            settle = null;
            sending = null;
            if (ok) {
              setCards(server);
              resolve();
            } else reject(new Error("再取得の失敗"));
          };
        }),
    });
    return null;
  };
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));

  const track = (promise: Promise<void>) => {
    unsettled++;
    results.push(promise.catch(() => {}).finally(() => unsettled--));
  };
  const someMove = (): KanbanMove<Column> => ({
    itemId: pick([...IDS, "none"]),
    columnId: pick(COLUMNS),
    index: pick([0, 1, 2, 3]),
  });
  const move = (command: KanbanMove<Column>) => {
    if (!mounted) return;
    if (!sending) requested = command;
    log.push(`move ${command.itemId} -> ${command.columnId}:${command.index}`);
    track(board.move(command));
  };
  const retry = () => {
    if (!mounted) return;
    const failure = board.failure;
    log.push("retry");
    if (!failure) return track(board.retry());
    if (!sending) {
      requested = failure.move;
      if (!board.disabled && !cards.some((card) => card.id === failure.move.itemId)) {
        expected = null;
      }
    }
    track(board.retry());
  };
  const write = (id: string, column: Column, index: number) => {
    const card = server.find((candidate) => candidate.id === id)!;
    const rest = server.filter((candidate) => candidate.id !== id);
    const target = rest.filter((candidate) => candidate.column === column)[index];
    rest.splice(target ? rest.indexOf(target) : rest.length, 0, {
      id,
      column,
      version: card.version + 1,
    });
    server = rest;
  };
  // 保存の応答。版が違えば書かない。lost は、書いた後に応答だけが失われる。
  const respond = (kind: "ok" | "error" | "defect" | "lost") => {
    if (sending?.phase !== "saving") return;
    const { move: command, base, finish } = sending;
    const current = server.find((card) => card.id === command.itemId);
    const writable = current?.version === base;
    if (writable && (kind === "ok" || kind === "lost")) {
      write(command.itemId, command.columnId, command.index);
    }
    let outcome: Outcome = kind === "lost" ? "error" : kind;
    if (kind === "ok" && !writable) outcome = "error";
    if (outcome !== "ok") {
      expected = { move: command, defect: useEffectValue && outcome === "defect" };
    }
    log.push(`応答 ${kind} -> ${outcome}`);
    finish(outcome);
  };

  const operations: (() => void)[] = [
    () => move(someMove()),
    () => {
      move(someMove());
      move(someMove());
    },
    retry,
    () => {
      retry();
      retry();
    },
    () => respond("ok"),
    () => respond("ok"),
    () => respond("error"),
    () => respond("defect"),
    () => respond("lost"),
    () => {
      if (!settle) return;
      const ok = next() < 0.7;
      log.push(`onSettled ${ok ? "成功" : "失敗"}`);
      settle(ok);
    },
    () => {
      if (!settle) return;
      log.push("onSettled 成功");
      settle(true);
    },
    () => {
      const card = pick(server);
      if (!card) return;
      const column = pick(COLUMNS);
      log.push(`別の人が ${card.id} を ${column} へ`);
      write(card.id, column, 0);
    },
    () => {
      if (server.length < 2 || next() < 0.7) return;
      const card = pick(server);
      log.push(`別の人が ${card.id} を削除`);
      server = server.filter((candidate) => candidate !== card);
    },
    () => {
      log.push("再取得");
      if (mounted) setCards(server);
    },
    () => {
      // 受け付けない時間が長くならないようにする。
      if (!mounted || (!board.disabled && next() < 0.7)) return;
      log.push("disabled の切り替え");
      setDisabled((value) => !value);
    },
    () => {
      if (sending || next() < 0.5) return;
      log.push("次の onMove は同期的に例外");
      throwNext = true;
    },
    () => {
      if (!mounted || next() < 0.97) return;
      log.push("アンマウント");
      mounted = false;
      root.unmount();
    },
  ];

  const check = () => {
    if (mounted) {
      if (board.moving !== (sending !== null)) violations.push(`moving が ${board.moving}`);
      const failure = board.failure;
      const actual = failure && { move: failure.move, defect: failure.defect === true };
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        violations.push(`failure が ${JSON.stringify(actual)}、期待 ${JSON.stringify(expected)}`);
      }
      const shown = board.columns.flatMap((column) => column.items.map((card) => card.id));
      if (
        shown.sort().join() !==
        cards
          .map((card) => card.id)
          .sort()
          .join()
      ) {
        violations.push(`列のカードが ${shown.join()}`);
      }
    }
    if (violations.length > 0) {
      throw new Error(`種 ${seed}\n${log.join("\n")}\n違反: ${violations.join(" / ")}`);
    }
  };

  for (let step = 0; step < STEPS; step++) {
    const operation = pick(operations);
    await act(async () => operation());
    check();
  }
  // 残りを終わらせる。ロックは必ず外れる。
  for (let step = 0; step < 4; step++) {
    await act(async () => respond("ok"));
    await act(async () => settle?.(true));
  }
  check();
  if (sending || unsettled > 0) violations.push("移動が終わらない");
  // 全部終わった後は、次の移動を受け付ける。
  if (mounted) {
    if (board.disabled) await act(async () => setDisabled(() => false));
    const before = sends;
    const { id, column } = server[0];
    await act(async () => move({ itemId: id, columnId: column, index: 0 }));
    if (sends === before) violations.push("ロックが外れていない");
    await act(async () => respond("ok"));
    await act(async () => settle?.(true));
  }
  check();
  if (mounted) act(() => root.unmount());
  return sends;
};

describe("useKanban の無作為な操作", () => {
  test(
    "同時に送るのは1つで、失敗は必ず示し、ロックは必ず外れ、指示どおりに送り、カードは増減しない",
    { timeout: 60_000 },
    async () => {
      let sent = 0;
      for (let seed = 1; seed <= SEEDS; seed++) sent += await run(seed);
      // 操作が空回りしていないことを確かめる。
      expect(sent).toBeGreaterThan(SEEDS * 2);
    },
  );
});
