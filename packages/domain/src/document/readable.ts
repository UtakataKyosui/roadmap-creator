import type * as Y from "yjs";
import { PRIORITY_LABEL, STATUS_LABEL } from "../task";
import { readWorkspace } from "./format";

type Person = { readonly id: string; readonly name: string };

/**
 * アプリなしでも読めるJSONの写しを作る。IDの代わりに名前で示す。
 * 同じ内容なら同じ文字列になるよう、書き出した日時は入れない。
 */
export const toReadableJson = (
  doc: Y.Doc,
  workspace: { readonly id: string; readonly name: string },
  members: readonly Person[],
): string => {
  const names = new Map(members.map(({ id, name }) => [id, name]));
  const content = readWorkspace(doc, workspace.id, new Set(names.keys()));
  const labels = new Map(content.labels.map(({ id, name }) => [id, name]));
  const nameOf = (id: string) => names.get(id) ?? "退出したメンバー";

  const taskOf = (task: (typeof content.tasks)[number]) => ({
    タイトル: task.title,
    状態: STATUS_LABEL[task.status],
    優先度: PRIORITY_LABEL[task.priority],
    担当: task.assigneeId && nameOf(task.assigneeId),
    開始日: task.startDate,
    期限: task.dueDate,
    ラベル: task.labelIds.map((id) => labels.get(id)),
    説明: task.description,
    コメント: content.comments
      .filter(({ taskId }) => taskId === task.id)
      .map((comment) => ({
        書いた人: nameOf(comment.authorId),
        日時: comment.createdAt,
        本文: comment.body,
      })),
  });

  return JSON.stringify(
    {
      説明: "Roadmapperの内容の写しです。このファイルを編集しても、アプリには反映されません。",
      ワークスペース: workspace.name,
      プロジェクト: content.projects.map((project) => ({
        名前: project.name,
        アーカイブ済み: project.archivedAt !== null,
        ロードマップ: content.roadmaps
          .filter(({ projectId }) => projectId === project.id)
          .map((roadmap) => ({
            名前: roadmap.name,
            説明: roadmap.description,
            開始日: roadmap.startDate,
            期限: roadmap.dueDate,
            アーカイブ済み: roadmap.archivedAt !== null,
            タスク: content.tasks.filter(({ roadmapId }) => roadmapId === roadmap.id).map(taskOf),
          })),
      })),
    },
    null,
    2,
  );
};
