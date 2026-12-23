import { expect, test, vi } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { unauthorized } from "./errors";
import { readSessionUser } from "./session-user";
import { createTestDb, seedTestDb } from "./testing/test-db";

const actor = async () => devFixtures.userId;

test("ログイン中の利用者を返す", async () => {
  const { db, sqlite } = createTestDb();
  seedTestDb(sqlite);
  expect(await readSessionUser(db, actor)).toMatchObject({ id: devFixtures.userId });
});

test("401は未ログイン（null）になる", async () => {
  const { db } = createTestDb();
  const user = readSessionUser(db, async () => {
    throw unauthorized();
  });
  expect(await user).toBeNull();
});

test("DBエラーの内容は投げず、原因をサーバーのログに残す", async () => {
  const { db, sqlite } = createTestDb();
  sqlite.exec("PRAGMA foreign_keys=OFF; DROP TABLE users;");
  const logger = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const error: unknown = await readSessionUser(db, actor).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    // SSRが書き出しうる値（message、stack、cause）のどこにも内部情報がない。
    expect(error).toMatchObject({ message: "ログイン状態を確認できませんでした" });
    expect(error).not.toHaveProperty("cause");
    const written = `${String(error)}${(error as Error).stack}`;
    for (const detail of ["select", "users", devFixtures.userId])
      expect(written.replaceAll(/^\s+at .*$/gm, "")).not.toContain(detail);
    const cause = logger.mock.calls[0]?.[1] as Error;
    expect(cause.message).toContain("users");
  } finally {
    logger.mockRestore();
  }
});
