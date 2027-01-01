import { expect, it } from "vite-plus/test";
import { createComment, createLabel, createRoadmap } from "./edit";
import { toReadableJson } from "./readable";
import { createTask } from "./task-edit";
import { createDocument, memberId, owner, ownerId, workspaceId } from "./testing";

it("ロードマップとタスクを、IDではなく名前で読める", () => {
  const { doc, projectId } = createDocument();
  const roadmapId = createRoadmap(doc, owner, projectId, { name: "学習計画" });
  const labelId = createLabel(doc, owner, { name: "基礎", color: "#336699" });
  const taskId = createTask(doc, owner, roadmapId, {
    title: "本を読む",
    dueDate: "2027-02-01",
    assigneeId: memberId,
    labelIds: [labelId],
  });
  createComment(doc, owner, taskId, { body: "第1章から" });

  const text = toReadableJson(doc, { id: workspaceId, name: "勉強会" }, [
    { id: ownerId, name: "花子" },
    { id: memberId, name: "太郎" },
  ]);
  expect(JSON.parse(text)).toMatchObject({
    ワークスペース: "勉強会",
    プロジェクト: [
      {
        ロードマップ: [
          {
            名前: "学習計画",
            タスク: [
              {
                タイトル: "本を読む",
                状態: "未着手",
                期限: "2027-02-01",
                担当: "太郎",
                ラベル: ["基礎"],
                コメント: [{ 書いた人: "花子", 本文: "第1章から" }],
              },
            ],
          },
        ],
      },
    ],
  });
});
