import { expect, test } from "vite-plus/test";
import { isWebMcpSupported, registerTools } from "./model-context";

// node環境にはdocumentがない（SSRと同じ）。
test("SSRではブラウザーのAPIに触れない", () => {
  expect(typeof document).toBe("undefined");
  expect(isWebMcpSupported()).toBe(false);
  expect(() => registerTools([], new AbortController().signal)).not.toThrow();
});
