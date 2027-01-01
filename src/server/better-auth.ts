import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { eq } from "drizzle-orm";
import { env } from "void/env";
import { MCP_SCOPES } from "@roadmapper/domain/oauth";
import {
  authAccounts,
  authJwks,
  authSessions,
  authUsers,
  authVerifications,
  oauthAccessTokens,
  oauthClientAssertions,
  oauthClientResources,
  oauthClients,
  oauthConsents,
  oauthRefreshTokens,
  oauthResources,
  users,
} from "../../db/schema";
import { database } from "./database";
import type { Db } from "./db";
import { uuidv7 } from "./ids";
import { ensureAuthProfile } from "./auth-profile";

export type AuthConfig = {
  baseURL: string;
  secret: string;
  google: { clientId: string; clientSecret: string };
};

export const LOGIN_PATH = "/login";

// リモートMCPのURL。アクセストークンの宛先（aud）でもあり、Claudeに入力するURLと完全に一致させる。
export const mcpResource = (baseURL: string) => new URL("/mcp", baseURL).href;

// 外部のMCPクライアント（Claudeなど）に、このアプリのログインでOAuth 2.1の認可を提供する。
const oauthPlugins = (baseURL: string) => [
  // トークンの署名鍵を持つ。セッションの応答にJWTを付ける機能は使わない。
  jwt({ disableSettingJwtHeader: true }),
  mcp({
    resource: mcpResource(baseURL),
    scopes: [...MCP_SCOPES, "offline_access"],
    grantTypes: ["authorization_code", "refresh_token"],
    // 接続先のURLだけで使えるよう、クライアントの自己登録を許す。登録しただけでは何も読めず、
    // 利用者がログインして同意画面で許可するまでトークンは出ない。
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    // 種類を申告しないネイティブのクライアント（http://127.0.0.1 に戻るもの）も登録できるようにする。
    clientRegistrationDefaultApplicationType: "infer",
    // 署名付きのクエリを画面のルーターに触らせないため、受け渡し用のルートを挟む（src/server/oauth.ts）。
    loginPage: "/oauth/sign-in",
    consentPage: "/oauth/approve",
  }),
];

// 認証ユーザーの作成に合わせて、同じIDでアプリのユーザー（プロフィール）を作る。
// メールアドレスだけで既存のユーザーに結びつけることはしない。
export const createAuth = (db: Db, config: AuthConfig, extraPlugins: BetterAuthPlugin[] = []) =>
  betterAuth({
    baseURL: config.baseURL,
    secret: config.secret,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
        jwks: authJwks,
        oauthClient: oauthClients,
        oauthResource: oauthResources,
        oauthClientResource: oauthClientResources,
        oauthRefreshToken: oauthRefreshTokens,
        oauthAccessToken: oauthAccessTokens,
        oauthConsent: oauthConsents,
        oauthClientAssertion: oauthClientAssertions,
      },
    }),
    // ログイン用のトークンに、連携で許可されたDriveの権限を引き継がない。
    socialProviders: { google: { ...config.google, includeGrantedScopes: false } },
    // Googleのアクセストークンは使わないが保存されるため、DBには暗号化して残す。
    account: { accountLinking: { enabled: false }, encryptOAuthTokens: true },
    advanced: {
      database: { generateId: () => uuidv7() },
      // Workersではx-forwarded-forから利用者を特定できず、全員が同じ回数制限を共有してしまう。
      // Cloudflareが接続元を設定するヘッダーで、利用者ごとに数える。
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    onAPIError: { errorURL: LOGIN_PATH },
    // セッションからJWTを発行するjwtプラグインの経路。MCPのトークンは /oauth2/token だけが発行する。
    disabledPaths: ["/token"],
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            // 招待の受諾はメールアドレスで本人を確かめるため、Googleが確認していないものは受け付けない。
            if (!user.emailVerified) {
              throw new APIError("BAD_REQUEST", {
                message: "メールアドレスが確認されていません",
                code: "email_not_verified",
              });
            }
            const [existing] = await db
              .select({ id: users.id })
              .from(users)
              .where(eq(users.email, user.email));
            if (existing) {
              throw new APIError("BAD_REQUEST", {
                message: "このメールアドレスは別のアカウントで使われています",
                code: "email_already_used",
              });
            }
          },
          after: async (user) => {
            await ensureAuthProfile(db, user.id);
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            await ensureAuthProfile(db, session.userId);
          },
        },
      },
    },
    plugins: [...oauthPlugins(config.baseURL), ...extraPlugins, tanstackStartCookies()],
  });

export type Auth = ReturnType<typeof createAuth>;

// 認証の環境変数が揃っていないことを表す。
export class AuthNotConfiguredError extends Error {
  constructor() {
    super(
      "認証の環境変数（BETTER_AUTH_SECRET, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET）が設定されていません",
    );
    this.name = "AuthNotConfiguredError";
  }
}

export const readAuthConfig = (): AuthConfig => {
  let values: Record<
    "API_ORIGIN" | "BETTER_AUTH_SECRET" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET",
    string | undefined
  >;
  try {
    const source = env as Partial<typeof values>;
    values = {
      API_ORIGIN: source.API_ORIGIN,
      BETTER_AUTH_SECRET: source.BETTER_AUTH_SECRET,
      GOOGLE_CLIENT_ID: source.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: source.GOOGLE_CLIENT_SECRET,
    };
  } catch {
    // リクエストの外（テストなど）ではCloudflareのenvを参照できない。
    throw new AuthNotConfiguredError();
  }
  const { API_ORIGIN, BETTER_AUTH_SECRET, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = values;
  if (!API_ORIGIN || !BETTER_AUTH_SECRET || !GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    throw new AuthNotConfiguredError();
  }
  return {
    baseURL: API_ORIGIN,
    secret: BETTER_AUTH_SECRET,
    google: { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET },
  };
};

let instance: Auth | undefined;

// envはリクエストの中でしか読めないため、最初の利用時に組み立てる。
export const getAuth = () => (instance ??= createAuth(database, readAuthConfig()));
