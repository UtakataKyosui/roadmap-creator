// テスト用の模擬Drive。fetchの代わりに渡す。

type StoredFile = {
  id: string;
  title: string;
  mimeType: string;
  version: number;
  createdDate: string;
  parentId: string;
  trashed: boolean;
  content: Uint8Array<ArrayBuffer>;
};

type UploadSession = { fileId?: string; title: string; mimeType: string; parentId: string };

const host = "https://www.googleapis.com";

const unquote = (value: string) => value.replaceAll(/\\(.)/g, "$1");

export const createFakeDrive = () => {
  const files = new Map<string, StoredFile>();
  const sessions = new Map<string, UploadSession>();
  const requests: Array<{ method: string; path: string; authorization: string | null }> = [];
  const validTokens = new Set(["token-1"]);
  const failures: Array<(method: string, path: string) => Response | undefined> = [];
  let sequence = 0;
  let pageSize = 1000;
  let beforeUpload: (() => void) | undefined;

  const toResource = (file: StoredFile) => ({
    id: file.id,
    title: file.title,
    mimeType: file.mimeType,
    etag: `"${file.version}"`,
    createdDate: file.createdDate,
    labels: { trashed: file.trashed },
  });

  const add = (input: {
    title: string;
    content?: string;
    mimeType?: string;
    parentId?: string;
    createdDate?: string;
  }) => {
    sequence += 1;
    const file: StoredFile = {
      id: `file-${sequence}`,
      title: input.title,
      mimeType: input.mimeType ?? "application/json",
      version: 1,
      createdDate: input.createdDate ?? new Date(Date.UTC(2027, 0, 1) + sequence).toISOString(),
      parentId: input.parentId ?? "root",
      trashed: false,
      content: new TextEncoder().encode(input.content ?? ""),
    };
    files.set(file.id, file);
    return file;
  };

  const matches = (file: StoredFile, query: string) => {
    const title = /title = '((?:\\.|[^'\\])*)'/.exec(query)?.[1];
    const parent = /'((?:\\.|[^'\\])*)' in parents/.exec(query)?.[1];
    const mimeType = /mimeType (!?=) '([^']*)'/.exec(query);
    return (
      !file.trashed &&
      (title === undefined || file.title === unquote(title)) &&
      (parent === undefined || file.parentId === unquote(parent)) &&
      (!mimeType || (file.mimeType === mimeType[2]) === (mimeType[1] === "="))
    );
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const { method } = request;
    const path = url.pathname;
    const authorization = request.headers.get("Authorization");
    requests.push({ method, path, authorization });
    const failure = failures[0]?.(method, path);
    if (failure) {
      failures.shift();
      return failure;
    }
    if (!validTokens.has((authorization ?? "").replace("Bearer ", ""))) {
      return new Response(null, { status: 401 });
    }

    if (path === "/drive/v2/files" && method === "GET") {
      const query = url.searchParams.get("q") ?? "";
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const found = [...files.values()].filter((file) => matches(file, query));
      const next = start + pageSize;
      return Response.json({
        items: found.slice(start, next).map(toResource),
        ...(next < found.length ? { nextPageToken: String(next) } : {}),
      });
    }
    if (path === "/drive/v2/files" && method === "POST") {
      const body = (await request.json()) as { title: string; mimeType: string };
      return Response.json(toResource(add(body)));
    }

    const uploadId = /^\/upload\/drive\/v2\/files(?:\/([^/]+))?$/.exec(path);
    if (uploadId) {
      const sessionId = url.searchParams.get("session");
      if (sessionId === null) {
        const id = uploadId[1];
        const existing = id === undefined ? undefined : files.get(id);
        if (id !== undefined && !existing) return new Response(null, { status: 404 });
        beforeUpload?.();
        const expected = request.headers.get("If-Match");
        if (existing && expected && expected !== `"${existing.version}"`) {
          return new Response(null, { status: 412 });
        }
        const body = existing
          ? undefined
          : ((await request.json()) as {
              title: string;
              mimeType: string;
              parents?: [{ id: string }];
            });
        sequence += 1;
        const newSession = `session-${sequence}`;
        sessions.set(newSession, {
          fileId: id,
          title: body?.title ?? "",
          mimeType: body?.mimeType ?? "",
          parentId: body?.parents?.[0].id ?? "root",
        });
        return new Response(null, {
          headers: { Location: `${host}/upload/drive/v2/files?session=${newSession}` },
        });
      }
      const session = sessions.get(sessionId);
      if (!session) return new Response(null, { status: 404 });
      const file = (session.fileId && files.get(session.fileId)) || add(session);
      file.content = new Uint8Array(await request.arrayBuffer());
      file.version += 1;
      return Response.json(toResource(file));
    }

    const [, id = "", action] = /^\/drive\/v2\/files\/([^/]+)(\/trash)?$/.exec(path) ?? [];
    const file = files.get(decodeURIComponent(id));
    if (!file) return new Response(null, { status: 404 });
    if (action) file.trashed = true;
    return url.searchParams.get("alt") === "media"
      ? new Response(file.content)
      : Response.json(toResource(file));
  };

  return {
    fetch,
    add,
    files,
    requests,
    validTokens,
    text: (id: string) => new TextDecoder().decode(files.get(id)?.content),
    /** 次の通信だけを、渡した応答にする。条件に合わない通信はそのまま通す。 */
    failNext: (respond: (method: string, path: string) => Response | undefined) => {
      failures.push(respond);
    },
    setPageSize: (size: number) => {
      pageSize = size;
    },
    /** 版を比べる直前に1度だけ呼ぶ。別の端末の保存を割り込ませる。 */
    interruptUpload: (run: () => void) => {
      beforeUpload = () => {
        beforeUpload = undefined;
        run();
      };
    },
  };
};
