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

// ログイン後に認可を最初からやり直すためのクエリ。
// ログイン済みならログイン画面はすぐ戻り先へ進むので、再ログインを求める指定を残すと往復し続ける。
const restartQuery = (search: URLSearchParams) => {
  const query = new URLSearchParams();
  for (const [name, value] of search) {
    if (SIGNATURE_PARAMS.has(name) || name === "max_age") continue;
    if (name !== "prompt") {
      query.append(name, value);
      continue;
    }
    const prompt = value.split(" ").filter((item) => item !== "" && item !== "login");
    if (prompt.length > 0) query.append(name, prompt.join(" "));
  }
  return query;
};

// 認可（未ログイン）→ ログイン画面。
export const toLogin = (request: Request) =>
  seeOther(loginUrl(`${CONTINUE_PATH}?${restartQuery(new URL(request.url).searchParams)}`));

// ログイン画面 → 認可。画面の戻り先には /api/ を指定できないため、このルートを経由する。
export const toAuthorize = (request: Request) =>
  seeOther(`/api/auth/oauth2/authorize${new URL(request.url).search}`);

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
