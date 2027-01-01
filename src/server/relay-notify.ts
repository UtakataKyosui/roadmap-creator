import { env } from "cloudflare:workers";

const notifyTimeoutMs = 3_000;

/**
 * 役割や所属が変わったことを中継に知らせ、該当する接続を切る。
 * 届かなくても、中継は定期的に確かめ直す。変更そのものは済んでいるため、失敗にしない。
 */
export const notifyRelay = async (workspaceId: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      env.WORKSPACE_RELAY.getByName(workspaceId).recheck(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("時間切れ")), notifyTimeoutMs);
      }),
    ]);
  } catch (error) {
    console.error("中継に役割の変更を知らせられませんでした", error);
  } finally {
    clearTimeout(timer);
  }
};
