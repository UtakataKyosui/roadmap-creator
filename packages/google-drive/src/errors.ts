import { Data } from "effect";

/** 許可が切れている、または取り消されている。再連携が要る。 */
export class DriveUnauthorizedError extends Data.TaggedError("DriveUnauthorizedError")<{
  readonly cause?: unknown;
}> {}

/** 通信できない、応答がない、またはDrive側の障害（5xx）。 */
export class DriveUnavailableError extends Data.TaggedError("DriveUnavailableError")<{
  readonly status?: number;
  readonly cause?: unknown;
}> {}

/** 短い時間に呼びすぎた。 */
export class DriveRateLimitedError extends Data.TaggedError("DriveRateLimitedError")<{
  readonly status: number;
}> {}

/** Driveの空き容量が足りない。 */
export class DriveQuotaExceededError extends Data.TaggedError("DriveQuotaExceededError")<{
  readonly status: number;
}> {}

/** 権限が足りない。 */
export class DriveForbiddenError extends Data.TaggedError("DriveForbiddenError")<{
  readonly reason: string | undefined;
}> {}

/** ファイルがない、またはアプリから見えない。 */
export class DriveNotFoundError extends Data.TaggedError("DriveNotFoundError") {}

/** 指定した版の後に、別の保存があった。 */
export class DriveConflictError extends Data.TaggedError("DriveConflictError") {}

/** 想定していない応答。 */
export class DriveUnexpectedError extends Data.TaggedError("DriveUnexpectedError")<{
  readonly status: number;
  readonly cause?: unknown;
}> {}

export type DriveError =
  | DriveUnauthorizedError
  | DriveUnavailableError
  | DriveRateLimitedError
  | DriveQuotaExceededError
  | DriveForbiddenError
  | DriveNotFoundError
  | DriveConflictError
  | DriveUnexpectedError;
