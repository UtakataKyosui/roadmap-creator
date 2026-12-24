import { describe, expect, test } from "vite-plus/test";
import { ResponseValidationError } from "@roadmapper/domain/validation";
import { startInstance } from "../start";
import { apiErrorMessage, isRetryable } from "./error-message";
import { ApiError, InvalidResponseError, NetworkError, RequestAbortedError } from "./http";

// src/start.tsに登録された変換で、サーバーからブラウザーへの受け渡しを再現する。
const transfer = async (error: Error) => {
  const { serializationAdapters = [] } = await startInstance.getOptions();
  const adapter = serializationAdapters.find((item) => item.test(error))!;
  const json = JSON.stringify(adapter.toSerializable(error as never));
  return { json, restored: adapter.fromSerializable(JSON.parse(json) as never) as Error };
};

const secret = "no such table: roadmaps";

describe("SSRのエラーの受け渡し", () => {
  test.each([
    new ApiError(403, { code: "forbidden", message: secret }),
    new ApiError(500, { code: "internal", message: secret }),
    new ApiError(422, {
      code: "validation_failed",
      message: secret,
      details: [{ path: "/name", message: "名称を入力してください" }],
    }),
    new NetworkError(new Error(secret)),
    new RequestAbortedError(new Error(secret)),
    new InvalidResponseError(new Error(secret)),
    new ResponseValidationError([{ path: [secret], message: secret }]),
  ])("$name $status でも文言と再試行の可否が変わらず、内部の文言は渡さない", async (error) => {
    const { json, restored } = await transfer(error);
    expect(restored.constructor).toBe(error.constructor);
    expect(apiErrorMessage(restored)).toBe(apiErrorMessage(error));
    expect(isRetryable(restored)).toBe(isRetryable(error));
    expect(json).not.toContain(secret);
    if (error instanceof ApiError) {
      expect(restored).toMatchObject({
        status: error.status,
        code: error.code,
        details: error.details,
      });
    }
  });
});
