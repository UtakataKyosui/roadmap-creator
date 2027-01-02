import { Data, Effect, Result } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createDriveClient } from "./client";
import { syncFile } from "./sync";
import { createFakeDrive } from "./testing";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

class BrokenContentError extends Data.TaggedError("BrokenContentError") {}

const encode = (items: Iterable<string>) => JSON.stringify([...items].sort());

// 項目の集合を持つ端末。統合は和集合なので、順番や回数で結果が変わらない。
const createDevice = (drive: ReturnType<typeof createFakeDrive>, ...initial: string[]) => {
  const items = new Set(initial);
  const client = createDriveClient({
    getAccessToken: () => Effect.succeed("token-1"),
    fetch: drive.fetch,
  });
  const sync = async () => {
    const promise = Effect.runPromise(
      Effect.result(
        syncFile({
          client,
          name: "w1.json",
          mimeType: "application/json",
          merge: (contents) =>
            Effect.try({
              try: () => {
                const remotes = contents.map((content) => new TextDecoder().decode(content));
                for (const remote of remotes) {
                  for (const item of JSON.parse(remote) as string[]) items.add(item);
                }
                const merged = encode(items);
                return merged === remotes[0] ? undefined : merged;
              },
              catch: () => new BrokenContentError(),
            }),
        }),
      ),
    );
    await vi.runAllTimersAsync();
    return promise;
  };
  return { items, sync };
};
const uploads = (drive: ReturnType<typeof createFakeDrive>) =>
  drive.requests.filter(({ path }) => path.startsWith("/upload/")).length;

describe("syncFile", () => {
  it("なければ作り、別の端末で読める", async () => {
    const drive = createFakeDrive();
    await createDevice(drive, "a").sync();
    const other = createDevice(drive);
    await other.sync();
    expect([...other.items]).toEqual(["a"]);
    expect(drive.files.size).toBe(1);
  });

  it("変更がなければ書かない", async () => {
    const drive = createFakeDrive();
    const device = createDevice(drive, "a");
    await device.sync();
    const before = uploads(drive);
    await device.sync();
    expect(uploads(drive)).toBe(before);
  });

  it("読んだ後に別の端末が保存しても、両方の変更を残す", async () => {
    const drive = createFakeDrive();
    const file = drive.add({ title: "w1.json", content: encode(["a"]) });
    const device = createDevice(drive, "b");
    drive.interruptUpload(() => {
      file.content = new TextEncoder().encode(encode(["a", "c"]));
      file.version += 1;
    });
    expect(Result.isSuccess(await device.sync())).toBe(true);
    expect(drive.text(file.id)).toBe(encode(["a", "b", "c"]));
  });

  it("2台が同時に初めて保存しても、次の同期で揃う", async () => {
    const drive = createFakeDrive();
    const a = createDevice(drive, "a");
    const b = createDevice(drive, "b");
    await Promise.all([a.sync(), b.sync()]);
    expect(drive.files.size).toBe(2);
    await a.sync();
    await b.sync();
    expect(a.items).toEqual(b.items);
    expect(drive.text("file-3")).toBe(encode(["a", "b"]));
    expect(drive.files.size).toBe(2);
  });

  it("上書きされても、変更を持つ端末が次の同期で戻す", async () => {
    const drive = createFakeDrive();
    const device = createDevice(drive, "a");
    await device.sync();
    const [file] = drive.files.values();
    file!.content = new TextEncoder().encode(encode(["b"]));
    await device.sync();
    expect(drive.text(file!.id)).toBe(encode(["a", "b"]));
  });

  it("読めない内容なら、失敗を返して上書きしない", async () => {
    const drive = createFakeDrive();
    const file = drive.add({ title: "w1.json", content: "壊れた内容" });
    const result = await createDevice(drive, "a").sync();
    expect(Result.isFailure(result) && result.failure._tag).toBe("BrokenContentError");
    expect(drive.text(file.id)).toBe("壊れた内容");
    expect(uploads(drive)).toBe(0);
  });

  describe("前に保存したファイル", () => {
    const run = (drive: ReturnType<typeof createFakeDrive>, knownId: string) => {
      const client = createDriveClient({
        getAccessToken: () => Effect.succeed("token-1"),
        fetch: drive.fetch,
      });
      return Effect.runPromise(
        syncFile({
          client,
          name: "w1.json",
          knownId,
          mimeType: "application/json",
          merge: (contents) => {
            const items = new Set(
              contents.flatMap((content) => JSON.parse(new TextDecoder().decode(content))),
            );
            return Effect.succeed(encode(items as Set<string>));
          },
        }),
      );
    };
    const json = (title: string, ...items: string[]) => ({ title, content: encode(items) });

    it("改名されていれば、同じ名前の別のファイルと両方を統合し、最も古いものに書く", async () => {
      const drive = createFakeDrive();
      const known = drive.add(json("改名後", "a"));
      const duplicate = drive.add(json("w1.json", "b"));
      expect((await run(drive, known.id))?.id).toBe(known.id);
      expect(drive.text(known.id)).toBe(encode(["a", "b"]));
      expect(drive.text(duplicate.id)).toBe(encode(["b"]));
    });

    it("同じ名前の別のファイルのほうが古ければ、そちらに書く", async () => {
      const drive = createFakeDrive();
      const duplicate = drive.add(json("w1.json", "b"));
      const known = drive.add(json("改名後", "a"));
      expect((await run(drive, known.id))?.id).toBe(duplicate.id);
      expect(drive.text(duplicate.id)).toBe(encode(["a", "b"]));
    });

    it.each(["ゴミ箱", "削除済み"])("%sなら、対象に加えない", async (state) => {
      const drive = createFakeDrive();
      const known = drive.add(json("改名後", "a"));
      const duplicate = drive.add(json("w1.json", "b"));
      if (state === "ゴミ箱") known.trashed = true;
      else drive.files.delete(known.id);
      expect((await run(drive, known.id))?.id).toBe(duplicate.id);
      expect(drive.text(duplicate.id)).toBe(encode(["b"]));
    });

    it("検索に出れば、IDで確かめ直さない", async () => {
      const drive = createFakeDrive();
      const known = drive.add(json("w1.json", "a"));
      await run(drive, known.id);
      // 内容の読み込みだけ。
      const path = `/drive/v2/files/${known.id}`;
      expect(drive.requests.filter((request) => request.path === path)).toHaveLength(1);
    });
  });
});
