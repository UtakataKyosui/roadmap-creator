import { testUtils } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { describe, expect, it, test, vi } from "vite-plus/test";
import { authAccounts, authSessions, authUsers, users } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import { createAuth } from "./better-auth";
import { ensureAuthProfile } from "./auth-profile";
import { isUuid } from "./ids";
import { updateMe } from "./profile";
import { createTestDb } from "./testing/test-db";

const setup = (db = createTestDb().db) => {
  const auth = createAuth(db, {
    baseURL: "http://localhost:3000",
    secret: "test-secret-test-secret-test-secret",
    google: { clientId: "id", clientSecret: "secret" },
  });
  return { db, auth };
};

const googleUser = (email: string, name = "Taro") => ({
  user: { email, name, emailVerified: true, image: "https://example.com/a.png" },
  account: { providerId: "google", accountId: `google-${email}`, scope: "openid" },
});

const createGoogleUser = async (auth: ReturnType<typeof createAuth>, email: string) => {
  const { internalAdapter } = await auth.$context;
  const { user, account } = googleUser(email);
  return internalAdapter.createOAuthUser(user, account);
};

// Googleのトークン交換だけを差し替え、コールバックから先は実際の処理を通す。遷移先を返す。
const googleCallback = async (
  auth: ReturnType<typeof createAuth>,
  claims: object = {},
  headers: Record<string, string> = {},
) => {
  const segment = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const idToken = `${segment({ alg: "RS256" })}.${segment({
    sub: "google-1",
    email: "taro@example.com",
    email_verified: true,
    name: "Taro",
    ...claims,
  })}.signature`;
  vi.stubGlobal("fetch", async () =>
    Response.json({
      access_token: "google-access-token",
      token_type: "Bearer",
      id_token: idToken,
    }),
  );
  try {
    const start = await auth.api.signInSocial({
      body: { provider: "google", callbackURL: "/" },
      asResponse: true,
    });
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;
    const cookie = start.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const callback = await auth.handler(
      new Request(`http://localhost:3000/api/auth/callback/google?code=code&state=${state}`, {
        headers: { ...headers, cookie },
      }),
    );
    return callback.headers.get("location");
  } finally {
    vi.unstubAllGlobals();
  }
};

describe("Better Auth", () => {
  it("プロフィール作成の一時的な失敗は次のセッション作成で復旧する", async () => {
    const options: { failOn?: RegExp } = { failOn: /insert into "users"/ };
    const { db } = createTestDb(options);
    const { auth } = setup(db);
    await expect(createGoogleUser(auth, "taro@example.com")).rejects.toThrow();
    const [identity] = await db.select().from(authUsers);
    expect(identity).toBeDefined();
    expect(await db.select().from(authAccounts)).toHaveLength(1);
    expect(await db.select().from(users)).toHaveLength(0);

    options.failOn = undefined;
    const { internalAdapter } = await auth.$context;
    expect(await internalAdapter.createSession(identity.id)).toBeTruthy();
    expect(await db.select().from(users)).toMatchObject([
      { id: identity.id, email: identity.email },
    ]);
    await ensureAuthProfile(db, identity.id);
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("ログインではDriveの権限を求めず、許可済みの権限も引き継がない", async () => {
    const { auth } = setup();
    const { url } = await auth.api.signInSocial({ body: { provider: "google", callbackURL: "/" } });
    const query = new URL(url!).searchParams;
    expect(query.get("scope")).not.toContain("drive");
    expect(query.has("include_granted_scopes")).toBe(false);
  });

  it("既存セッションのプロフィールも同じ認証IDで復旧できる", async () => {
    const { db, auth } = setup();
    const { user } = await createGoogleUser(auth, "taro@example.com");
    await db.delete(users).where(eq(users.id, user.id));
    await Promise.all([ensureAuthProfile(db, user.id), ensureAuthProfile(db, user.id)]);
    expect(await db.select().from(users)).toMatchObject([{ id: user.id, name: "Taro" }]);
  });

  it("プロフィール復旧でもメールが同じ別IDの利用者には結びつけない", async () => {
    const { db, auth } = setup();
    const { user } = await createGoogleUser(auth, "taro@example.com");
    await db.delete(users).where(eq(users.id, user.id));
    await db.insert(users).values({
      id: devFixtures.userId,
      name: "別ユーザー",
      email: user.email,
      createdAt: "t",
      updatedAt: "t",
    });
    await expect(ensureAuthProfile(db, user.id)).rejects.toThrow();
    expect(await db.select().from(users)).toMatchObject([{ id: devFixtures.userId }]);
  });

  it("初回のGoogle認証で、UUIDの認証ユーザーとアプリのユーザーを同じIDで作る", async () => {
    const { db, auth } = setup();
    const created = await createGoogleUser(auth, "taro@example.com");

    expect(isUuid(created.user.id)).toBe(true);
    const [profile] = await db.select().from(users).where(eq(users.id, created.user.id));
    expect(profile).toMatchObject({
      email: "taro@example.com",
      name: "Taro",
      avatarUrl: "https://example.com/a.png",
    });
  });

  it("同じGoogle主体のアカウントは重複して作れない", async () => {
    const { db, auth } = setup();
    const first = await createGoogleUser(auth, "taro@example.com");
    const { internalAdapter } = await auth.$context;

    await expect(
      internalAdapter.createAccount({
        userId: first.user.id,
        providerId: "google",
        accountId: "google-taro@example.com",
      }),
    ).rejects.toThrow();
    expect(await db.select().from(authAccounts)).toHaveLength(1);
  });

  it("メールアドレスが既存のアプリユーザーと同じでも、自動で統合せず作成を拒否する", async () => {
    const { db, auth } = setup();
    await db.insert(users).values({
      id: devFixtures.userId,
      name: "既存",
      email: "taro@example.com",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await expect(createGoogleUser(auth, "taro@example.com")).rejects.toThrow();
    expect(await db.select().from(authUsers)).toHaveLength(0);
    expect(await db.select().from(users)).toHaveLength(1);
  });

  test("Googleで再ログインしても、アプリで編集した表示名を上書きしない", async () => {
    const { db, auth } = setup();
    let googleName = "Googleの名前";
    const signIn = async () => expect(await googleCallback(auth, { name: googleName })).toBe("/");

    await signIn();
    const [created] = await db.select().from(users);
    expect(created.name).toBe("Googleの名前");
    await updateMe(db, created.id, { name: "アプリの表示名" });

    googleName = "Googleで変えた名前";
    await signIn();
    expect(await db.select().from(authSessions)).toHaveLength(2);
    expect(await db.select().from(users)).toMatchObject([
      { id: created.id, name: "アプリの表示名" },
    ]);
  });

  test.each([false, undefined])(
    "Googleが確認していないメールアドレス（email_verified=%s）では登録できない",
    async (email_verified) => {
      const { db, auth } = setup();
      const location = await googleCallback(auth, { email_verified });
      expect(new URL(location!, "http://localhost:3000").searchParams.get("error")).toBe(
        "email_not_verified",
      );
      expect(await db.select().from(authUsers)).toHaveLength(0);
      expect(await db.select().from(authSessions)).toHaveLength(0);
      expect(await db.select().from(users)).toHaveLength(0);
    },
  );

  test("Googleのアクセストークンは暗号化して保存する", async () => {
    const { db, auth } = setup();
    expect(await googleCallback(auth)).toBe("/");
    const [account] = await db.select().from(authAccounts);
    expect(account.accessToken).toBeTruthy();
    expect(account.accessToken).not.toContain("google-access-token");
  });

  test.each([
    ["GET", "/.well-known/oauth-authorization-server"],
    ["GET", "/oauth2/authorize"],
    ["POST", "/oauth2/register"],
    ["POST", "/oauth2/token"],
    ["GET", "/jwks"],
    ["GET", "/token"],
  ])("外部のアプリにログインを提供しない: %s %s", async (method, path) => {
    const { auth } = setup();
    const response = await auth.handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method,
        ...(method === "POST" && {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ redirect_uris: ["http://127.0.0.1/callback"] }),
        }),
      }),
    );
    expect(response.status).toBe(404);
  });

  test("接続元はCF-Connecting-IPで判定し、X-Forwarded-Forの申告は使わない", async () => {
    const { db, auth } = setup();
    await googleCallback(
      auth,
      {},
      { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" },
    );
    expect(await db.select().from(authSessions)).toMatchObject([{ ipAddress: "203.0.113.7" }]);
  });

  test("ログインの回数制限は、CF-Connecting-IPごとに数える", async () => {
    const { auth } = setup();
    // テストでは既定で無効なため、本番と同じく有効にする。
    (await auth.$context).rateLimit.enabled = true;
    const signIn = async (ip: string) => {
      const response = await auth.handler(
        new Request("http://localhost:3000/api/auth/sign-in/social", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
            "cf-connecting-ip": ip,
          },
          body: JSON.stringify({ provider: "google", callbackURL: "/" }),
        }),
      );
      return response.status;
    };
    const attempts = [];
    for (let i = 0; i < 4; i++) attempts.push(await signIn("203.0.113.10"));
    expect(attempts).toEqual([200, 200, 200, 429]);
    expect(await signIn("203.0.113.11")).toBe(200);
  });

  describe("セッションの検証", () => {
    const loginAs = async () => {
      const { db } = createTestDb();
      const auth = createAuth(
        db,
        {
          baseURL: "http://localhost:3000",
          secret: "test-secret-test-secret-test-secret",
          google: { clientId: "id", clientSecret: "secret" },
        },
        [testUtils()],
      );
      const created = await createGoogleUser(auth, "taro@example.com");
      const { test } = (await auth.$context) as unknown as {
        test: { login: (o: { userId: string }) => Promise<{ headers: Headers }> };
      };
      const { headers } = await test.login({ userId: created.user.id });
      return { auth, headers, userId: created.user.id };
    };

    it("サーバーが署名付きCookieを検証して、ユーザーを返す", async () => {
      const { auth, headers, userId } = await loginAs();
      const session = await auth.api.getSession({ headers });
      expect(session?.user.id).toBe(userId);
    });

    it("Cookieがない、または改ざんされていればセッションにならない", async () => {
      const { auth, headers } = await loginAs();
      expect(await auth.api.getSession({ headers: new Headers() })).toBeNull();
      const forged = new Headers({ cookie: headers.get("cookie")!.replace(/=([^.;]+)\./, "=x.") });
      expect(await auth.api.getSession({ headers: forged })).toBeNull();
    });
  });
});
