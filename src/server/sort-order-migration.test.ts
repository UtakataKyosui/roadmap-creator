import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { generateKeyBetween } from "fractional-indexing";
import { describe, expect, test } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import { applyMigrations, seedTestDb } from "./testing/test-db";

const target = readdirSync(new URL("../../db/migrations/", import.meta.url)).find((name) =>
  name.startsWith("20261223171942_"),
)!;

const insertTask = (sqlite: DatabaseSync, id: string, status: string, sortOrder: string) =>
  sqlite
    .prepare(
      "INSERT INTO tasks (id,roadmap_id,workspace_id,title,status,priority,sort_order,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      id,
      devFixtures.roadmapId,
      devFixtures.workspaceId,
      id,
      status,
      "medium",
      sortOrder,
      devFixtures.userId,
      "t",
      "t",
    );

const column = (sqlite: DatabaseSync, status: string) =>
  sqlite
    .prepare("SELECT id, sort_order AS key FROM tasks WHERE status = ? ORDER BY sort_order, id")
    .all(status) as { id: string; key: string }[];

describe("sortOrderの一意索引のマイグレーション", () => {
  test("重複のある列だけを、表示順を保って振り直す", () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON");
    applyMigrations(sqlite, (name) => name < target);
    seedTestDb(sqlite);
    // キーの桁が変わる境界（62件目、3906件目）をまたぐ件数にする。
    for (let i = 0; i < 3910; i++) {
      insertTask(sqlite, `t${String(9999 - i)}`, "todo", `a${Math.floor(i / 500)}`);
    }
    insertTask(sqlite, "d1", "done", "a0V");
    insertTask(sqlite, "d2", "done", "a5");
    const before = column(sqlite, "todo").map(({ id }) => id);

    applyMigrations(sqlite, (name) => name === target);

    const after = column(sqlite, "todo");
    expect(after.map(({ id }) => id)).toEqual(before);
    expect(new Set(after.map(({ key }) => key)).size).toBe(after.length);
    // 隣り合うキーの間と末尾に、続けて採番できる。
    for (let i = 0; i < after.length; i++) {
      expect(() => generateKeyBetween(after[i].key, after[i + 1]?.key ?? null)).not.toThrow();
    }
    expect(column(sqlite, "done").map(({ key }) => key)).toEqual(["a0V", "a5"]);
    expect(() => insertTask(sqlite, "x", "done", "a5")).toThrow(/UNIQUE/);
  });
});
