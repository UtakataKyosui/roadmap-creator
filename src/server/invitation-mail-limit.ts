import { and, eq, lte, sql } from "drizzle-orm";
import { invitationMails } from "../../db/schema";
import type { Db } from "./db";
import { uuidv7 } from "./ids";

// 直近24時間に、1人が送れる招待メールの数と、そのうち同じ宛先へ送れる数。
export const MAILS_PER_SENDER = 50;
export const MAILS_PER_RECIPIENT = 5;
const WINDOW_MS = 86_400_000;

// 送信の前に1通分を記録し、上限に達していればfalseを返す。
// 数えることと記録を1文で行い、同時に送っても上限を超えないようにする。
export const reserveInvitationMail = async (db: Db, senderId: string, email: string, now: Date) => {
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  const count = (extra = sql``) =>
    sql`(select count(*) from ${invitationMails} where ${invitationMails.senderId} = ${senderId} and ${invitationMails.sentAt} > ${since}${extra})`;
  const [, reserved] = await db.batch([
    db
      .delete(invitationMails)
      .where(and(eq(invitationMails.senderId, senderId), lte(invitationMails.sentAt, since))),
    db
      .insert(invitationMails)
      .select(
        // 列の順はスキーマの定義順。
        sql`select ${uuidv7()}, ${senderId}, ${email}, ${now.toISOString()} where ${count()} < ${MAILS_PER_SENDER} and ${count(sql` and ${invitationMails.email} = ${email}`)} < ${MAILS_PER_RECIPIENT}`,
      )
      .returning({ id: invitationMails.id }),
  ]);
  return reserved.length > 0;
};
