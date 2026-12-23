import { eq } from "drizzle-orm";
import { users } from "../../db/schema";
import type { Db } from "./db";
import { HttpError } from "./errors";

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
};

// ログイン中の利用者を返す。未ログインならnull。
// 想定外の失敗はSSRのHTMLに書き出されるため、原因はログだけに残し、固定文言のErrorに置き換える。
export const readSessionUser = async (
  db: Db,
  resolveActorId: () => Promise<string>,
): Promise<SessionUser | null> => {
  try {
    const actorId = await resolveActorId();
    const [user] = await db
      .select({ id: users.id, name: users.name, email: users.email, avatarUrl: users.avatarUrl })
      .from(users)
      .where(eq(users.id, actorId));
    return user ?? null;
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) return null;
    console.error("Failed to read the session user", error);
    // causeもHTMLへ書き出されうるため付けない。
    throw new Error("ログイン状態を確認できませんでした");
  }
};
