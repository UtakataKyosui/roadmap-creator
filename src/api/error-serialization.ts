import { createSerializationAdapter } from "@tanstack/react-router";
import { ResponseValidationError } from "@roadmapper/domain/validation";
import { ApiError, InvalidResponseError, NetworkError, RequestAbortedError } from "./http";

// サーバー描画で起きたエラーは、そのままではmessageだけを持つErrorになってブラウザーへ渡り、
// 文言と再試行の可否を判定できない。型を保って渡すための変換を src/start.ts に登録する。
// 変換した値はHTMLに書き出されるため、画面の判定に使う項目だけを渡す（message・cause・stackは渡さない）。
const apiErrorAdapter = createSerializationAdapter({
  key: "api-error",
  test: (value): value is ApiError => value instanceof ApiError,
  toSerializable: ({ status, code, details }) => ({ status, code, details }),
  fromSerializable: ({ status, code, details }) =>
    new ApiError(status, { code, details, message: `API error (${status})` }),
});

const clientErrors = {
  NetworkError: () => new NetworkError(undefined),
  RequestAbortedError: () => new RequestAbortedError(undefined),
  InvalidResponseError: () => new InvalidResponseError(undefined),
  ResponseValidationError: () => new ResponseValidationError([]),
};
type ClientError = ReturnType<(typeof clientErrors)[keyof typeof clientErrors]>;

// APIの応答がないエラー。種類だけを渡す。
const clientErrorAdapter = createSerializationAdapter({
  key: "api-client-error",
  test: (value): value is ClientError =>
    value instanceof NetworkError ||
    value instanceof RequestAbortedError ||
    value instanceof InvalidResponseError ||
    value instanceof ResponseValidationError,
  toSerializable: ({ _tag }) => _tag,
  fromSerializable: (tag) => clientErrors[tag](),
});

export const errorSerializationAdapters = [apiErrorAdapter, clientErrorAdapter];
