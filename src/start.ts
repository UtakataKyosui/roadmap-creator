import { createStart } from "@tanstack/react-start";
import { errorSerializationAdapters } from "./api/error-serialization";
import { requestGuards } from "./server/request-guard";

// すべてのリクエスト（画面、API、サーバー関数）に共通の処理。
export const startInstance = createStart(() => ({
  requestMiddleware: requestGuards,
  serializationAdapters: errorSerializationAdapters,
}));
