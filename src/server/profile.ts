import { eq } from "drizzle-orm";
import { UpdateMeBody } from "@roadmapper/api-contract/zod/me/me.zod";
import { users } from "../../db/schema";
import type { Db } from "./db";
import { notFound, parseInput, validationFailed } from "./errors";
import { nowIso } from "./ids";

export const getMe = async (db: Db, actorId: string) => {
  const [user] = await db.select().from(users).where(eq(users.id, actorId));
  if (!user) throw notFound();
  return user;
};

// 表示名はアプリが持つ。Googleの名前を写すのはアカウントの作成時だけで、再ログインでは上書きしない。
export const updateMe = async (db: Db, actorId: string, body: unknown) => {
  // 長さは前後の空白を除いてから数える。
  const raw = (body as { name?: unknown } | null)?.name;
  const name = typeof raw === "string" ? raw.trim() : raw;
  if (name === "") throw validationFailed([{ path: "/name", message: "表示名を入力してください" }]);
  const input = parseInput(UpdateMeBody, typeof name === "string" ? { name } : body);
  const [updated] = await db
    .update(users)
    .set({ name: input.name, updatedAt: nowIso() })
    .where(eq(users.id, actorId))
    .returning();
  if (!updated) throw notFound();
  return updated;
};
