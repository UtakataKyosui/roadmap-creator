import { createServerFn } from "@tanstack/react-start";
import { resolveActorId } from "@/server/auth";
import { database } from "@/server/database";
import { readSessionUser } from "@/server/session-user";

export type { SessionUser } from "@/server/session-user";

// サーバーでセッションを検証して、ログイン中の利用者を返す。未ログインならnull。
export const getSessionUser = createServerFn({ method: "GET" }).handler(() =>
  readSessionUser(database, resolveActorId),
);

export const sessionQueryKey = ["session"] as const;

export const sessionQueryOptions = () => ({
  queryKey: sessionQueryKey,
  queryFn: () => getSessionUser(),
});
