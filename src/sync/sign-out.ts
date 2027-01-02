import { signOut } from "@/api/auth-client";
import { deleteDriveConnection } from "@/api/generated/endpoints/drive/drive";
import { DeviceStoreError } from "./device-store";
import { forgetDriveSession, openDriveSession, type DriveSession } from "./drive-session";

/** ログアウトか連携の解除はできたが、端末に内容が残っている。もう一度行えば消し直す。 */
export class DeviceNotClearedError extends Error {
  readonly _tag = "DeviceNotClearedError";
}

/**
 * 確認したときより未保存の文書が多いため、端末の内容を消していない。数を示して確認し直す。
 * leftは、ログアウトか連携の解除そのものは済んでいるか。応答を待つ間に変更が増えるとtrueになる。
 * keptは、変更がすべて端末に残っているか。falseなら、ページを移ると失われる。
 */
export class UnsavedChangesError extends Error {
  readonly _tag = "UnsavedChangesError";
  constructor(
    readonly count: number,
    readonly left: boolean,
    readonly kept: boolean,
  ) {
    super("保存していない変更があります");
  }
}

const isSecurityError = (error: unknown) =>
  error instanceof DOMException && error.name === "SecurityError";

// IndexedDBがないか、使うことを禁じられている。
const cannotUseStorage = (error: unknown) => {
  try {
    if (!globalThis.indexedDB) return true;
  } catch (cause) {
    return isSecurityError(cause);
  }
  return error instanceof DeviceStoreError && isSecurityError(error.cause);
};

// IndexedDBを使えない端末には内容を保存できないので、消すものもない。ログアウトは妨げない。
// ほかの失敗では内容が残っているかもしれないので、呼び出し側に返す。
const sessionOf = (userId: string): Promise<DriveSession | undefined> =>
  openDriveSession(userId).catch((error: unknown) => {
    if (cannotUseStorage(error)) return undefined;
    throw error;
  });

/** ログアウトか連携の解除で失われる変更を持つ、文書の数。 */
export const countUnsavedDocuments = async (userId: string) =>
  (await (await sessionOf(userId))?.countUnsaved()) ?? 0;

/** 未保存の変更が、すべて端末に残っているか。falseなら、ページを移ると失われる。 */
export const areUnsavedChangesKept = async (userId: string) =>
  (await (await sessionOf(userId))?.isKept()) ?? true;

const clearAfter = async (userId: string, acknowledged: number, leave: () => Promise<unknown>) => {
  const session = await sessionOf(userId);
  // 確認を出している間にも、別のタブで変更が増えることがある。
  const count = (await session?.countUnsaved()) ?? 0;
  const isKept = async () => (await session?.isKept()) ?? true;
  if (count > acknowledged) throw new UnsavedChangesError(count, false, await isKept());
  // 先に抜ける。失敗したら、何も消さずに使い続けられる。
  await leave();
  let added: number;
  try {
    added = (await session?.destroy(acknowledged)) ?? 0;
  } catch (cause) {
    await session?.close();
    forgetDriveSession();
    throw new DeviceNotClearedError("端末の内容を消せませんでした", { cause });
  }
  // 応答を待つ間に増えた変更は残し、保存も続ける。
  if (added > 0) throw new UnsavedChangesError(added, true, await isKept());
  forgetDriveSession();
};

/**
 * ログアウトし、端末の内容とDriveの短期の許可を消す。
 * 失われることを利用者が確認した文書の数（acknowledged）より未保存の文書が多ければ、UnsavedChangesErrorで止まる。
 */
export const signOutAndClear = (userId: string, acknowledged: number) =>
  clearAfter(userId, acknowledged, signOut);

/** Driveの連携を解除し、端末の内容と短期の許可を消す。Driveのファイルは残る。止まる条件はログアウトと同じ。 */
export const disconnectAndClear = (userId: string, acknowledged: number) =>
  clearAfter(userId, acknowledged, () => deleteDriveConnection());
