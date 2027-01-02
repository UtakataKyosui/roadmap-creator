import { testUtils } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { authAccounts, authUsers, authVerifications, driveConnections } from "../../db/schema";
import { type Auth, type AuthConfig, createAuth } from "./better-auth";
import {
  createDriveAccessToken,
  deleteDriveConnection,
  finishDriveConnection,
  getDriveConnection,
  startDriveConnection,
} from "./drive-connection";
import { createTestDb, otherUserId, seedTestDb } from "./testing/test-db";

const { userId } = devFixtures;
const config: AuthConfig = {
  baseURL: "http://localhost:3000",
  secret: "test-secret-test-secret-test-secret",
  google: { clientId: "client-id", clientSecret: "client-secret" },
};
const scope = "openid https://www.googleapis.com/auth/drive.file";
const returnTo = "/my-tasks?sort=priority";

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];
let auth: Auth;
let login: (id: string) => Promise<string>;
let cookie: string;

// Googleのトークンの窓口の代わり。届いた要求を記録する。
let google: () => Response | Promise<Response>;
let requests: URLSearchParams[];

const idToken = (claims: object = {}) =>
  `h.${Buffer.from(JSON.stringify({ aud: "client-id", sub: `google-${userId}`, ...claims })).toString("base64url")}.s`;
const granted = (body: object = {}) =>
  Response.json({
    access_token: "first-access-token",
    expires_in: 3599,
    refresh_token: "long-lived-token",
    scope,
    id_token: idToken(),
    ...body,
  });
const rejected = () => Response.json({ error: "invalid_grant" }, { status: 400 });

beforeEach(async () => {
  ({ db, sqlite } = createTestDb());
  seedTestDb(sqlite);
  const now = new Date();
  for (const id of [userId, otherUserId]) {
    await db.insert(authUsers).values({
      id,
      name: "利用者",
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(authAccounts).values({
      id,
      userId: id,
      providerId: "google",
      accountId: `google-${id}`,
      createdAt: now,
      updatedAt: now,
    });
  }
  auth = createAuth(db, config, [testUtils()]);
  const context = (await auth.$context) as unknown as {
    test: { login: (o: { userId: string }) => Promise<{ headers: Headers }> };
  };
  login = async (id) => (await context.test.login({ userId: id })).headers.get("cookie")!;
  cookie = await login(userId);

  requests = [];
  google = () => granted();
  vi.stubGlobal("fetch", async (url: string, init: { body: URLSearchParams }) => {
    expect(url).toBe("https://oauth2.googleapis.com/token");
    requests.push(init.body);
    return google();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const start = async (headers: Record<string, string> = { cookie }, target = returnTo) => {
  const response = await startDriveConnection(
    db,
    auth,
    config,
    new Request(`${config.baseURL}/drive/connect`, {
      method: "POST",
      headers,
      body: new URLSearchParams({ returnTo: target }),
    }),
  );
  expect(response.status).toBe(303);
  return response.headers.get("location")!;
};

const finish = async (
  query: Record<string, string>,
  headers: Record<string, string> = { cookie },
) => {
  const response = await finishDriveConnection(
    db,
    auth,
    config,
    new Request(`${config.baseURL}/drive/callback?${new URLSearchParams(query)}`, { headers }),
  );
  return response.headers.get("location")!;
};

const stateOf = (location: string) => new URL(location).searchParams.get("state")!;
const connect = async () => finish({ code: "code", state: stateOf(await start()) });
const status = async (id: string = userId) => (await getDriveConnection(db, id)).status;
const accessToken = () => createDriveAccessToken(db, () => config, userId);
const result = (name: string) => `/my-tasks?sort=priority&drive=${name}`;

describe("連携の開始", () => {
  test("drive.fileだけを求め、ログイン中のアカウントを指定する", async () => {
    const url = new URL(await start());
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "client-id",
      redirect_uri: "http://localhost:3000/drive/callback",
      scope,
      access_type: "offline",
      prompt: "consent",
      code_challenge_method: "S256",
      login_hint: `google-${userId}`,
    });
    expect(url.searchParams.has("include_granted_scopes")).toBe(false);
  });

  test("未ログインならログイン画面へ送る", async () => {
    expect(await start({})).toBe(`/login?redirect=${encodeURIComponent(returnTo)}`);
    expect(await db.select().from(authVerifications)).toEqual([]);
  });
});

describe("連携の完了", () => {
  test("始めた画面へ戻り、トークンを平文で残さない", async () => {
    const location = await start();
    expect(await finish({ code: "code", state: stateOf(location) })).toBe(result("connected"));
    expect(await status()).toBe("connected");
    expect(await status(otherUserId)).toBe("disconnected");

    const [exchange] = requests;
    expect(Object.fromEntries(exchange!)).toMatchObject({
      grant_type: "authorization_code",
      code: "code",
      redirect_uri: "http://localhost:3000/drive/callback",
    });
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(exchange!.get("code_verifier")!),
    );
    expect(Buffer.from(digest).toString("base64url")).toBe(
      new URL(location).searchParams.get("code_challenge"),
    );
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    const dump = JSON.stringify(
      tables.map(({ name }) => sqlite.prepare(`SELECT * FROM "${name as string}"`).all()),
    );
    expect(dump).toContain(userId);
    expect(dump).not.toContain("long-lived-token");
    expect(dump).not.toContain("first-access-token");
  });

  test("同じstateは二度使えない", async () => {
    const state = stateOf(await start());
    await finish({ code: "code", state });
    expect(await finish({ code: "code", state })).toBe("/?drive=expired");
    expect(requests).toHaveLength(1);
  });

  test("別の利用者、別のセッション、未ログイン、でたらめなstateを拒否する", async () => {
    for (const other of [await login(otherUserId), await login(userId), ""]) {
      const state = stateOf(await start());
      expect(await finish({ code: "code", state }, { cookie: other })).toBe("/?drive=expired");
    }
    expect(await finish({ code: "code", state: "x" })).toBe("/?drive=expired");
    expect(await finish({ code: "code" })).toBe("/?drive=expired");
    expect(requests).toEqual([]);
    expect(await status()).toBe("disconnected");
  });

  test("10分を過ぎたstateを拒否する", async () => {
    const state = stateOf(await start());
    await db.update(authVerifications).set({ expiresAt: new Date(Date.now() - 1) });
    expect(await finish({ code: "code", state })).toBe("/?drive=expired");
  });

  test.each([
    [
      "別のGoogleアカウント",
      () => granted({ id_token: idToken({ sub: "google-x" }) }),
      "wrong_account",
    ],
    [
      "別のアプリ宛てのIDトークン",
      () => granted({ id_token: idToken({ aud: "x" }) }),
      "wrong_account",
    ],
    ["読めないIDトークン", () => granted({ id_token: "x" }), "wrong_account"],
    ["Driveの権限を外した", () => granted({ scope: "openid" }), "permission_missing"],
    ["使えない認可コード", rejected, "expired"],
    ["更新トークンがない", () => granted({ refresh_token: undefined }), "failed"],
    ["Googleの障害", () => new Response("x", { status: 500 }), "failed"],
    ["通信断", () => Promise.reject(new TypeError("offline")), "failed"],
  ])("%s: 連携を成立させない", async (_name, response, expected) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    google = response;
    expect(await connect()).toBe(result(expected));
    expect(await status()).toBe("disconnected");
  });

  test("許可しなければ、理由を付けて戻す", async () => {
    const denied = { error: "access_denied", state: stateOf(await start()) };
    expect(await finish(denied)).toBe(result("denied"));
    const failed = { error: "server_error", state: stateOf(await start()) };
    expect(await finish(failed)).toBe(result("failed"));
    expect(requests).toEqual([]);
  });

  test("外部への戻り先は使わない", async () => {
    const state = stateOf(await start({ cookie }, "https://evil.example/"));
    expect(await finish({ code: "code", state })).toBe("/?drive=connected");
  });

  test("連携済みで失敗しても、今の連携を保つ", async () => {
    await connect();
    google = () => granted({ scope: "openid", refresh_token: "other" });
    await connect();
    google = () => Response.json({ access_token: "short", expires_in: 3599 });
    await accessToken();
    expect(requests.at(-1)!.get("refresh_token")).toBe("long-lived-token");
  });
});

describe("短期のトークン", () => {
  beforeEach(async () => {
    await connect();
    requests = [];
    google = () => Response.json({ access_token: "short", expires_in: 3599, scope });
  });

  test("短期のトークンと有効期限だけを返す", async () => {
    expect(await accessToken()).toEqual({ userId, accessToken: "short", expiresIn: 3599 });
    expect(Object.fromEntries(requests[0]!)).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "long-lived-token",
    });
  });

  test("ログインし直しても、連携を保つ", async () => {
    await auth.api.signOut({ headers: new Headers({ cookie }) });
    cookie = await login(userId);
    expect(await accessToken()).toMatchObject({ accessToken: "short" });
  });

  test("許可が取り消されていれば再連携を求め、連携し直せば戻る", async () => {
    google = rejected;
    await expect(accessToken()).rejects.toMatchObject({ status: 409, code: "drive_not_connected" });
    expect(await status()).toBe("reconnect_required");
    requests = [];
    await expect(accessToken()).rejects.toMatchObject({ status: 409 });
    expect(requests).toEqual([]);
    google = () => granted();
    await connect();
    expect(await status()).toBe("connected");
  });

  test("拒否を待つ間に連携し直していれば、新しい連携を消さない", async () => {
    google = async () => {
      google = () => granted({ refresh_token: "newer" });
      await connect();
      return rejected();
    };
    await expect(accessToken()).rejects.toMatchObject({ status: 409 });
    expect(await status()).toBe("connected");
  });

  test("待つ間に連携を解除されたら、トークンを返さない", async () => {
    google = async () => {
      await deleteDriveConnection(db, userId);
      return Response.json({ access_token: "short", expires_in: 3599, scope });
    };
    await expect(accessToken()).rejects.toMatchObject({ status: 409, code: "drive_not_connected" });
  });

  test("待つ間に連携し直していれば、トークンを返し、新しい許可を残す", async () => {
    google = async () => {
      google = () => granted({ refresh_token: "newer" });
      await connect();
      return Response.json({ access_token: "short", expires_in: 3599, scope });
    };
    expect(await accessToken()).toMatchObject({ accessToken: "short" });
    google = () => Response.json({ access_token: "next", expires_in: 3599, scope });
    await accessToken();
    expect(requests.at(-1)!.get("refresh_token")).toBe("newer");
  });

  test.each([
    ["通信断", () => Promise.reject(new TypeError("offline"))],
    ["Googleの障害", () => new Response("x", { status: 503 })],
    ["設定の誤り", () => Response.json({ error: "invalid_client" }, { status: 401 })],
  ])("%s: 連携を保ち、再試行できる失敗を返す", async (_name, response) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    google = response;
    await expect(accessToken()).rejects.toMatchObject({ status: 503, code: "drive_unavailable" });
    expect(await status()).toBe("connected");
    expect(JSON.stringify(log.mock.calls)).not.toContain("long-lived-token");
  });

  test("秘密鍵を替えて読めなくなったら、再連携を求める", async () => {
    const rotated = { ...config, secret: "other-secret-other-secret-other-secret" };
    await expect(createDriveAccessToken(db, () => rotated, userId)).rejects.toMatchObject({
      status: 409,
    });
    expect(await status()).toBe("reconnect_required");
  });
});

describe("解除", () => {
  test("許可を消し、以後は使わない。未連携でも成功する", async () => {
    await connect();
    requests = [];
    await deleteDriveConnection(db, userId);
    await deleteDriveConnection(db, userId);
    expect(
      await db.select().from(driveConnections).where(eq(driveConnections.userId, userId)),
    ).toEqual([]);
    await expect(accessToken()).rejects.toMatchObject({ status: 409 });
    expect(requests).toEqual([]);
  });
});
