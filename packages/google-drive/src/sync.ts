import { Effect, Schedule } from "effect";
import type { DriveClient, DriveContent, DriveFile } from "./client";
import type { DriveError } from "./errors";

export type SyncFileOptions<E> = {
  readonly client: Pick<DriveClient, "findByName" | "read" | "create" | "update">;
  /** Driveの中で重ならない名前。 */
  readonly name: string;
  readonly mimeType: string;
  readonly folderId?: string;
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
  mimeType,
  folderId,
  merge,
}: SyncFileOptions<E>): Effect.Effect<DriveFile | undefined, DriveError | E> =>
  Effect.gen(function* () {
    const files = yield* client.findByName(name);
    // 版を先に得てから読む。間に保存があれば、更新が競合になってやり直せる。
    const contents = yield* Effect.forEach(files, (file) => client.read(file.id));
    const content = yield* merge(contents);
    const [file] = files;
    if (content === undefined) return file;
    return yield* file
      ? client.update(file, content)
      : client.create({ name, mimeType, content, folderId });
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
