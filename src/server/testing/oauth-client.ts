import { testUtils } from "better-auth/plugins";
import { authUsers } from "../../../db/schema";
import { devFixtures } from "../../../db/dev-fixtures";
import { type AuthConfig, createAuth, mcpResource } from "../better-auth";
import type { Db } from "../db";

// 外部のMCPクライアントの役で、OAuthの認可からトークンの取得までを実際のBetter Authに対して行う。

export const origin = "http://localhost:3000";
export const resource = mcpResource(origin);
export const redirectUri = "https://claude.ai/api/mcp/auth_callback";

export const authConfig: AuthConfig = {
  baseURL: origin,
  secret: "test-secret-test-secret-test-secret",
  google: { clientId: "id", clientSecret: "secret" },
};

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

export const createOAuthClient = async (db: Db, userId: string = devFixtures.userId) => {
  const auth = createAuth(db, authConfig, [testUtils()]);
  const now = new Date();
  await db
    .insert(authUsers)
    .values({
      id: userId,
      name: "利用者",
      email: `${userId}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const context = (await auth.$context) as unknown as {
    test: { login: (o: { userId: string }) => Promise<{ headers: Headers }> };
  };
  const cookie = (await context.test.login({ userId })).headers.get("cookie")!;

  const send = (path: string, init?: RequestInit) =>
    auth.handler(new Request(new URL(path, origin), init));

  const register = async (metadata: object = {}) => {
    const response = await send("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...metadata,
      }),
    });
    return { response, body: (await response.clone().json()) as { client_id: string } };
  };

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const authorizePath = async (clientId: string, extra: Record<string, string> = {}) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return `/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "roadmap:read roadmap:write offline_access",
      state: "state-1",
      code_challenge: base64url(new Uint8Array(digest)),
      code_challenge_method: "S256",
      resource,
      ...extra,
    })}`;
  };

  // 利用者のブラウザーとして開き、転送先を返す。
  const open = async (path: string, signedIn = true) => {
    const response = await send(path, { headers: signedIn ? { cookie } : {} });
    return response.headers.get("location") ?? "";
  };

  const answer = async (oauthQuery: string, accept: boolean) => {
    const response = await send("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin },
      body: JSON.stringify({ accept, oauth_query: oauthQuery }),
    });
    return new URL(((await response.json()) as { url: string }).url);
  };

  const token = async (params: Record<string, string>) => {
    const response = await send("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ resource, ...params }),
    });
    return {
      status: response.status,
      body: (await response.json()) as {
        access_token: string;
        refresh_token?: string;
        scope?: string;
        error?: string;
      },
    };
  };

  const exchange = (clientId: string, code: string) =>
    token({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });

  // 登録から許可までを通し、アクセストークンを返す。
  const connect = async (scope = "roadmap:read roadmap:write") => {
    const { client_id } = (await register()).body;
    const approve = await open(await authorizePath(client_id, { scope }));
    const done = await answer(new URL(approve, origin).search.slice(1), true);
    return (await exchange(client_id, done.searchParams.get("code")!)).body.access_token;
  };

  return { auth, send, register, authorizePath, open, answer, token, exchange, connect };
};
