import { createServerFn } from "@tanstack/react-start";
import { getAuth } from "@/server/better-auth";
import { database } from "@/server/database";
import { readConsentRequest } from "@/server/oauth";

export type { ConsentRequest } from "@/server/oauth";

export const getConsentRequest = createServerFn({ method: "GET" })
  .validator((packed: unknown) => (typeof packed === "string" ? packed : ""))
  .handler(async ({ data }) =>
    readConsentRequest(database, (await getAuth().$context).secret, data),
  );

// 同意か拒否を送り、次に開くURL（接続元のアプリの戻り先）を返す。
export const answerConsent = async (oauthQuery: string, accept: boolean) => {
  const response = await fetch("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ accept, oauth_query: oauthQuery }),
  });
  const body = (await response.json()) as { url?: string };
  if (!response.ok || !body.url) throw new Error("許可の結果を送信できませんでした");
  return body.url;
};
