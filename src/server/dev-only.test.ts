import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { authUsers, users } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import { resolveActorId } from "./auth";
import { AuthNotConfiguredError, getAuth } from "./better-auth";
import { logMailer } from "./mailer";
import { createTestDb } from "./testing/test-db";

// 開発ビルドに限る動作と、既定の引数（本番と同じ呼び方）のセッション利用を確かめる。
const testDb = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("./database", () => ({
  get database() {
    return testDb.current;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeaders: () => new Headers() }));
vi.mock("./better-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./better-auth")>()),
  getAuth: vi.fn(),
}));

let db: ReturnType<typeof createTestDb>["db"];

beforeEach(() => {
  ({ db } = createTestDb());
  testDb.current = db;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const notConfigured = () =>
  vi.mocked(getAuth).mockImplementation(() => {
    throw new AuthNotConfiguredError();
  });

describe("認証が未設定のとき", () => {
  test("開発ビルドは開発用ユーザーになる", async () => {
    notConfigured();
    vi.stubEnv("DEV", true);
    await expect(resolveActorId()).resolves.toBe(devFixtures.userId);
  });

  test("本番ビルドは401になる", async () => {
    notConfigured();
    vi.stubEnv("DEV", false);
    await expect(resolveActorId()).rejects.toMatchObject({ status: 401 });
  });
});

describe("セッションの利用", () => {
  test("プロフィールがなければ、認証ユーザーと同じIDで復旧する", async () => {
    const id = "0190a000-0000-7000-8000-000000000009";
    const at = new Date("2026-01-01T00:00:00.000Z");
    await db
      .insert(authUsers)
      .values({ id, name: "Taro", email: "taro@example.com", createdAt: at, updatedAt: at });
    vi.mocked(getAuth).mockReturnValue({
      api: { getSession: async () => ({ user: { id } }) },
    } as unknown as ReturnType<typeof getAuth>);

    await expect(resolveActorId()).resolves.toBe(id);
    expect(await db.select().from(users).where(eq(users.id, id))).toMatchObject([
      { name: "Taro", email: "taro@example.com" },
    ]);
  });
});

describe("ログだけのMailer", () => {
  const mail = {
    to: "other@example.com",
    workspaceName: "開発用",
    invitedByName: "開発ユーザー",
    invitePath: "/invitations/secret-token",
  };

  const logged = async (dev: boolean) => {
    vi.stubEnv("DEV", dev);
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    expect(await logMailer.sendInvitation(mail)).toBe(false);
    return JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
  };

  test("開発ビルドは招待URLをログに出す", async () => {
    expect(await logged(true)).toContain(mail.invitePath);
  });

  test("本番ビルドは招待URLも宛先もログに出さない", async () => {
    const output = await logged(false);
    expect(output).not.toContain("secret-token");
    expect(output).not.toContain(mail.to);
  });
});
