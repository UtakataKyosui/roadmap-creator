import { describe, expect, test } from "vite-plus/test";
import { absoluteInviteUrl, canManageInvitations, validateInviteEmail } from "./invitation";

describe("招待の画面ロジック", () => {
  test("招待を管理できるのはowner/adminだけ", () => {
    expect(canManageInvitations("owner")).toBe(true);
    expect(canManageInvitations("admin")).toBe(true);
    expect(canManageInvitations("member")).toBe(false);
    expect(canManageInvitations(undefined)).toBe(false);
  });

  test("招待先の誤りを日本語で返し、上限の数値を示す", () => {
    expect(validateInviteEmail(" ")).toBe("メールアドレスを入力してください");
    expect(validateInviteEmail("abc")).toBe(
      "メールアドレスの形式が正しくありません（例：name@example.com）",
    );
    expect(validateInviteEmail(`${"a".repeat(250)}@example.com`)).toBe(
      "メールアドレスは254文字以内で入力してください",
    );
    expect(validateInviteEmail(" name@example.com ")).toBeNull();
  });

  test("招待URLを絶対URLにする", () => {
    expect(absoluteInviteUrl("/invitations/abc", "https://app.example.com")).toBe(
      "https://app.example.com/invitations/abc",
    );
  });
});
