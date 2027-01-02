import { Effect, Schedule } from "effect";
import { byCreation, type DriveClient, type DriveContent, type DriveFile } from "./client";
import type { DriveError } from "./errors";

export type SyncFileOptions<E> = {
  readonly client: Pick<DriveClient, "findByName" | "get" | "read" | "create" | "update">;
  /** Driveの中で重ならない名前。 */
  readonly name: string;
  /**
   * 前に保存したファイル。検索に出ないとき（作った直後、名前の変更）はIDで確かめ、
   * 同じ名前のファイルがほかにあっても統合の対象に加える。
   */
  readonly knownId?: string;
  readonly mimeType: string;
  /** 作るときに置くフォルダー。新しく作る場合だけ実行する。 */
  readonly folder?: Effect.Effect<Pick<DriveFile, "id">, DriveError>;
  /**
   * Driveの内容を手元に統合し、先頭のファイルに書く内容を返す。書く必要がなければundefinedを返す。
   * 競合すると繰り返し呼ばれるため、同じ内容を何度統合しても結果が変わらないこと。
   * ファイルがまだないときは空の配列を受け取る。読めない内容なら失敗させると、何も書かない。
   */
  readonly merge: (
    contents: ReadonlyArray<Uint8Array<ArrayBuffer>>,
  ) => Effect.Effect<DriveContent | undefined, E>;
};

/**
 * 1つの文書をDriveと同期する。読んで統合してから書き、途中で別の保存があればやり直す。
 * 同時に作られて同じ名前のファイルが複数あるときは、すべてを統合し、最も古いものに書く。
 */
export const syncFile = <E>({
  client,
  name,
  knownId,
  mimeType,
  folder,
  merge,
}: SyncFileOptions<E>): Effect.Effect<DriveFile | undefined, DriveError | E> =>
  Effect.gen(function* () {
    let files: ReadonlyArray<DriveFile> = yield* client.findByName(name);
    if (knownId !== undefined && !files.some(({ id }) => id === knownId)) {
      const known = yield* client.get(knownId).pipe(
        Effect.map((file) => (file.trashed ? [] : [file])),
        Effect.catchTag("DriveNotFoundError", () => Effect.succeed([])),
      );
      files = [...files, ...known].sort(byCreation);
    }
    // 版を先に得てから読む。間に保存があれば、更新が競合になってやり直せる。
    const contents = yield* Effect.forEach(files, (file) => client.read(file.id));
    const content = yield* merge(contents);
    const [file] = files;
    if (content === undefined) return file;
    if (file) return yield* client.update(file, content);
    const folderId = folder && (yield* folder).id;
    return yield* client.create({ name, mimeType, content, folderId });
  }).pipe(
    Effect.retry({
      times: 5,
      schedule: Schedule.jittered(Schedule.exponential("200 millis")),
      while: (error: DriveError | E) =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "DriveConflictError",
    }),
  );
