// アプリのボードはサーバーでも描画するため、ブラウザーの API なしで描画できることを確かめる。
import { renderToString } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { KanbanCard, KanbanCardHandle } from "./card";
import { KanbanBoard, KanbanCards, KanbanColumn } from "./column";
import { Kanban } from "./kanban";

test("サーバーで列とカードを描画できる", () => {
  const html = renderToString(
    <Kanban
      board={{
        columns: [
          { id: "todo", items: [{ id: "a" }] },
          { id: "done", items: [] },
        ],
        moving: false,
        failure: null,
        move: async () => {},
        retry: async () => {},
      }}
      columnTitles={{ todo: "未着手", done: "完了" }}
      getItemId={(card) => card.id}
      getItemLabel={(card) => card.id}
    >
      {(columns) => (
        <KanbanBoard>
          {columns.map((column) => (
            <KanbanColumn key={column.id} columnId={column.id}>
              <KanbanCards>
                {column.items.map((card) => (
                  <KanbanCard key={card.id} itemId={card.id}>
                    <KanbanCardHandle />
                  </KanbanCard>
                ))}
              </KanbanCards>
            </KanbanColumn>
          ))}
        </KanbanBoard>
      )}
    </Kanban>,
  );
  expect(html).toContain('data-card="a"');
});
