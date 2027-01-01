import { Effect } from "effect";
import * as Y from "yjs";
import { assertReadable, DocumentUnreadableError, isIncomplete, type DocumentKind } from "./format";

// ファイルの中身は、Yjsの状態全体をgzipで圧縮したもの。

type Bytes = Uint8Array<ArrayBuffer>;
type Target = { readonly kind: DocumentKind; readonly id: string };

const transform = async (bytes: Bytes, stream: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

const unreadable = (cause: unknown) =>
  cause instanceof DocumentUnreadableError
    ? cause
    : new DocumentUnreadableError({ reason: "broken", cause });

export const encodeDocument = (doc: Y.Doc): Effect.Effect<Bytes> =>
  Effect.promise(() =>
    transform(new Uint8Array(Y.encodeStateAsUpdate(doc)), new CompressionStream("gzip")),
  );

/** ファイルを新しい文書として読む。壊れている、新しい形式、別の対象のいずれかなら失敗する。 */
export const decodeDocument = (
  content: Bytes,
  target: Target,
): Effect.Effect<Y.Doc, DocumentUnreadableError> =>
  Effect.tryPromise({
    try: async () => {
      const state = await transform(content, new DecompressionStream("gzip"));
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state);
      if (isIncomplete(doc)) throw new DocumentUnreadableError({ reason: "broken" });
      assertReadable(doc, target.kind, target.id);
      return doc;
    },
    catch: unreadable,
  });

/**
 * 保存先のファイルを手元の文書に統合し、先頭のファイルに書く内容を返す。書く必要がなければundefined。
 * 1つでも読めなければ失敗し、手元の文書は変えない。
 */
export const mergeFiles = (
  doc: Y.Doc,
  contents: ReadonlyArray<Bytes>,
  target: Target,
): Effect.Effect<Bytes | undefined, DocumentUnreadableError> =>
  Effect.gen(function* () {
    const remotes = yield* Effect.forEach(contents, (content) => decodeDocument(content, target));
    for (const remote of remotes) Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote));
    if (isIncomplete(doc)) {
      return yield* Effect.fail(new DocumentUnreadableError({ reason: "incomplete" }));
    }
    // 手元も保存先も空のときに、空の文書を書かない。
    yield* Effect.try({
      try: () => assertReadable(doc, target.kind, target.id),
      catch: unreadable,
    });
    const [first] = remotes;
    if (first && Y.equalSnapshots(Y.snapshot(first), Y.snapshot(doc))) return undefined;
    return yield* encodeDocument(doc);
  });
