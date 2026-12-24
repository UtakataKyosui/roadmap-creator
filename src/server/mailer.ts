import { env } from "void/env";
import { sendEmail } from "void/email";

export type InvitationMail = {
  to: string;
  workspaceName: string;
  invitedByName: string;
  // 受諾画面のパス（オリジンを含まない）。
  invitePath: string;
  expiryDays: number;
};

export type Mailer = {
  // falseは送信できなかった場合。
  sendInvitation: (mail: InvitationMail) => Promise<void | false>;
};

// vp devのメールは外へ送らずローカルの受信箱（/__void/inbox）に入るため、差出人は仮のものでよい。
// 本番の差出人はvoid.config.tsのemail.from。未設定なら指定せず、送信は失敗する。
const DEV_FROM = "Roadmap Studio <no-reply@dev.invalid>";

const appOrigin = () => {
  try {
    return (env as { API_ORIGIN?: string }).API_ORIGIN ?? "http://localhost:3000";
  } catch {
    return "http://localhost:3000";
  }
};

// 利用者が入力した名前は件名にも入る。改行・制御文字があると送信が拒否されるため空白にする。
const oneLine = (value: string, fallback: string) =>
  Array.from(value.replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim())
    .slice(0, 100)
    .join("") || fallback;

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const invitationMessage = (mail: InvitationMail) => {
  const inviter = oneLine(mail.invitedByName, "メンバー");
  const workspace = oneLine(mail.workspaceName, "ワークスペース");
  const url = new URL(mail.invitePath, appOrigin()).href;
  const intro = `${inviter}さんが、Roadmap Studioのワークスペース「${workspace}」にあなたを招待しました。`;
  const notes = [
    `招待の有効期限は${mail.expiryDays}日間です。`,
    `参加するには、このメールの宛先（${mail.to}）のGoogleアカウントでログインしてください。`,
    "心当たりがない場合は、このメールを無視してください。",
  ];
  return {
    subject: `${inviter}さんから「${workspace}」への招待`,
    text: [intro, `次のURLを開いて、招待を受けてください。\n${url}`, ...notes].join("\n\n"),
    html: [
      `<p>${escapeHtml(intro)}</p>`,
      `<p><a href="${escapeHtml(url)}">招待を確認する</a></p>`,
      `<p style="word-break:break-all">リンクを開けない場合は、次のURLをブラウザに貼り付けてください。<br>${escapeHtml(url)}</p>`,
      ...notes.map((note) => `<p>${escapeHtml(note)}</p>`),
    ].join("\n"),
  };
};

// 送信事業者のエラー文には、宛先や招待URLが混ざりうる。
const redact = (message: string) =>
  message
    .replaceAll(/[^\s<>()'"]+@[^\s<>()'"]+/g, "[宛先]")
    .replaceAll(/\S*\/invitations\/\S*/g, "[招待URL]");

// ログに出すのはcodeとmessageだけ。causeや送信内容を含むオブジェクトは渡さない。
export const logMailFailure = (error: unknown) => {
  const { code = "UNKNOWN", message = "" } = (error ?? {}) as { code?: unknown; message?: unknown };
  console.error("招待メールを送信できませんでした", String(code), redact(String(message)));
};

// Voidのsend_emailバインディング（vp devはローカルの受信箱）で送る。
export const emailMailer: Mailer = {
  sendInvitation: async (mail) => {
    // idempotencyKeyは、Cloudflareのバインディングでは送信自体が失敗するため指定しない。
    const result = await sendEmail({
      from: import.meta.env.DEV ? DEV_FROM : undefined,
      to: mail.to,
      ...invitationMessage(mail),
    });
    if (result.ok) return;
    if ("error" in result) logMailFailure(result.error);
    else for (const d of result.deliveries) if (!d.ok) logMailFailure(d.error);
    return false;
  },
};
