import { describe, expect, test } from "vite-plus/test";
import { initialTaskInput, taskFieldError, validateTaskInput } from "./task-editor";

const messages = (input: Partial<ReturnType<typeof initialTaskInput>>) => {
  const value = { ...initialTaskInput(), title: "題名", ...input };
  const result = validateTaskInput(value);
  return result.success
    ? {}
    : Object.fromEntries(
        result.error.issues.map((issue) => [
          String(issue.path[0]),
          taskFieldError(String(issue.path[0]), value),
        ]),
      );
};

describe("タスクの入力の誤り", () => {
  test("上限の数値を示す", () => {
    expect(messages({ title: "a".repeat(201), description: "a".repeat(10001) })).toEqual({
      title: "タイトルは200文字以内で入力してください",
      description: "説明は10000文字以内で入力してください",
    });
  });

  test("空のタイトルと日付の前後は、項目ごとの文言にする", () => {
    expect(messages({ title: "　 " })).toEqual({ title: "タイトルを入力してください" });
    expect(messages({ startDate: "2026-02-02", dueDate: "2026-02-01" })).toEqual({
      dueDate: "開始日以前にならない期限を入力してください",
    });
  });
});
