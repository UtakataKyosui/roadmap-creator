import { lte, sql } from "drizzle-orm";
import { invitationMails } from "../../db/schema";
import type { Db } from "./db";
import { uuidv7 } from "./ids";

// 直近24時間に、1人が送れる招待メールの数と、そのうち同じ宛先へ送れる数。
export const MAILS_PER_SENDER = 50;
export const MAILS_PER_RECIPIENT = 5;
const WINDOW_MS = 86_400_000;

// 同じ受信箱に届く宛先を1つに数えるための値。Gmailは「.」と「+」以降を無視して届ける。
// ほかの事業者は規則が分からないため、そのまま数える。
const recipientKey = (email: string) => {
  const [local = "", domain] = email.toLowerCase().split("@");
  return domain === "gmail.com" || domain === "googlemail.com"
    ? `${local.replace(/\+.*/, "").replaceAll(".", "")}@gmail.com`
    : email.toLowerCase();
};

// 送信の前に1通分を記録し、上限に達していればfalseを返す。
// 数えることと記録を1文で行い、同時に送っても上限を超えないようにする。
export const reserveInvitationMail = async (db: Db, senderId: string, email: string, now: Date) => {
  const recipient = recipientKey(email);
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  const count = (extra = sql``) =>
    sql`(select count(*) from ${invitationMails} where ${invitationMails.senderId} = ${senderId} and ${invitationMails.sentAt} > ${since}${extra})`;
  const [, reserved] = await db.batch([
    // 宛先のアドレスを残さないよう、ほかの人の分も含めて期限の過ぎた記録を消す。
    db.delete(invitationMails).where(lte(invitationMails.sentAt, since)),
    db
      .insert(invitationMails)
      .select(
        // 列の順はスキーマの定義順。
        sql`select ${uuidv7()}, ${senderId}, ${recipient}, ${now.toISOString()} where ${count()} < ${MAILS_PER_SENDER} and ${count(sql` and ${invitationMails.email} = ${recipient}`)} < ${MAILS_PER_RECIPIENT}`,
      )
      .returning({ id: invitationMails.id }),
  ]);
  return reserved.length > 0;
};
