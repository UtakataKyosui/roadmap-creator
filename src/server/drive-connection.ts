import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import type { DriveAccessToken, DriveConnection } from "@roadmapper/api-contract/models";
import { loginUrl, safeRedirect } from "@roadmapper/domain/auth-redirect";
import { runPromise } from "@/lib/effect";
import { authAccounts, authVerifications, driveConnections } from "../../db/schema";
import { ensureAuthProfile } from "./auth-profile";
import type { Auth, AuthConfig } from "./better-auth";
import type { Db } from "./db";
import { driveNotConnected, driveUnavailable, serverEffect, type ServerError } from "./errors";
import {
  authorizeUrl,
  DRIVE_SCOPE,
  exchangeCode,
  refreshAccessToken,
  type GoogleUnavailableError,
} from "./google-oauth";
import { nowIso, uuidv7 } from "./ids";

// 利用者のDriveを読み書きする許可を得て、更新トークンをサーバーに預かる。
// Driveの内容は、このサーバーを通らない。

const CALLBACK_PATH = "/drive/callback";
const STATE_TTL_MS = 10 * 60 * 1000;

/** 連携を試みた結果。戻り先のURLのdriveクエリに付け、画面が文言を決める。 */
export type DriveConnectResult =
  | "connected"
  | "denied"
  | "permission_missing"
  | "wrong_account"
  | "expired"
  | "failed";

const redirectTo = (location: string) =>
  new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });

const withResult = (returnTo: string, result: DriveConnectResult) => {
  const url = new URL(returnTo, "http://localhost");
  url.searchParams.set("drive", result);
  return redirectTo(`${url.pathname}${url.search}${url.hash}`);
};

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

const sha256 = async (text: string) =>
  base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));

// DBを読まれても使えないよう、stateはハッシュで引く。
const stateIdentifier = async (state: string) => `drive-connection:${await sha256(state)}`;

const pendingSchema = z.object({
  sessionId: z.string(),
  codeVerifier: z.string(),
  returnTo: z.string(),
});

type PendingConnection = z.output<typeof pendingSchema>;

const savePending = async (db: Db, state: string, pending: PendingConnection) => {
  const now = new Date();
  await db.insert(authVerifications).values({
    id: uuidv7(),
    identifier: await stateIdentifier(state),
    value: JSON.stringify(pending),
    expiresAt: new Date(now.getTime() + STATE_TTL_MS),
    createdAt: now,
    updatedAt: now,
  });
};

// 取り出すと同時に消すので、同じstateは二度使えない。
const takePending = async (db: Db, state: string): Promise<PendingConnection | undefined> => {
  const [row] = await db
    .delete(authVerifications)
    .where(eq(authVerifications.identifier, await stateIdentifier(state)))
    .returning();
  if (!row || row.expiresAt.getTime() <= Date.now()) return undefined;
  return pendingSchema.parse(JSON.parse(row.value));
};

const googleSubjectOf = async (db: Db, userId: string) => {
  const [account] = await db
    .select({ subject: authAccounts.accountId })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, "google")));
  return account?.subject;
};

const logUnavailable = ({ status, code }: GoogleUnavailableError) =>
  Effect.sync(() => console.error("Google token request failed", { status, code }));

/** 「Google Driveと連携」の送信を受け、Googleの許可画面へ移す。 */
export const startDriveConnection = async (
  db: Db,
  auth: Auth,
  config: AuthConfig,
  request: Request,
): Promise<Response> => {
  const form = await request.formData().catch(() => undefined);
  const returnTo = safeRedirect(form?.get("returnTo"));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return redirectTo(loginUrl(returnTo));
  const loginHint = await googleSubjectOf(db, session.user.id);
  if (!loginHint) return withResult(returnTo, "failed");

  const state = randomToken();
  const codeVerifier = randomToken();
  await savePending(db, state, { sessionId: session.session.id, codeVerifier, returnTo });
  return redirectTo(
    authorizeUrl({
      client: config.google,
      redirectUri: new URL(CALLBACK_PATH, config.baseURL).href,
      state,
      codeChallenge: await sha256(codeVerifier),
      loginHint,
    }),
  );
};

const completeConnection = (
  db: Db,
  config: AuthConfig,
  userId: string,
  input: { code: string; codeVerifier: string },
): Effect.Effect<DriveConnectResult, ServerError> =>
  Effect.gen(function* () {
    const { refreshToken, scopes, subject } = yield* exchangeCode(config.google, {
      ...input,
      redirectUri: new URL(CALLBACK_PATH, config.baseURL).href,
    });
    const expected = yield* serverEffect(() => googleSubjectOf(db, userId));
    if (!subject || subject !== expected) return "wrong_account" as const;
    if (!scopes.includes(DRIVE_SCOPE)) return "permission_missing" as const;
    yield* serverEffect(async () => {
      await ensureAuthProfile(db, userId);
      const encrypted = await symmetricEncrypt({ key: config.secret, data: refreshToken });
      const now = nowIso();
      await db
        .insert(driveConnections)
        .values({ userId, refreshToken: encrypted, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: driveConnections.userId,
          set: { refreshToken: encrypted, updatedAt: now },
        });
    });
    return "connected" as const;
  }).pipe(
    Effect.catchTags({
      GoogleGrantRejectedError: () => Effect.succeed("expired" as const),
      GoogleUnavailableError: (error) => logUnavailable(error).pipe(Effect.as("failed" as const)),
    }),
  );

/** Googleの許可画面から戻ったところ。結果を付けて、始めた画面へ戻す。 */
export const finishDriveConnection = async (
  db: Db,
  auth: Auth,
  config: AuthConfig,
  request: Request,
): Promise<Response> => {
  const query = new URL(request.url).searchParams;
  const pending = await takePending(db, query.get("state") ?? "");
  const session = await auth.api.getSession({ headers: request.headers });
  // 始めたときと同じセッションでだけ受け付け、他人の許可を結びつけさせない。
  if (!pending || pending.sessionId !== session?.session.id) return withResult("/", "expired");
  const { codeVerifier, returnTo } = pending;
  const code = query.get("code");
  if (!code) {
    return withResult(returnTo, query.get("error") === "access_denied" ? "denied" : "failed");
  }
  return withResult(
    returnTo,
    await runPromise(completeConnection(db, config, session.user.id, { code, codeVerifier })),
  );
};

const findConnection = async (db: Db, userId: string) => {
  const [row] = await db.select().from(driveConnections).where(eq(driveConnections.userId, userId));
  return row;
};

export const getDriveConnection = async (db: Db, userId: string): Promise<DriveConnection> => {
  const connection = await findConnection(db, userId);
  if (!connection) return { status: "disconnected" };
  return { status: connection.refreshToken === null ? "reconnect_required" : "connected" };
};

/**
 * 預かっている許可を消す。Google側の許可は取り消さない。
 * 取り消しはログインを含むアプリ全体の許可に及び、Driveのファイルを開けなくなるおそれもあるため。
 */
export const deleteDriveConnection = async (db: Db, userId: string): Promise<void> => {
  await db.delete(driveConnections).where(eq(driveConnections.userId, userId));
};

/** 短期のトークンを取り直して返す。長期のトークンは返さない。 */
export const createDriveAccessToken = (
  db: Db,
  readConfig: () => AuthConfig,
  userId: string,
): Promise<DriveAccessToken> =>
  runPromise(
    Effect.gen(function* () {
      const connection = yield* serverEffect(() => findConnection(db, userId));
      const encrypted = connection?.refreshToken;
      if (!encrypted) return yield* Effect.fail(driveNotConnected());
      // 待っている間に連携し直していれば、その新しい許可は消さない。
      const requireReconnect = serverEffect(() =>
        db
          .update(driveConnections)
          .set({ refreshToken: null, updatedAt: nowIso() })
          .where(
            and(eq(driveConnections.userId, userId), eq(driveConnections.refreshToken, encrypted)),
          ),
      ).pipe(Effect.andThen(Effect.fail(driveNotConnected())));

      const config = yield* serverEffect(async () => readConfig());
      const refreshToken = yield* Effect.promise(() =>
        // 秘密鍵を替えると読めなくなる。連携し直せば戻る。
        symmetricDecrypt({ key: config.secret, data: encrypted }).catch(() => undefined),
      );
      if (refreshToken === undefined) return yield* requireReconnect;
      return yield* refreshAccessToken(config.google, refreshToken).pipe(
        // 待っている間に解除されていれば、渡さない。
        Effect.tap(() =>
          serverEffect(() => findConnection(db, userId)).pipe(
            Effect.flatMap((latest) =>
              latest?.refreshToken ? Effect.void : Effect.fail(driveNotConnected()),
            ),
          ),
        ),
        Effect.map((token) => ({ userId, ...token })),
        Effect.catchTags({
          GoogleGrantRejectedError: () => requireReconnect,
          GoogleUnavailableError: (error) =>
            logUnavailable(error).pipe(Effect.andThen(Effect.fail(driveUnavailable()))),
        }),
      );
    }),
  );
