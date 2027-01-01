import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { authJwks, oauthClients, oauthRefreshTokens } from "../../db/schema";
import { safeRedirect } from "@roadmapper/domain/auth-redirect";
import {
  packQuery,
  readConsentRequest,
  toAuthorize,
  toConsent,
  toLogin,
  unpackQuery,
} from "./oauth";
import {
  authConfig,
  createOAuthClient,
  origin,
  redirectUri,
  resource,
} from "./testing/oauth-client";
import { createTestDb, seedTestDb } from "./testing/test-db";

let db: ReturnType<typeof createTestDb>["db"];
let client: Awaited<ReturnType<typeof createOAuthClient>>;

beforeEach(async () => {
  const created = createTestDb();
  db = created.db;
  seedTestDb(created.sqlite);
  client = await createOAuthClient(db);
});

const location = (response: Response) => response.headers.get("location")!;
const claims = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()) as Record<string, unknown>;

// ログイン画面の戻り先を開き、次の転送先を返す。
const resume = async (next: string, sessionStartedAt?: Date) =>
  location(
    await toAuthorize(new Request(new URL(next, origin)), authConfig.secret, sessionStartedAt),
  );

// 認可を開き、同意画面が受け取る内容まで進む。
const openConsent = async (extra: Record<string, string> = {}, metadata: object = {}) => {
  const { client_id } = (await client.register(metadata)).body;
  const approve = await client.open(await client.authorizePath(client_id, extra));
  expect(approve).toMatch(/^\/oauth\/approve\?/);
  const consent = new URL(location(toConsent(new Request(new URL(approve, origin)))), origin);
  expect(consent.pathname).toBe("/oauth/consent");
  const packed = consent.searchParams.get("request")!;
  return {
    clientId: client_id,
    packed,
    request: await readConsentRequest(db, authConfig.secret, packed),
  };
};

describe("接続情報", () => {
  test("MCPのURLと認可サーバーを公開する", async () => {
    for (const path of ["", "/mcp"]) {
      const response = await client.send(`/.well-known/oauth-protected-resource${path}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        resource,
        authorization_servers: [`${origin}/api/auth`],
        scopes_supported: ["roadmap:read", "roadmap:write"],
      });
    }
    const server = await client.send("/.well-known/oauth-authorization-server/api/auth");
    expect(await server.json()).toMatchObject({
      issuer: `${origin}/api/auth`,
      registration_endpoint: `${origin}/api/auth/oauth2/register`,
      token_endpoint: `${origin}/api/auth/oauth2/token`,
      code_challenge_methods_supported: ["S256"],
    });
  });

  test("セッションからJWTを発行する経路は閉じている", async () => {
    expect((await client.send("/api/auth/token")).status).toBe(404);
  });
});

describe("ログインと同意", () => {
  test("未ログインなら、ログイン後に同じ条件で認可をやり直す", async () => {
    const { client_id } = (await client.register()).body;
    const authorize = await client.authorizePath(client_id, { prompt: "login consent" });
    const signIn = await client.open(authorize, false);
    expect(signIn).toMatch(/^\/oauth\/sign-in\?.*sig=/);

    const login = new URL(location(toLogin(new Request(new URL(signIn, origin)))), origin);
    expect(login.pathname).toBe("/login");
    const next = login.searchParams.get("redirect")!;
    // ログイン画面が受け付ける戻り先で、Googleログインの戻り先にも使える。
    expect(safeRedirect(next)).toBe(next);
    const google = await client.auth.api.signInSocial({
      body: { provider: "google", callbackURL: next },
      asResponse: true,
    });
    expect(google.status).toBe(200);

    const restarted = new URL(await resume(next, new Date()), origin);
    const original = new URL(authorize, origin);
    original.searchParams.set("prompt", "consent");
    expect(restarted.pathname).toBe(original.pathname);
    expect(Object.fromEntries(restarted.searchParams)).toEqual(
      Object.fromEntries(original.searchParams),
    );
    expect(await client.open(`${restarted.pathname}${restarted.search}`)).toMatch(
      /^\/oauth\/approve\?/,
    );
  });

  test.each<Record<string, string>>([{ prompt: "login" }, { prompt: "create" }, { max_age: "0" }])(
    "ログイン済みでも、%oならもう一度ログインするまで認可へ進まない",
    async (extra) => {
      const { client_id } = (await client.register()).body;
      const signIn = await client.open(await client.authorizePath(client_id, extra));
      expect(signIn).toMatch(/^\/oauth\/sign-in\?/);
      const login = new URL(location(toLogin(new Request(new URL(signIn, origin)))), origin);
      const next = login.searchParams.get("redirect")!;

      // 要求より前からのセッションでは、ログイン済みでも開くログイン画面へ戻す。
      for (const startedAt of [undefined, new Date(Date.now() - 60_000)]) {
        const again = new URL(await resume(next, startedAt), origin);
        expect(again.pathname).toBe("/login");
        expect(again.searchParams.get("reauth")).toBe("true");
        expect(again.searchParams.get("redirect")).toBe(next);
      }
      // ログインし直せば、往復せずに同意画面へ進む。
      expect(await client.open(await resume(next, new Date()))).toMatch(/^\/oauth\/approve\?/);
    },
  );

  test("署名を確かめられない要求では、再認証の指定を外さない", async () => {
    const { client_id } = (await client.register()).body;
    const signIn = await client.open(await client.authorizePath(client_id, { prompt: "login" }));
    const forged = signIn.split("?")[1].replace(/ba_iat=\d+/, "ba_iat=0");
    const restarted = await resume(`/oauth/continue?request=${packQuery(forged)}`, new Date());
    expect(new URL(restarted, origin).searchParams.get("prompt")).toBe("login");
    expect(await client.open(restarted)).toMatch(/^\/oauth\/sign-in\?/);
  });

  test("同意画面に、アプリの名前と戻り先と範囲を出す", async () => {
    const { request } = await openConsent();
    expect(request).toMatchObject({
      clientName: "Claude",
      redirectHost: "claude.ai",
      loopback: false,
      scopes: ["roadmap:read", "roadmap:write", "offline_access"],
    });
  });

  test("端末内に戻るアプリは、登録と違うポートでも進め、それと分かるようにする", async () => {
    const { request } = await openConsent(
      { redirect_uri: "http://localhost:3118/callback" },
      { redirect_uris: ["http://localhost/callback"] },
    );
    expect(request).toMatchObject({ redirectHost: "localhost:3118", loopback: true });
  });

  test("書き換えたクエリと壊れた値は受け付けない", async () => {
    const { packed } = await openConsent();
    const query = unpackQuery(packed)!;
    const read = (value: string) => readConsentRequest(db, authConfig.secret, value);
    expect(await read(packQuery(query.replace("claude.ai", "evil.test")))).toBeNull();
    for (const value of ["", "q.", "q.%%%", query]) expect(await read(value)).toBeNull();
  });

  test("登録していない戻り先へは進まない", async () => {
    const { client_id } = (await client.register()).body;
    const target = await client.open(
      await client.authorizePath(client_id, { redirect_uri: "https://evil.test/callback" }),
    );
    expect(target).not.toContain("evil.test/callback?code");
    expect(target).not.toMatch(/^https:\/\/evil\.test/);
  });

  test("拒否するとコードを渡さない", async () => {
    const { request } = await openConsent();
    const url = await client.answer(request!.oauthQuery, false);
    expect(url.host).toBe("claude.ai");
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.has("code")).toBe(false);
  });
});

describe("トークン", () => {
  const approve = async (extra: Record<string, string> = {}) => {
    const { clientId, request } = await openConsent(extra);
    const url = await client.answer(request!.oauthQuery, true);
    expect(`${url.origin}${url.pathname}`).toBe(redirectUri);
    expect(url.searchParams.get("state")).toBe("state-1");
    return { clientId, code: url.searchParams.get("code")! };
  };

  test("許可すると、このアプリのMCPだけに使えるトークンが出る", async () => {
    const { clientId, code } = await approve();
    const { status, body } = await client.exchange(clientId, code);
    expect(status).toBe(200);
    expect(claims(body.access_token)).toMatchObject({
      sub: devFixtures.userId,
      azp: clientId,
      scope: expect.stringContaining("roadmap:write"),
    });
    expect([claims(body.access_token).aud].flat()).toEqual([resource]);
    // コードは1回だけ使える。
    expect((await client.exchange(clientId, code)).body.error).toBe("invalid_grant");
  });

  test("更新用のトークンは使うたびに替わる", async () => {
    const { clientId, code } = await approve();
    const { refresh_token } = (await client.exchange(clientId, code)).body;
    const refreshed = await client.token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refresh_token!,
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refresh_token).not.toBe(refresh_token);
    const stored = await db.select().from(oauthRefreshTokens);
    expect(stored.map((row) => row.token)).not.toContain(refresh_token);
  });

  test.each([
    "roadmap:read offline_access",
    "roadmap:write offline_access",
    "roadmap:read roadmap:write offline_access",
  ])("%sを許可すると、更新後もその範囲だけのトークンが出る", async (scope) => {
    const scopesOf = (jwt: string) => String(claims(jwt).scope).split(" ").sort();
    const granted = scope.split(" ").sort();
    const { clientId, code } = await approve({ scope });
    const first = (await client.exchange(clientId, code)).body;
    expect(scopesOf(first.access_token)).toEqual(granted);

    const refreshed = await client.token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: first.refresh_token!,
    });
    expect(refreshed.status).toBe(200);
    expect(scopesOf(refreshed.body.access_token)).toEqual(granted);
  });

  test("更新するときに、許可していない範囲は足せない", async () => {
    const { clientId, code } = await approve({ scope: "roadmap:read offline_access" });
    const { refresh_token } = (await client.exchange(clientId, code)).body;
    const refreshed = await client.token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refresh_token!,
      scope: "roadmap:read roadmap:write offline_access",
    });
    expect(refreshed.body.error).toBe("invalid_scope");
    expect(refreshed.body.access_token).toBeUndefined();
  });

  test("クライアントは、ログインなしで更新用のトークンを失効させられる", async () => {
    const { clientId, code } = await approve();
    const { refresh_token } = (await client.exchange(clientId, code)).body;
    const revoked = await client.send("/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        token: refresh_token!,
        token_type_hint: "refresh_token",
      }),
    });
    expect(revoked.status).toBe(200);
    const refreshed = await client.token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refresh_token!,
    });
    expect(refreshed.body.error).toBe("invalid_grant");
  });

  test("トークンと署名鍵は、DBに平文で残さない", async () => {
    const { clientId, code } = await approve();
    await client.exchange(clientId, code);
    const [key] = await db.select().from(authJwks);
    expect(key.privateKey).not.toContain('"d":');
    const [stored] = await db
      .select()
      .from(oauthClients)
      .where(eq(oauthClients.clientId, clientId));
    expect(stored.clientSecret).toBeNull();
  });
});
