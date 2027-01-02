import { Data, Effect } from "effect";
import { z } from "zod";
import type { AuthConfig } from "./better-auth";

// Driveの許可を得るための、GoogleのOAuth 2.0の要求。

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const TIMEOUT_MS = 10_000;

// アプリが作ったファイルと、利用者がアプリに開かせたファイルだけを扱える権限。
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

type GoogleClient = AuthConfig["google"];

/** 認可コードか更新トークンを、Googleが受け付けない。 */
export class GoogleGrantRejectedError extends Data.TaggedError("GoogleGrantRejectedError") {}

/** Googleに接続できない、または想定していない応答。トークンを含みうるため、本文は持たない。 */
export class GoogleUnavailableError extends Data.TaggedError("GoogleUnavailableError")<{
  readonly status?: number;
  readonly code?: string;
}> {}

export type GoogleTokenError = GoogleGrantRejectedError | GoogleUnavailableError;

const errorSchema = z.object({ error: z.string() });
const refreshedSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.int().positive(),
});
const exchangedSchema = z.object({
  refresh_token: z.string().min(1),
  scope: z.string(),
  id_token: z.string(),
});
const idTokenSchema = z.object({ aud: z.string(), sub: z.string().min(1) });

const requestToken = <S extends z.ZodType>(
  client: GoogleClient,
  params: Record<string, string>,
  schema: S,
): Effect.Effect<z.output<S>, GoogleTokenError> =>
  Effect.gen(function* () {
    const { status, body } = yield* Effect.tryPromise({
      try: async () => {
        const response = await fetch(TOKEN_URL, {
          method: "POST",
          body: new URLSearchParams({
            client_id: client.clientId,
            client_secret: client.clientSecret,
            ...params,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        return { status: response.status, body: (await response.json()) as unknown };
      },
      catch: () => new GoogleUnavailableError({}),
    });
    const parsed = schema.safeParse(body);
    if (status === 200 && parsed.success) return parsed.data;
    const code = errorSchema.safeParse(body).data?.error;
    return yield* Effect.fail(
      code === "invalid_grant"
        ? new GoogleGrantRejectedError()
        : new GoogleUnavailableError({ status, code }),
    );
  });

export const authorizeUrl = (options: {
  client: GoogleClient;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  /** 選んでほしいGoogleアカウントのID。 */
  loginHint: string;
}) =>
  `${AUTHORIZE_URL}?${new URLSearchParams({
    response_type: "code",
    client_id: options.client.clientId,
    redirect_uri: options.redirectUri,
    scope: `openid ${DRIVE_SCOPE}`,
    // 更新トークンは、同意画面を出したときにだけ確実に返る。
    access_type: "offline",
    prompt: "consent",
    state: options.state,
    code_challenge: options.codeChallenge,
    code_challenge_method: "S256",
    login_hint: options.loginHint,
  })}`;

// Googleから直接TLSで受け取ったIDトークンなので、署名は確かめずに中身を読む。
const subjectOf = (idToken: string, clientId: string) => {
  try {
    const payload = (idToken.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/");
    const claims = idTokenSchema.parse(JSON.parse(atob(payload)));
    return claims.aud === clientId ? claims.sub : undefined;
  } catch {
    return undefined;
  }
};

/** 認可コードを更新トークンに替える。許可したアカウントのIDと、許可された権限も返す。 */
export const exchangeCode = (
  client: GoogleClient,
  input: { code: string; codeVerifier: string; redirectUri: string },
) =>
  requestToken(
    client,
    {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
    },
    exchangedSchema,
  ).pipe(
    Effect.map(({ refresh_token, scope, id_token }) => ({
      refreshToken: refresh_token,
      scopes: scope.split(" "),
      subject: subjectOf(id_token, client.clientId),
    })),
  );

export const refreshAccessToken = (client: GoogleClient, refreshToken: string) =>
  requestToken(
    client,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    refreshedSchema,
  ).pipe(
    Effect.map(({ access_token, expires_in }) => ({
      accessToken: access_token,
      expiresIn: expires_in,
    })),
  );
