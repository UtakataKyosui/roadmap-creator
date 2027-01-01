import { signOut } from "@/api/auth-client";
import { forgetDriveSession, openDriveSession, type DriveSession } from "./drive-session";

/** ログアウトはできたが、端末に内容が残っている。もう一度行えば消し直す。 */
export class DeviceNotClearedError extends Error {
  readonly _tag = "DeviceNotClearedError";
}

// IndexedDBを使えない端末には内容を保存できないので、消すものもない。ログアウトは妨げない。
const sessionOf = (userId: string): Promise<DriveSession | undefined> =>
  openDriveSession(userId).catch(() => undefined);

/** ログアウトすると失われる変更を持つ、文書の数。 */
export const countUnsavedDocuments = async (userId: string) =>
  (await (await sessionOf(userId))?.countUnsaved()) ?? 0;

/** ログアウトし、端末の内容とDriveの短期の許可を消す。 */
export const signOutAndClear = async (userId: string) => {
  const session = await sessionOf(userId);
  // 先にログアウトする。失敗したら、何も消さずに使い続けられる。
  await signOut();
  try {
    await session?.destroy();
  } catch (cause) {
    throw new DeviceNotClearedError("端末の内容を消せませんでした", { cause });
  } finally {
    forgetDriveSession();
  }
};
