import { beforeEach, describe, expect, test } from "vite-plus/test";
import { users } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import { updateMe } from "./profile";
import { createTestDb, otherUserId, seedTestDb } from "./testing/test-db";

const { userId } = devFixtures;
let db: ReturnType<typeof createTestDb>["db"];

beforeEach(() => {
  const testDb = createTestDb();
  seedTestDb(testDb.sqlite);
  db = testDb.db;
});

const names = async () =>
  Object.fromEntries((await db.select().from(users)).map((user) => [user.id, user.name]));

describe("表示名の変更", () => {
  test("前後の空白を除いて保存し、他の利用者は変えない", async () => {
    const updated = await updateMe(db, userId, { name: "\u3000 山田 花子 \n" });
    expect(updated.name).toBe("山田 花子");
    expect(await names()).toEqual({ [userId]: "山田 花子", [otherUserId]: "他のユーザー" });
  });

  test("本文でidを指定しても、自分のプロフィールだけを変える", async () => {
    await updateMe(db, userId, { id: otherUserId, name: "自分の名前" });
    expect(await names()).toEqual({ [userId]: "自分の名前", [otherUserId]: "他のユーザー" });
  });

  test("長さは空白を除いて数える", async () => {
    const longest = "あ".repeat(100);
    await expect(updateMe(db, userId, { name: ` ${longest} ` })).resolves.toMatchObject({
      name: longest,
    });
    await expect(updateMe(db, userId, { name: `${longest}あ` })).rejects.toMatchObject({
      status: 422,
    });
  });

  test.each([{ name: "" }, { name: " \u3000\t" }, { name: 1 }, {}, null])(
    "%j は422にして変更しない",
    async (body) => {
      await expect(updateMe(db, userId, body)).rejects.toMatchObject({ status: 422 });
      expect((await names())[userId]).toBe("開発ユーザー");
    },
  );
});
