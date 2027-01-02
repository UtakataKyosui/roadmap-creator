# @roadmapper/kanban-ui

カンバンボードの画面部品です。[`@roadmapper/kanban`](../kanban/README.md) の `useKanban` と組み合わせて使います。見た目は shadcn/ui、ドラッグは [dnd-kit](https://dndkit.com/)（`@dnd-kit/react`）です。

- 保存を待ちます。保存中は移動後の並びを出し、次の移動を受け付けません。
- 失敗したら、`useKanban` の state の並びに戻し、再試行できます。
- 動かし方は3通りです。つまみのドラッグ（マウス、タッチ）、キーボード、上下のボタン。
- 文言と読み上げは、すべて差し替えられます。既定は英語、日本語の一式は `kanbanLabelsJa` です。

## 入れ方

shadcn/ui を `shadcn init` したプロジェクト（React 19、Tailwind CSS v4）が必要です。

```sh
npx shadcn@latest add UtakataKyosui/roadmap-creator/kanban
```

**このコマンドは、まだ使えません。** `registry.json` と、この部品が、公開リポジトリの既定ブランチに入った後で使えます。

入るもの:

| 内容           | 場所（`components.json` の別名の下）                                             |
| -------------- | -------------------------------------------------------------------------------- |
| 画面部品       | `components/kanban/`                                                             |
| `useKanban`    | `hooks/kanban/`（`use-kanban` だけを入れることもできます）                       |
| `button`       | `components/ui/button.tsx`（shadcn/ui のもの）                                   |
| パッケージ依存 | `effect`、`@dnd-kit/react`、`@dnd-kit/dom`、`@dnd-kit/collision`、`lucide-react` |

Radix 版と Base UI 版のどちらの `button` でも動きます。npm では配っていません。`Button` と `cn` を利用側のものに置き換える必要があるためです。

## 最小の例

`onMove` は、保存が成功したら state を更新してから終えてください。失敗したときは state を変えなければ、画面は元に戻ります。

```tsx
import {
  Kanban,
  KanbanBoard,
  KanbanCard,
  KanbanCardHandle,
  KanbanCards,
  KanbanColumn,
  KanbanColumnHeader,
  kanbanLabelsJa,
  KanbanMoveButtons,
  KanbanStatus,
} from "@/components/kanban";
import { useKanban } from "@/hooks/kanban";

const board = useKanban({
  columns: ["todo", "done"] as const,
  items: cards,
  getItemId: (card) => card.id,
  getColumnId: (card) => card.column,
  onMove: async (move) => {
    await save(move);
    setCards((current) => applyMove(current, move));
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
        <KanbanStatus detail={board.failure && "通信を確かめて、再試行してください。"} />
        <KanbanBoard>
          {columns.map((column) => (
            <KanbanColumn key={column.id} columnId={column.id}>
              <KanbanColumnHeader />
              <KanbanCards>
                {column.items.map((card) => (
                  <KanbanCard key={card.id} itemId={card.id}>
                    <KanbanCardHandle />
                    <span className="min-w-0 flex-1 wrap-anywhere">{card.title}</span>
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
```

`save` と `applyMove` は利用側の関数です。`applyMove` は `@/hooks/kanban` の `resolveMove` で書けます。

列とカードは、`board.columns` ではなく、`Kanban` が `children` に渡す `columns` から描きます。ドラッグ中と保存中の並びは、こちらにだけ反映されます。

カードに版があれば、`getItemVersion` を渡します。保存を待つ間に、動かしたカードの新しい版（別の人の変更など）が届いたら、指示した位置ではなく、届いた位置に表示します。

## 部品

| 部品                  | 役割                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `Kanban`              | 全体。`board`、`columnTitles`、`labels`、`getItemId`、`getItemLabel`、`getItemVersion`、`disabled`、`renderOverlay`、`children` |
| `KanbanBoard`         | 列を横に並べる。狭い画面では横にスクロールする                                                                                  |
| `KanbanColumn`        | 1つの列。`columnId` を渡す                                                                                                      |
| `KanbanColumnHeader`  | 列の見出しと枚数                                                                                                                |
| `KanbanCards`         | カードの一覧。空の列には、落とせる場所と文言を出す                                                                              |
| `KanbanCard`          | 1枚のカード。`itemId` を渡す。中身は自由                                                                                        |
| `KanbanCardHandle`    | ドラッグのつまみ。ここだけで掴む                                                                                                |
| `KanbanMoveButtons`   | 上へ・下へのボタン                                                                                                              |
| `KanbanStatus`        | 保存中と失敗の表示、再試行。`detail` に理由を渡せる                                                                             |
| `KanbanCardIndicator` | カードの保存中と失敗の印。`KanbanCard` に `indicator={false}` を渡し、好きな位置に置く                                          |
| `useKanbanCard`       | 自分で作るメニューやボタンから、`KanbanCard` の中のカードを移動する                                                             |

`KanbanCards` の `empty` で、空の列の文言（`children`）と `className` を変えられます。

`useKanbanCard()` は `position`（画面の並びでの列と位置）、`locked`（移動中か `disabled`）、`unavailable`（移動中、`disabled`、ドラッグ中）、`move({ columnId, index, control })`、`controlProps(control)` を返します。移動の後と再試行の後にフォーカスを戻す部品には、`move` と同じ名前で `controlProps` を付けます。

失敗すると、`onSettled` が終わる前でも元の並びを出します。

どの部品も `className` で上書きでき、`data-slot` が付いています。色は shadcn/ui の標準の変数だけを使います。

`labels` と `columnTitles` は JSON で表せるデータです。`labels` の `{item}`、`{column}`、`{position}`、`{total}`、`{count}` は、表示するときに置き換えます。

## キーボード操作

つまみにフォーカスを移し、スペースか Enter で掴みます。矢印キーで動かし、スペースか Enter で置きます。Escape で取り消します。

## しないこと

- データの保存と state の更新（`useKanban` の `onMove` で行います）
- 列の並べ替え、スイムレーン、仮想化、WIP 制限
- カードの追加、編集、削除
