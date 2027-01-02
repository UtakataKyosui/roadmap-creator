import { signOut } from "@/api/auth-client";
import { deleteDriveConnection } from "@/api/generated/endpoints/drive/drive";
import { forgetDriveSession, openDriveSession, type DriveSession } from "./drive-session";

/** ログアウトか連携の解除はできたが、端末に内容が残っている。もう一度行えば消し直す。 */
export class DeviceNotClearedError extends Error {
  readonly _tag = "DeviceNotClearedError";
}

// IndexedDBを使えない端末には内容を保存できないので、消すものもない。ログアウトは妨げない。
const sessionOf = (userId: string): Promise<DriveSession | undefined> =>
  openDriveSession(userId).catch(() => undefined);

/** ログアウトか連携の解除で失われる変更を持つ、文書の数。 */
export const countUnsavedDocuments = async (userId: string) =>
  (await (await sessionOf(userId))?.countUnsaved()) ?? 0;

const clearAfter = async (userId: string, leave: () => Promise<unknown>) => {
  const session = await sessionOf(userId);
  // 先に抜ける。失敗したら、何も消さずに使い続けられる。
  await leave();
  try {
    await session?.destroy();
  } catch (cause) {
    throw new DeviceNotClearedError("端末の内容を消せませんでした", { cause });
  } finally {
    forgetDriveSession();
  }
};

/** ログアウトし、端末の内容とDriveの短期の許可を消す。 */
export const signOutAndClear = (userId: string) => clearAfter(userId, signOut);

/** Driveの連携を解除し、端末の内容と短期の許可を消す。Driveのファイルは残る。 */
export const disconnectAndClear = (userId: string) =>
  clearAfter(userId, () => deleteDriveConnection());
