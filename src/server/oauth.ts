import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { eq } from "drizzle-orm";
import { isLoopbackUri } from "@roadmapper/domain/oauth";
import { loginUrl } from "@roadmapper/domain/auth-redirect";
import { oauthClients } from "../../db/schema";
import type { Db } from "./db";

// Better Authの認可は、署名付きのクエリを付けてログイン画面・同意画面へ送る。
// TanStack Routerは画面のURLのクエリを解釈して書き直すため、同じ名前を繰り返す署名付きクエリは壊れる。
// そこで /oauth/ のルートで受け、壊れない形にしてから画面へ渡す。

const CONTINUE_PATH = "/oauth/continue";
const CONSENT_PATH = "/oauth/consent";

// 署名と一緒に付く項目。認可をやり直すと付け直される。
const SIGNATURE_PARAMS = new Set(["sig", "exp", "ba_iat", "ba_param", "ba_pl"]);

const seeOther = (location: string) =>
  new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });

// 認可（未ログイン・再認証の要求）→ ログイン画面。署名付きの要求は、ログイン後に確かめるためそのまま残す。
export const toLogin = (request: Request) =>
  seeOther(loginUrl(`${CONTINUE_PATH}?request=${packQuery(new URL(request.url).search.slice(1))}`));

// 利用者にもう一度ログインさせる指定があるか。
const LOGIN_PROMPTS = new Set(["login", "create"]);
const prompts = (query: URLSearchParams) => (query.get("prompt") ?? "").split(" ").filter(Boolean);
const needsFreshLogin = (query: URLSearchParams) =>
  query.has("max_age") || prompts(query).some((item) => LOGIN_PROMPTS.has(item));

// ログイン画面 → 認可。画面の戻り先には /api/ を指定できないため、このルートを経由する。
// 再認証を求められていれば、要求より後に始まったセッションでだけ先へ進める。
export const toAuthorize = async (
  request: Request,
  secret: string,
  sessionStartedAt: Date | undefined,
) => {
  const packed = new URL(request.url).searchParams.get("request") ?? "";
  const signed = unpackQuery(packed) ?? "";
  const source = new URLSearchParams(signed);
  const query = new URLSearchParams([...source].filter(([name]) => !SIGNATURE_PARAMS.has(name)));
  // 期限切れなどで署名を確かめられなければ、指定を残したまま認可を最初からやり直す。
  if (needsFreshLogin(query) && (await verifyOAuthQueryParams(signed, secret))) {
    if (!sessionStartedAt || sessionStartedAt.getTime() < Number(source.get("ba_iat"))) {
      return seeOther(loginUrl(`${CONTINUE_PATH}?request=${packed}`, { reauth: true }));
    }
    // 満たした指定を残すと、認可がまたログインを求めて往復し続ける。
    const rest = prompts(query).filter((item) => !LOGIN_PROMPTS.has(item));
    query.delete("max_age");
    query.delete("prompt");
    if (rest.length > 0) query.set("prompt", rest.join(" "));
  }
  return seeOther(`/api/auth/oauth2/authorize?${query}`);
};

// 数字だけなどルーターが別の型に解釈しうる値にならないよう、接頭辞を付ける。
const PACKED_PREFIX = "q.";

export const packQuery = (query: string) =>
  PACKED_PREFIX +
  btoa(String.fromCharCode(...new TextEncoder().encode(query)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

export const unpackQuery = (packed: string) => {
  if (!packed.startsWith(PACKED_PREFIX)) return null;
  try {
    const binary = atob(
      packed.slice(PACKED_PREFIX.length).replaceAll("-", "+").replaceAll("_", "/"),
    );
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
};

// 認可（未同意）→ 同意画面。
export const toConsent = (request: Request) =>
  seeOther(`${CONSENT_PATH}?request=${packQuery(new URL(request.url).search.slice(1))}`);

export type ConsentRequest = {
  // 同意の送信に付ける、署名付きのクエリ。
  oauthQuery: string;
  clientName: string | null;
  redirectHost: string;
  loopback: boolean;
  scopes: string[];
};

// 同意画面に出す内容。署名が合わない・期限切れ・未登録のクライアントならnull。
// 名前はクライアントの自己申告なので、戻り先のホストと並べて見せる。
export const readConsentRequest = async (
  db: Db,
  secret: string,
  packed: string,
): Promise<ConsentRequest | null> => {
  const oauthQuery = unpackQuery(packed);
  if (!oauthQuery || !(await verifyOAuthQueryParams(oauthQuery, secret))) return null;
  const query = new URLSearchParams(oauthQuery);
  const redirectUri = query.get("redirect_uri");
  if (!redirectUri || !URL.canParse(redirectUri)) return null;
  const [client] = await db
    .select({ name: oauthClients.name })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, query.get("client_id") ?? ""));
  if (!client) return null;
  return {
    oauthQuery,
    clientName: client.name,
    redirectHost: new URL(redirectUri).host || redirectUri,
    loopback: isLoopbackUri(redirectUri),
    scopes: (query.get("scope") ?? "").split(" ").filter(Boolean),
  };
};
