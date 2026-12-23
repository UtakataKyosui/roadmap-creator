import { createCommentBodyBodyMax } from "@roadmapper/api-contract/zod/comments/comments.zod";

// 学習メモは前後の空白を除いて保存する。保存できない入力は理由を返す。
export const validateComment = (
  input: string,
): { ok: true; body: string } | { ok: false; message: string } => {
  const body = input.trim();
  if (body === "") return { ok: false, message: "メモを入力してください" };
  if (body.length > createCommentBodyBodyMax) {
    return { ok: false, message: `メモは${createCommentBodyBodyMax}文字以内で入力してください` };
  }
  return { ok: true, body };
};

// 投稿日時を利用者の地域の時刻で表示する。
export const formatCommentTime = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
