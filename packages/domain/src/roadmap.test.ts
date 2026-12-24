import { describe, expect, test } from "vite-plus/test";
import { validateRoadmapDescription } from "./roadmap";

describe("ロードマップの説明", () => {
  test("改行と字下げを保つ", () => {
    const value = "  狙い\n\n・教材\n";
    expect(validateRoadmapDescription(value)).toEqual({ ok: true, description: value });
  });

  test("空や空白だけなら未設定にする", () => {
    for (const value of ["", " \n　"]) {
      expect(validateRoadmapDescription(value)).toEqual({ ok: true, description: null });
    }
  });

  test("2000字までは保存でき、超えると上限を示す", () => {
    expect(validateRoadmapDescription("a".repeat(2000)).ok).toBe(true);
    expect(validateRoadmapDescription("a".repeat(2001))).toEqual({
      ok: false,
      message: "説明は2000文字以内で入力してください（現在2001文字）",
    });
  });
});
