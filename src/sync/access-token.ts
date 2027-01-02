import { Effect } from "effect";
import { DriveUnauthorizedError, DriveUnavailableError } from "@roadmapper/google-drive/errors";
import type { GetAccessToken } from "@roadmapper/google-drive/client";
import { createDriveAccessToken } from "@/api/generated/endpoints/drive/drive";
import { ApiError } from "@/api/http";

/** ログインしている人が、保存先を開いた人と違う。 */
export class UserChangedError extends Error {
  readonly _tag = "UserChangedError";
}

// 期限の直前に使い始めて途中で切れないよう、早めに取り直す。
const marginMs = 60_000;

/**
 * Driveの短期の許可を、サーバーから受け取って使い回す。
 * メモリーだけに置き、localStorageやIndexedDBには書かない。
 */
export const createAccessTokenSource = (userId: string) => {
  let current: { token: string; expiresAt: number } | undefined;
  let pending: Promise<string> | undefined;
  let generation = 0;

  const request = async () => {
    const started = generation;
    const { data } = await createDriveAccessToken();
    // 別のタブで利用者が替わっていたら使わない。この人の内容を、別の人のDriveに書いてしまう。
    if (data.userId !== userId) throw new UserChangedError();
    // 取得中にログアウトか連携の解除があれば、残さず、使わせもしない。
    if (started !== generation) throw new Error("取得中に、許可を捨てました");
    current = {
      token: data.accessToken,
      expiresAt: Date.now() + data.expiresIn * 1000 - marginMs,
    };
    return data.accessToken;
  };

  const getAccessToken: GetAccessToken = ({ refresh }) =>
    Effect.tryPromise({
      try: () => {
        if (!refresh && current && Date.now() < current.expiresAt) {
          return Promise.resolve(current.token);
        }
        // 複数の文書が同時に求めても、取得は1回にまとめる。
        pending ??= request().finally(() => {
          pending = undefined;
        });
        return pending;
      },
      catch: (cause) =>
        cause instanceof UserChangedError ||
        (cause instanceof ApiError &&
          (cause.code === "drive_not_connected" || cause.isUnauthorized))
          ? new DriveUnauthorizedError({ cause })
          : new DriveUnavailableError({ cause }),
    });

  return {
    getAccessToken,
    clear: () => {
      generation += 1;
      current = undefined;
    },
  };
};
