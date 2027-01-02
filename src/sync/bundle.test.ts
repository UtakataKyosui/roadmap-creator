import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";

// 模擬のDriveが本番に入ると、保存したように見えて何も残らない。
test("模擬のDriveを読み込むのは、テスト用のファイルだけ", () => {
  const root = join(import.meta.dirname, "../..");
  const importers = ["src", "packages"].flatMap((directory) =>
    readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !file.includes("node_modules"))
      .map((file) => join(directory, file))
      .filter((file) => !/\.test\.tsx?$/.test(file))
      .filter((file) =>
        /from "(@roadmapper\/google-drive\/testing|fake-indexeddb|(\.|@\/sync)\/testing)"/.test(
          readFileSync(join(root, file), "utf8"),
        ),
      ),
  );
  expect(importers).toEqual(["src/sync/testing.ts"]);
});
