import { Effect, Schedule } from "effect";
import { z } from "zod";
import {
  DriveConflictError,
  DriveForbiddenError,
  DriveNotFoundError,
  DriveQuotaExceededError,
  DriveRateLimitedError,
  DriveUnauthorizedError,
  DriveUnavailableError,
  DriveUnexpectedError,
  type DriveError,
} from "./errors";

// v3には版を指定した更新（ETagとIf-Match）がないため、v2を使う。
const origin = "https://www.googleapis.com";
const filesUrl = `${origin}/drive/v2/files`;
const uploadUrl = `${origin}/upload/drive/v2/files`;
const fileFields = "id,title,mimeType,etag,createdDate,labels/trashed";
const folderMimeType = "application/vnd.google-apps.folder";

const fileSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  mimeType: z.string(),
  etag: z.string().min(1),
  createdDate: z.string(),
  labels: z.object({ trashed: z.boolean() }),
});
const fileListSchema = z.object({
  items: z.array(fileSchema),
  nextPageToken: z.string().optional(),
});
const errorSchema = z.object({
  error: z.object({ errors: z.array(z.object({ reason: z.string() })).min(1) }),
});

export type DriveFile = {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  /** 保存のたびに変わる値。更新の条件に使う。 */
  readonly version: string;
  readonly createdAt: string;
  /** ゴミ箱にあるか。検索では除かれるが、IDで調べると返る。 */
  readonly trashed: boolean;
};

export type DriveContent = string | Uint8Array<ArrayBuffer>;

/**
 * アクセストークンを返す。refreshがtrueのときは、手元のトークンが拒否されたので新しく取り直す。
 * 取り直せないときはDriveUnauthorizedError、通信の失敗はDriveUnavailableErrorで失敗する。
 */
export type GetAccessToken = (options: {
  readonly refresh: boolean;
}) => Effect.Effect<string, DriveUnauthorizedError | DriveUnavailableError>;

export type DriveClientOptions = {
  readonly getAccessToken: GetAccessToken;
  readonly fetch?: typeof globalThis.fetch;
  /** 1回の通信を待つ上限。大きなファイルの送信も含む。 */
  readonly timeoutMs?: number;
};

const toDriveFile = (file: z.infer<typeof fileSchema>): DriveFile => ({
  id: file.id,
  name: file.title,
  mimeType: file.mimeType,
  version: file.etag,
  createdAt: file.createdDate,
  trashed: file.labels.trashed,
});

// 同じ名前のファイルが複数あっても、どの端末も同じものを先頭に選べる順にする。
export const byCreation = (a: DriveFile, b: DriveFile) =>
  Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : 1);

const quote = (value: string) => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

const fileUrl = (id: string) => `${filesUrl}/${encodeURIComponent(id)}`;

const rateLimitReasons = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "sharingRateLimitExceeded",
  "dailyLimitExceeded",
]);
const quotaReasons = new Set(["storageQuotaExceeded", "quotaExceeded"]);

const toDriveError = (response: Response): Effect.Effect<never, DriveError> =>
  Effect.gen(function* () {
    const { status } = response;
    if (status === 401) return yield* new DriveUnauthorizedError({});
    if (status === 404) return yield* new DriveNotFoundError();
    if (status === 412) return yield* new DriveConflictError();
    if (status === 429) return yield* new DriveRateLimitedError({ status });
    if (status >= 500) return yield* new DriveUnavailableError({ status });
    if (status !== 403) return yield* new DriveUnexpectedError({ status });
    const body = yield* Effect.promise(() => response.json().catch(() => undefined));
    const reason = errorSchema.safeParse(body).data?.error.errors[0]?.reason;
    if (reason && rateLimitReasons.has(reason)) return yield* new DriveRateLimitedError({ status });
    if (reason && quotaReasons.has(reason)) return yield* new DriveQuotaExceededError({ status });
    return yield* new DriveForbiddenError({ reason });
  });

const retryPolicy = { times: 3, schedule: Schedule.jittered(Schedule.exponential("500 millis")) };

const isTemporary = (error: DriveError) =>
  error._tag === "DriveUnavailableError" || error._tag === "DriveRateLimitedError";

// 何度行っても結果が同じ操作に使う。
const retryTemporary = <A>(program: Effect.Effect<A, DriveError>) =>
  Effect.retry(program, { ...retryPolicy, while: isTemporary });

// 作成は、応答だけが失われた場合に二重になるため、受け付けられなかったと分かるときだけやり直す。
const retryRejected = <A>(program: Effect.Effect<A, DriveError>) =>
  Effect.retry(program, {
    ...retryPolicy,
    while: (error: DriveError) => error._tag === "DriveRateLimitedError",
  });

export const createDriveClient = ({
  getAccessToken,
  fetch = (input, init) => globalThis.fetch(input, init),
  timeoutMs = 120_000,
}: DriveClientOptions) => {
  const send = (url: string, init: RequestInit, token: string) =>
    Effect.tryPromise({
      try: (signal) => {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${token}`);
        return fetch(url, {
          ...init,
          headers,
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        });
      },
      catch: (cause) => new DriveUnavailableError({ cause }),
    }).pipe(
      Effect.flatMap((response) =>
        response.ok ? Effect.succeed(response) : toDriveError(response),
      ),
    );

  // 401のときは、1度だけトークンを取り直す。
  const request = (url: string, init: RequestInit = {}): Effect.Effect<Response, DriveError> =>
    getAccessToken({ refresh: false }).pipe(
      Effect.flatMap((token) =>
        send(url, init, token).pipe(
          Effect.catchTag("DriveUnauthorizedError", () =>
            getAccessToken({ refresh: true }).pipe(
              Effect.flatMap((refreshed) => send(url, init, refreshed)),
            ),
          ),
        ),
      ),
    );

  const parse = <S extends z.ZodType>(
    schema: S,
    response: Response,
  ): Effect.Effect<z.output<S>, DriveError> =>
    Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) => new DriveUnavailableError({ cause }),
    }).pipe(
      Effect.flatMap((text) =>
        Effect.try({
          try: () => schema.parse(JSON.parse(text)),
          catch: (cause) => new DriveUnexpectedError({ status: response.status, cause }),
        }),
      ),
    );

  const parseFile = (response: Response) =>
    parse(fileSchema, response).pipe(Effect.map(toDriveFile));

  const jsonRequest = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body),
  });

  // 5MBを超えるファイルも送れるよう、送り先を受け取ってから本体を送る。
  const upload = (url: string, init: RequestInit, content: DriveContent, mimeType: string) =>
    Effect.gen(function* () {
      const headers = new Headers(init.headers);
      headers.set("X-Upload-Content-Type", mimeType);
      const session = yield* request(`${url}?uploadType=resumable&fields=${fileFields}`, {
        ...init,
        headers,
      });
      const location = session.headers.get("Location");
      // トークンを付けて送るため、Google以外の宛先には送らない。
      if (!location || !URL.canParse(location) || new URL(location).origin !== origin) {
        return yield* new DriveUnexpectedError({ status: session.status });
      }
      const response = yield* request(location, {
        method: "PUT",
        headers: { "Content-Type": mimeType },
        body: content,
      });
      return yield* parseFile(response);
    });

  const search = (query: string): Effect.Effect<DriveFile[], DriveError> =>
    Effect.gen(function* () {
      const files: DriveFile[] = [];
      let pageToken: string | undefined;
      do {
        const params = new URLSearchParams({
          q: `${query} and trashed = false`,
          fields: `nextPageToken,items(${fileFields})`,
          maxResults: "1000",
        });
        if (pageToken) params.set("pageToken", pageToken);
        const url = `${filesUrl}?${params.toString()}`;
        const page = yield* retryTemporary(
          request(url).pipe(Effect.flatMap((response) => parse(fileListSchema, response))),
        );
        files.push(...page.items.map(toDriveFile));
        pageToken = page.nextPageToken;
      } while (pageToken);
      return files.sort(byCreation);
    });

  return {
    /** フォルダーの中のファイルを、作成が古い順に返す。 */
    list: (folderId: string) => search(`${quote(folderId)} in parents`),

    /**
     * 名前が一致するファイルを、作成が古い順にすべて返す。
     * Driveは同じ名前のファイルを許すため、複数のことがある。置き場所は問わない。
     */
    findByName: (name: string) =>
      search(`title = ${quote(name)} and mimeType != '${folderMimeType}'`),

    get: (id: string) =>
      retryTemporary(
        request(`${fileUrl(id)}?fields=${fileFields}`).pipe(Effect.flatMap(parseFile)),
      ),

    read: (id: string): Effect.Effect<Uint8Array<ArrayBuffer>, DriveError> =>
      retryTemporary(
        request(`${fileUrl(id)}?alt=media`).pipe(
          Effect.flatMap((response) =>
            Effect.tryPromise({
              try: async () => new Uint8Array(await response.arrayBuffer()),
              catch: (cause) => new DriveUnavailableError({ cause }),
            }),
          ),
        ),
      ),

    create: (input: {
      readonly name: string;
      readonly mimeType: string;
      readonly content: DriveContent;
      readonly folderId?: string;
    }) =>
      retryRejected(
        upload(
          uploadUrl,
          jsonRequest("POST", {
            title: input.name,
            mimeType: input.mimeType,
            ...(input.folderId ? { parents: [{ id: input.folderId }] } : {}),
          }),
          input.content,
          input.mimeType,
        ),
      ),

    /** 渡したファイルの版から変わっていなければ更新する。変わっていればDriveConflictError。 */
    update: (file: Pick<DriveFile, "id" | "mimeType" | "version">, content: DriveContent) =>
      retryTemporary(
        upload(
          `${uploadUrl}/${encodeURIComponent(file.id)}`,
          { method: "PUT", headers: { "If-Match": file.version } },
          content,
          file.mimeType,
        ),
      ),

    /** ゴミ箱へ移す。利用者がDriveから戻せる。 */
    trash: (id: string) =>
      retryTemporary(request(`${fileUrl(id)}/trash`, { method: "POST" }).pipe(Effect.asVoid)),

    /** 同じ名前のフォルダーがあれば最も古いものを返し、なければ作る。 */
    ensureFolder: (name: string) =>
      search(`title = ${quote(name)} and mimeType = '${folderMimeType}'`).pipe(
        Effect.flatMap(([folder]) =>
          folder
            ? Effect.succeed(folder)
            : retryRejected(
                request(
                  `${filesUrl}?fields=${fileFields}`,
                  jsonRequest("POST", { title: name, mimeType: folderMimeType }),
                ).pipe(Effect.flatMap(parseFile)),
              ),
        ),
      ),
  };
};

export type DriveClient = ReturnType<typeof createDriveClient>;
