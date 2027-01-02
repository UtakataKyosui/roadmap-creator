import { Effect } from "effect";
import { describe, expect, test } from "vite-plus/test";
import * as Y from "yjs";
import { decodeDocument, encodeDocument, mergeFiles } from "./codec";
import { createComment, createLabel, createRoadmap } from "./edit";
import {
  assertReadable,
  createPersonalDocument,
  DOCUMENT_FORMAT,
  editableItems,
  isUninitialized,
} from "./format";
import { createTask, updateTask } from "./task-edit";
import { createDocument, missingId, owner, read, replicaOf, workspaceId } from "./testing";

const target = { kind: "workspace", id: workspaceId } as const;
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const reasonOf = (effect: Effect.Effect<unknown, { reason: string }>) =>
  run(effect.pipe(Effect.match({ onFailure: ({ reason }) => reason, onSuccess: () => "ok" })));
const gzip = async (bytes: Uint8Array) =>
  new Uint8Array(
    await new Response(
      new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );

const filled = () => {
  const { doc, projectId } = createDocument();
  const roadmapId = createRoadmap(doc, owner, projectId, { name: "基礎", dueDate: "2026-07-01" });
  const labelId = createLabel(doc, owner, { name: "数学", color: "#aabbcc" });
  const taskId = createTask(doc, owner, roadmapId, { title: "読む", labelIds: [labelId] });
  createComment(doc, owner, taskId, { body: "メモ" });
  return { doc, projectId, roadmapId, labelId, taskId };
};

describe("文書の形式", () => {
  test("作成者の文書は、最初のプロジェクトを持つ", () => {
    const { doc } = createDocument();
    expect(isUninitialized(doc)).toBe(false);
    expect(read(doc).projects.map(({ name }) => name)).toEqual(["マイプロジェクト"]);
  });

  test("ファイルに書いて読み戻すと、同じ内容になる", async () => {
    const { doc } = filled();
    const restored = await run(decodeDocument(await run(encodeDocument(doc)), target));
    expect(read(restored)).toEqual(read(doc));
  });

  test("壊れたファイルは、空として扱わず失敗する", async () => {
    const file = await run(encodeDocument(filled().doc));
    expect(await reasonOf(decodeDocument(new Uint8Array(), target))).toBe("broken");
    expect(await reasonOf(decodeDocument(file.slice(0, file.length / 2), target))).toBe("broken");
    expect(await reasonOf(decodeDocument(await gzip(new Uint8Array([9, 9, 9])), target))).toBe(
      "broken",
    );
    expect(await reasonOf(decodeDocument(await run(encodeDocument(new Y.Doc())), target))).toBe(
      "broken",
    );
  });

  test("前提の変更が欠けたファイルは、読めたことにしない", async () => {
    const { doc } = filled();
    const before = Y.encodeStateVector(doc);
    createLabel(doc, owner, { name: "英語", color: "#aabbcc" });
    const partial = await gzip(Y.encodeStateAsUpdate(doc, before));
    expect(await reasonOf(decodeDocument(partial, target))).toBe("broken");
  });

  test("新しい形式と、別の対象の文書は読まない", async () => {
    const { doc } = createDocument();
    expect(() => assertReadable(doc, "workspace", missingId)).toThrow();
    expect(
      await reasonOf(decodeDocument(await run(encodeDocument(doc)), { ...target, id: missingId })),
    ).toBe("mismatch");
    const personal = await run(encodeDocument(createPersonalDocument(workspaceId)));
    expect(await reasonOf(decodeDocument(personal, target))).toBe("mismatch");
    doc.getMap("meta").set("format", DOCUMENT_FORMAT + 1);
    expect(await reasonOf(decodeDocument(await run(encodeDocument(doc)), target))).toBe("newer");
    expect(() => read(doc)).toThrow();
  });

  test("形式に合わない項目は、除いて知らせ、文書には残す", () => {
    const { doc, taskId } = filled();
    editableItems(doc, "tasks").get(taskId)!.set("status", "unknown");
    const content = read(doc);
    expect(content.tasks).toEqual([]);
    expect(content.unreadable).toEqual([{ collection: "tasks", id: taskId }]);
    expect(editableItems(doc, "tasks").has(taskId)).toBe(true);
  });

  test("消えた親やラベルを指す項目と、メンバーでない担当者を補う", () => {
    const { doc, roadmapId, labelId, taskId } = filled();
    editableItems(doc, "labels").delete(labelId);
    editableItems(doc, "tasks").get(taskId)!.set("assigneeId", missingId);
    expect(read(doc).tasks).toMatchObject([{ labelIds: [], assigneeId: null, commentCount: 1 }]);
    editableItems(doc, "roadmaps").delete(roadmapId);
    expect(read(doc)).toMatchObject({ roadmaps: [], tasks: [], comments: [], unreadable: [] });
  });
});

describe("ファイルの統合", () => {
  test("保存先の変更を取り込み、統合した内容を返す", async () => {
    const { doc } = filled();
    const other = replicaOf(doc);
    createLabel(doc, owner, { name: "英語", color: "#aabbcc" });
    createLabel(other, owner, { name: "物理", color: "#aabbcc" });
    const merged = await run(mergeFiles(doc, [await run(encodeDocument(other))], target));
    expect(
      read(doc)
        .labels.map(({ name }) => name)
        .sort(),
    ).toEqual(["数学", "物理", "英語"]);
    expect(read(await run(decodeDocument(merged!, target)))).toEqual(read(doc));
  });

  test("保存先と同じ内容なら書かない。削除だけの違いは書く", async () => {
    const { doc, labelId } = filled();
    const file = await run(encodeDocument(doc));
    expect(await run(mergeFiles(doc, [file], target))).toBeUndefined();
    editableItems(doc, "labels").delete(labelId);
    expect(await run(mergeFiles(doc, [file], target))).toBeDefined();
  });

  test("2つに分かれたファイルをどちらも取り込む", async () => {
    const { doc } = filled();
    const [a, b] = [replicaOf(doc), replicaOf(doc)];
    createLabel(a, owner, { name: "英語", color: "#aabbcc" });
    createLabel(b, owner, { name: "物理", color: "#aabbcc" });
    const files = [await run(encodeDocument(a)), await run(encodeDocument(b))];
    expect(await run(mergeFiles(doc, files, target))).toBeDefined();
    expect(read(doc).labels).toHaveLength(3);
  });

  test("1つでも読めなければ失敗し、手元の文書を変えない", async () => {
    const { doc } = filled();
    const other = replicaOf(doc);
    createLabel(other, owner, { name: "英語", color: "#aabbcc" });
    const before = read(doc);
    const files = [await run(encodeDocument(other)), new Uint8Array([1])];
    expect(await reasonOf(mergeFiles(doc, files, target))).toBe("broken");
    expect(read(doc)).toEqual(before);
  });

  test("変更が前後して届いている間は保存せず、揃えば保存する", async () => {
    const { doc, taskId } = filled();
    const other = replicaOf(doc);
    const updates: Uint8Array[] = [];
    other.on("update", (update) => updates.push(update));
    updateTask(other, owner, taskId, { title: "1" });
    updateTask(other, owner, taskId, { title: "2" });
    const file = await run(encodeDocument(doc));
    Y.applyUpdate(doc, updates[1]!);
    expect(await reasonOf(mergeFiles(doc, [file], target))).toBe("incomplete");
    Y.applyUpdate(doc, updates[0]!);
    expect(await run(mergeFiles(doc, [file], target))).toBeDefined();
    expect(read(doc).tasks[0]?.title).toBe("2");
  });

  test("まだ何も届いていない文書は、保存先に書かない", async () => {
    expect(await reasonOf(mergeFiles(new Y.Doc(), [], target))).toBe("broken");
  });
});
