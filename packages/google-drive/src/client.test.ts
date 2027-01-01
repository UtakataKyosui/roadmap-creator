import { Effect, Result } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createDriveClient, type GetAccessToken } from "./client";
import { DriveUnauthorizedError, type DriveError } from "./errors";
import { createFakeDrive } from "./testing";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// 再試行の待ち時間を進めながら、成功か失敗の結果を得る。
const settle = async <A>(program: Effect.Effect<A, DriveError>) => {
  const promise = Effect.runPromise(Effect.result(program));
  await vi.runAllTimersAsync();
  return promise;
};
const run = async <A>(program: Effect.Effect<A, DriveError>) =>
  Result.getOrThrow(await settle(program));
const failure = async <A>(program: Effect.Effect<A, DriveError>) => {
  const result = await settle(program);
  return Result.isFailure(result) ? result.failure : undefined;
};

const setup = (getAccessToken: GetAccessToken = () => Effect.succeed("token-1")) => {
  const drive = createFakeDrive();
  return { drive, client: createDriveClient({ getAccessToken, fetch: drive.fetch }) };
};
const reason = (value: string) =>
  Response.json({ error: { errors: [{ reason: value }] } }, { status: 403 });

describe("ファイルの操作", () => {
  it("作成、読み込み、更新、ゴミ箱への移動ができる", async () => {
    const { drive, client } = setup();
    const created = await run(
      client.create({ name: "a.json", mimeType: "application/json", content: "1つ目" }),
    );
    expect(new TextDecoder().decode(await run(client.read(created.id)))).toBe("1つ目");

    const updated = await run(client.update(created, new Uint8Array([0, 255])));
    expect(updated.version).not.toBe(created.version);
    expect(await run(client.read(created.id))).toEqual(new Uint8Array([0, 255]));
    expect(await run(client.get(created.id))).toEqual(updated);

    await run(client.trash(created.id));
    expect(await run(client.findByName("a.json"))).toEqual([]);
    expect(drive.files.get(created.id)?.trashed).toBe(true);
  });

  it("古い版では更新せず、競合として返す", async () => {
    const { drive, client } = setup();
    const created = await run(
      client.create({ name: "a", mimeType: "text/plain", content: "最初" }),
    );
    await run(client.update(created, "先の保存"));
    expect((await failure(client.update(created, "後の保存")))?._tag).toBe("DriveConflictError");
    expect(drive.text(created.id)).toBe("先の保存");
  });

  it("引用符と逆斜線を含む名前を、別の条件として扱わない", async () => {
    const { client } = setup();
    const name = "it's \\ ' or title = 'x";
    const file = await run(client.create({ name, mimeType: "text/plain", content: "" }));
    await run(client.create({ name: "x", mimeType: "text/plain", content: "" }));
    expect(await run(client.findByName(name))).toEqual([file]);
  });

  it("複数ページの結果を、作成が古い順に返す", async () => {
    const { drive, client } = setup();
    drive.setPageSize(1);
    drive.add({ title: "a", createdDate: "2027-01-03T00:00:00.000Z" });
    drive.add({ title: "a", createdDate: "2027-01-01T00:00:00.000Z" });
    drive.add({ title: "a", createdDate: "2027-01-02T00:00:00.000Z" });
    const files = await run(client.findByName("a"));
    expect(files.map(({ id }) => id)).toEqual(["file-2", "file-3", "file-1"]);
  });

  it("フォルダーは1度だけ作り、中のファイルだけを一覧に出す", async () => {
    const { client } = setup();
    const folder = await run(client.ensureFolder("Roadmapper"));
    expect(await run(client.ensureFolder("Roadmapper"))).toEqual(folder);
    const inside = await run(
      client.create({ name: "中", mimeType: "text/plain", content: "", folderId: folder.id }),
    );
    await run(client.create({ name: "外", mimeType: "text/plain", content: "" }));
    expect(await run(client.list(folder.id))).toEqual([inside]);
  });
});

describe("アクセストークン", () => {
  it("拒否されたら1度だけ取り直して続ける", async () => {
    const getAccessToken = vi.fn<GetAccessToken>(({ refresh }) =>
      Effect.succeed(refresh ? "token-2" : "token-1"),
    );
    const { drive, client } = setup(getAccessToken);
    drive.add({ title: "a" });
    drive.validTokens.clear();
    drive.validTokens.add("token-2");
    expect(await run(client.findByName("a"))).toHaveLength(1);
    expect(getAccessToken.mock.calls).toEqual([[{ refresh: false }], [{ refresh: true }]]);
  });

  it("取り直しても拒否されたら、繰り返さずに失敗する", async () => {
    const { drive, client } = setup();
    drive.validTokens.clear();
    expect((await failure(client.findByName("a")))?._tag).toBe("DriveUnauthorizedError");
    expect(drive.requests).toHaveLength(2);
  });

  it("取得できなければ、Driveを呼ばずに失敗する", async () => {
    const { drive, client } = setup(() => Effect.fail(new DriveUnauthorizedError({})));
    expect((await failure(client.findByName("a")))?._tag).toBe("DriveUnauthorizedError");
    expect(drive.requests).toHaveLength(0);
  });

  it("送り先がGoogle以外なら、トークンも内容も送らない", async () => {
    const { drive, client } = setup();
    drive.failNext(() => new Response(null, { headers: { Location: "https://evil.example/" } }));
    const error = await failure(client.create({ name: "a", mimeType: "text/plain", content: "" }));
    expect(error?._tag).toBe("DriveUnexpectedError");
    expect(drive.requests).toHaveLength(1);
  });
});

describe("失敗の扱い", () => {
  it.each([
    [new Response(null, { status: 503 })],
    [new Response(null, { status: 429 })],
    [reason("userRateLimitExceeded")],
  ])("一時的な失敗は間隔を空けてやり直す", async (response) => {
    const { drive, client } = setup();
    drive.add({ title: "a" });
    drive.failNext(() => response);
    expect(await run(client.findByName("a"))).toHaveLength(1);
    expect(drive.requests).toHaveLength(2);
  });

  it("通信の失敗が続けば、回数を決めて止める", async () => {
    const fetch = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const client = createDriveClient({ getAccessToken: () => Effect.succeed("t"), fetch });
    expect((await failure(client.findByName("a")))?._tag).toBe("DriveUnavailableError");
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("作成は、できたか分からない失敗ではやり直さない", async () => {
    const { drive, client } = setup();
    drive.failNext(() => new Response(null, { status: 503 }));
    const error = await failure(client.create({ name: "a", mimeType: "text/plain", content: "" }));
    expect(error?._tag).toBe("DriveUnavailableError");
    expect(drive.requests).toHaveLength(1);
  });

  it.each([
    ["storageQuotaExceeded", "DriveQuotaExceededError"],
    ["insufficientPermissions", "DriveForbiddenError"],
  ])("403の理由 %s を %s にし、やり直さない", async (value, tag) => {
    const { drive, client } = setup();
    drive.failNext(() => reason(value));
    expect((await failure(client.findByName("a")))?._tag).toBe(tag);
    expect(drive.requests).toHaveLength(1);
  });

  it("ないファイルと、読めない応答を区別する", async () => {
    const { drive, client } = setup();
    expect((await failure(client.read("none")))?._tag).toBe("DriveNotFoundError");
    drive.failNext(() => new Response("<html>"));
    expect((await failure(client.findByName("a")))?._tag).toBe("DriveUnexpectedError");
  });
});
