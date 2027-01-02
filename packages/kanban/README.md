# @roadmapper/kanban

カンバンボードの移動の仕組みだけを持つ React フックです。見た目（CSS）と文言は持ちません。

- 列ごとの並び
- ドラッグ＆ドロップ（列に落とすと末尾、カードに落とすとそのカードの位置）
- ボタンやメニューからの移動
- 移動中の二重実行の防止
- 失敗の保持と再試行

依存はありません。`react`（18 または 19）が必要です。配布するのは ESM と型宣言です。

## インストール

```sh
npm install @roadmapper/kanban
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

## API

### `useKanban(options)`

| オプション     | 内容                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------- |
| `columns`      | 表示する順の列の ID                                                                      |
| `items`        | すべてのカード                                                                           |
| `getItemId`    | カードの ID                                                                              |
| `getColumnId`  | カードがある列の ID                                                                      |
| `compareItems` | 列の中の並び順。省くと `items` の順                                                      |
| `onMove`       | 移動を実行する。`move()` の中で同期的に呼ぶ。reject すると `failure` に入る              |
| `onSettled`    | `onMove` の成功・失敗の後に呼ぶ。終わるまで次の移動を受け付けない。reject はそのまま返る |
| `disabled`     | `true` の間は移動もドラッグも受け付けない                                                |

| 戻り値                   | 内容                                                                           |
| ------------------------ | ------------------------------------------------------------------------------ |
| `columns`                | `{ id, items, props }` の配列。`props` は列の要素に渡す                        |
| `moving`                 | 移動中か                                                                       |
| `draggingId`             | ドラッグ中のカードの ID                                                        |
| `failure`                | `{ error, move }` または `null`                                                |
| `move(move)`             | `{ itemId, columnId, index, control? }` で移動する。存在しないカードは無視する |
| `retry()`                | 失敗した指示をもう一度 `onMove` に渡す                                         |
| `getItemProps(itemId)`   | カードの要素に渡す `onDragOver` と `onDrop`                                    |
| `getHandleProps(itemId)` | つまみに渡す `draggable`、`onDragStart`、`onDragEnd`                           |

`index` は、動かすカードを除いて数えた移動先の位置です。`control` はフックでは使いません。移動後のフォーカスの戻し先などを `onMove` に伝えるために使えます。

### 純粋な関数

| 関数                                      | 内容                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `resolveMove(items, move, accessors)`     | `{ item, columnId, index, before, after }`。`before` と `after` は移動先の両隣。カードがなければ `null` |
| `columnItems(items, columnId, accessors)` | 1つの列のカードを並び順で返す                                                                           |

`onMove` に渡るのは指示だけです。両隣は、`onMove` の中で最新の一覧から `resolveMove` で求めてください。再取得を止めてから求めれば、古い一覧から計算せずに済みます。再試行でも同じです。

## しないこと

- 楽観的な更新と巻き戻し（`onMove` の中で行います）
- 読み上げ、フォーカスの管理、見た目、文言
- タッチ操作でのドラッグ（HTML の Drag and Drop API はタッチで使えない環境があります。ボタンやメニューを用意してください）
- 列の並べ替え、スイムレーン、仮想化

## 公開の手順

誤って公開しないように、`package.json` に `"private": true` を付けています。公開するときは、これを外してから、このディレクトリで実行します。

```sh
pnpm publish
```

公開の前に `prepack` が `dist` を作り直します。公開される `exports` は、`publishConfig.exports` の内容（`dist`）に置き換わります。
