# @roadmapper/kanban

カンバンボードの移動の仕組みだけを持つ React フックです。見た目（CSS）と文言は持ちません。

- 列ごとの並び
- ドラッグ＆ドロップ（列に落とすと末尾、カードに落とすとそのカードの位置）
- ボタンやメニューからの移動
- 移動中の二重実行の防止
- 失敗の保持と再試行

`react`（18 または 19）と [`effect`](https://effect.website/)（4.2.2 以上の 4 系）が必要です。どちらも peerDependencies なので、利用側のアプリと同じ実体を使います。配布するのは ESM と型宣言です。

移動の実行は Effect で組んでいます。React 以外を外部にして最小化したビルドでは、Effect の分を含めて約 10.8 kB（gzip）です（Effect を使わない版は約 0.7 kB）。アプリがほかでも Effect を使っていれば、増える分はこれより小さくなります。

## インストール

```sh
npm install @roadmapper/kanban effect
```

## 最小の例

ドラッグできない利用者のために、ボタンでも動かせるようにします。

```tsx
import { resolveMove, useKanban, type KanbanMove } from "@roadmapper/kanban";
import { useState } from "react";

type Card = { id: string; title: string; column: "todo" | "done" };

const accessors = {
  getItemId: (card: Card) => card.id,
  getColumnId: (card: Card) => card.column,
};

export function Board({ initial }: { initial: Card[] }) {
  const [cards, setCards] = useState(initial);
  const board = useKanban({
    ...accessors,
    columns: ["todo", "done"] as const,
    items: cards,
    onMove: (move: KanbanMove<Card["column"]>) => {
      setCards((current) => {
        const destination = resolveMove(current, move, accessors);
        if (!destination) return current;
        const moved = { ...destination.item, column: destination.columnId };
        const rest = current.filter((card) => card.id !== moved.id);
        const at = destination.after ? rest.indexOf(destination.after) : rest.length;
        return rest.toSpliced(at, 0, moved);
      });
    },
  });

  return (
    <div style={{ display: "flex", gap: 16 }}>
      {board.columns.map((column) => (
        <section key={column.id} aria-label={column.id} {...column.props}>
          <h2>{column.id}</h2>
          <ol>
            {column.items.map((card, index) => (
              <li key={card.id} {...board.getItemProps(card.id)}>
                <span {...board.getHandleProps(card.id)}>⠿</span> {card.title}
                <button
                  type="button"
                  aria-label={`${card.title} を上へ`}
                  disabled={index === 0}
                  onClick={() =>
                    void board.move({ itemId: card.id, columnId: column.id, index: index - 1 })
                  }
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`${card.title} を別の列へ`}
                  onClick={() =>
                    void board.move({
                      itemId: card.id,
                      columnId: column.id === "todo" ? "done" : "todo",
                      index: Number.MAX_SAFE_INTEGER,
                    })
                  }
                >
                  ⇄
                </button>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
```

## 保存を Effect で書く

`onMove` は、`void`、`Promise`、`Effect.Effect<void, E>` のどれでも返せます。Effect を返すと、`failure.error` に `E` の型が付きます。1つの関数の中で Effect と Promise は混ぜないでください（型エラーになります。Promise は `Effect.tryPromise` で包みます）。

自動の再試行やタイムアウトは組み込んでいません。必要なら `onMove` の Effect に付けます。利用者による再試行（`retry()`）は、そのまま使えます。

```tsx
import { useKanban, type KanbanMove } from "@roadmapper/kanban";
import { Data, Effect, Schedule } from "effect";

class Offline extends Data.TaggedError("Offline") {}
class Forbidden extends Data.TaggedError("Forbidden") {}

declare const saveMove: (move: KanbanMove<string>) => Effect.Effect<void, Offline | Forbidden>;

const board = useKanban({
  // columns, items, getItemId, getColumnId は省略
  onMove: (move: KanbanMove<string>) =>
    saveMove(move).pipe(
      Effect.timeout("10 seconds"),
      // 何度行っても結果が同じ保存だけ、やり直す。
      Effect.retry({
        times: 2,
        schedule: Schedule.exponential("500 millis"),
        while: (error) => error._tag === "Offline",
      }),
    ),
});

// error は Offline | Forbidden | Cause.TimeoutError。defect のときは unknown。
const message =
  board.failure &&
  (board.failure.defect
    ? "想定外のエラーです。"
    : board.failure.error._tag === "Forbidden"
      ? "権限がありません。"
      : "通信できませんでした。");
```

`Effect.timeout` は、時間切れになるとその Effect を中断します。サーバーでは保存が終わっていることもあるため、時間切れの後に再取得して確かめてください。

フックは、コンポーネントがなくなっても、送信中の保存を中断しません。

## API

### `useKanban(options)`

| オプション     | 内容                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------- |
| `columns`      | 表示する順の列の ID                                                                      |
| `items`        | すべてのカード                                                                           |
| `getItemId`    | カードの ID                                                                              |
| `getColumnId`  | カードがある列の ID                                                                      |
| `compareItems` | 列の中の並び順。省くと `items` の順                                                      |
| `onMove`       | 移動を実行する。`move()` の中で同期的に呼ぶ。失敗すると `failure` に入る                 |
| `onSettled`    | `onMove` の成功・失敗の後に呼ぶ。終わるまで次の移動を受け付けない。reject はそのまま返る |
| `disabled`     | `true` の間は移動もドラッグも受け付けない                                                |

| 戻り値                   | 内容                                                                           |
| ------------------------ | ------------------------------------------------------------------------------ |
| `columns`                | `{ id, items, props }` の配列。`props` は列の要素に渡す                        |
| `moving`                 | 移動中か                                                                       |
| `draggingId`             | ドラッグ中のカードの ID                                                        |
| `failure`                | `{ error, move, defect? }` または `null`                                       |
| `disabled`               | `useKanban` に渡した `disabled`                                                |
| `move(move)`             | `{ itemId, columnId, index, control? }` で移動する。存在しないカードは無視する |
| `retry()`                | 失敗した指示をもう一度 `onMove` に渡す                                         |
| `getItemProps(itemId)`   | カードの要素に渡す `onDragOver` と `onDrop`                                    |
| `getHandleProps(itemId)` | つまみに渡す `draggable`、`onDragStart`、`onDragEnd`                           |

`failure.defect` が `true` のときは、Effect の想定外の例外（die）か中断です。型の付いた失敗ではないため、`error` は `unknown` です。Promise の reject は、`defect` なしで `error`（`unknown`）に入ります。`onMove` が Promise や Effect を返す前に同期的に投げた例外は、型の付いた失敗ではないため、`defect: true` になります。

`index` は、動かすカードを除いて数えた移動先の位置です。`control` はフックでは使いません。移動後のフォーカスの戻し先などを `onMove` に伝えるために使えます。

### 純粋な関数

| 関数                                      | 内容                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `resolveMove(items, move, accessors)`     | `{ item, columnId, index, before, after }`。`before` と `after` は移動先の両隣。カードがなければ `null` |
| `columnItems(items, columnId, accessors)` | 1つの列のカードを並び順で返す                                                                           |

`onMove` に渡るのは指示だけです。両隣は、`onMove` の中で最新の一覧から `resolveMove` で求めてください。再取得を止めてから求めれば、古い一覧から計算せずに済みます。再試行でも同じです。

画面の部品（dnd-kit と shadcn/ui）は [`@roadmapper/kanban-ui`](../kanban-ui/README.md) にあります。

## しないこと

- 楽観的な更新と巻き戻し（`onMove` の中で行います）
- 読み上げ、フォーカスの管理、見た目、文言
- タッチ操作でのドラッグ（HTML の Drag and Drop API はタッチで使えない環境があります。ボタンやメニューを用意してください）
- 列の並べ替え、スイムレーン、仮想化

## 検査

移動と保存の順序は、モデル [`src/use-kanban.tla.ts`](src/use-kanban.tla.ts)（tla-ts）と [`model/KanbanBoard.tla`](model/KanbanBoard.tla)（sTLA+）で調べ、実装は固定した種の無作為な操作（`src/use-kanban.fuzz.test.tsx`）で確かめます。モデルは実装を手で写したものなので、`use-kanban.ts` を変えたら直します。モデルは配布物に含めません。範囲と省いたものは、リポジトリの [`docs/agentic-engineering.md`](../../docs/agentic-engineering.md) を参照してください。

## 公開の手順

誤って公開しないように、`package.json` に `"private": true` を付けています。公開するときは、これを外してから、このディレクトリで実行します。

```sh
pnpm publish
```

公開の前に `prepack` が `dist` を作り直します。公開される `exports` は、`publishConfig.exports` の内容（`dist`）に置き換わります。
