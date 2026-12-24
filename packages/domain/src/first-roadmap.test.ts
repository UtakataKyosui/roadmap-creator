import { describe, expect, test, vi } from "vite-plus/test";
import { findFirstRoadmap } from "./first-roadmap";

const project = (id: string, archivedAt: string | null = null) => ({ id, archivedAt });
const archived = "2026-01-01T00:00:00Z";

const search = (projects: ReturnType<typeof project>[], roadmaps: Record<string, string[]>) => {
  const roadmapsOf = vi.fn(async (item: { id: string }) =>
    (roadmaps[item.id] ?? []).map((id) => ({
      id,
      archivedAt: id.startsWith("old") ? archived : null,
    })),
  );
  return { roadmapsOf, found: findFirstRoadmap(projects, roadmapsOf) };
};

describe("招待の受諾後に開くロードマップ", () => {
  test("2番目のプロジェクトにしかなくても見つける", async () => {
    const { found } = search([project("a"), project("b")], { b: ["r1"] });
    expect(await found).toMatchObject({ project: { id: "b" }, roadmap: { id: "r1" } });
  });

  test("最初に見つかった時点で調べるのをやめる", async () => {
    const { found, roadmapsOf } = search([project("a"), project("b")], { a: ["r1"], b: ["r2"] });
    expect(await found).toMatchObject({ roadmap: { id: "r1" } });
    expect(roadmapsOf).toHaveBeenCalledTimes(1);
  });

  test("アーカイブ済みのプロジェクトとロードマップは飛ばす", async () => {
    const { found, roadmapsOf } = search([project("a", archived), project("b"), project("c")], {
      a: ["r1"],
      b: ["old-r2"],
      c: ["old-r3", "r4"],
    });
    expect(await found).toMatchObject({ project: { id: "c" }, roadmap: { id: "r4" } });
    expect(roadmapsOf).not.toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
  });

  test("1件もなければ見つからない", async () => {
    expect(await search([], {}).found).toBeUndefined();
    expect(await search([project("a"), project("b")], { a: ["old-r"] }).found).toBeUndefined();
  });
});
