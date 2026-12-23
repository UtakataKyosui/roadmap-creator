import { expect, test } from "vite-plus/test";
import { formatCommentTime, validateComment } from "./comment";
import { duplicateRoadmapName } from "./roadmap";

test("学習メモは前後の空白を除き、空白だけと上限超過を拒否する", () => {
  expect(validateComment("  a\nb ")).toEqual({ ok: true, body: "a\nb" });
  expect(validateComment(" \n ").ok).toBe(false);
  expect(validateComment("あ".repeat(5000)).ok).toBe(true);
  expect(validateComment("あ".repeat(5001)).ok).toBe(false);
});

test("投稿日時を指定した地域の時刻で表示する", () => {
  expect(formatCommentTime("2026-01-01T15:30:00.000Z", "Asia/Tokyo")).toBe("2026/1/2 00:30");
});

test("複製の名称は上限に収め、絵文字の途中で切らない", () => {
  expect(duplicateRoadmapName("英語")).toBe("英語のコピー");
  expect(duplicateRoadmapName("あ".repeat(100))).toBe(`${"あ".repeat(96)}のコピー`);
  const family = "👨‍👩‍👧";
  expect(duplicateRoadmapName("あ".repeat(90) + family)).toBe(`${"あ".repeat(90)}のコピー`);
});
