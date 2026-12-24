import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { is } from "drizzle-orm";
import { SQLiteRaw } from "drizzle-orm/sqlite-core/query-builders/raw";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as schema from "../../../db/schema";
import { devFixtures } from "../../../db/dev-fixtures";
import type { Db } from "../db";

// jsdomの環境ではnew URL(…, import.meta.url)がファイルを指さないため、パスで指定する。
const migrationsDir = join(import.meta.dirname, "../../../db/migrations");

const migrationStatements = (select: (name: string) => boolean) =>
  readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql") && select(name))
    .sort()
    .flatMap((name) =>
      readFileSync(join(migrationsDir, name), "utf8")
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .filter(Boolean),
    );

export const applyMigrations = (sqlite: DatabaseSync, select: (name: string) => boolean) => {
  for (const statement of migrationStatements(select)) sqlite.exec(statement);
};

// D1はLIKEのパターンが50バイトを超えるとエラーにするが、node:sqliteの上限は緩く、テストで見逃す。
// 利用者の入力をLIKEで照合する実装に戻らないよう、テスト用DBではLIKEそのものを失敗させる。
const forbidLike = (sqlite: DatabaseSync) =>
  sqlite.function("like", { varargs: true }, () => {
    throw new Error("D1のLIKEは50バイトまでのため使わない（matchesTextを使う）");
  });

// 本番のD1と同じスキーマを、メモリ上のSQLiteに生成済みのマイグレーションで作る。
// D1と同様に、外部キーを有効にし、batchを1つのトランザクションとして実行する。
// beforeQueryは、読み取りと書き込みの間に別の操作を割り込ませるテストに使う（batch内の文には呼ばない）。
// batchの直前に割り込ませるときは、含まれる文を受け取るbeforeBatchを使う。
export const createTestDb = (
  options: {
    failOn?: RegExp;
    beforeQuery?: (sql: string) => Promise<void>;
    beforeBatch?: (sqls: string[]) => Promise<void>;
  } = {},
) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  applyMigrations(sqlite, () => true);
  forbidLike(sqlite);

  const run = (sql: string, params: unknown[], method: string) => {
    if (options.failOn?.test(sql)) throw new Error("simulated database failure");
    const statement = sqlite.prepare(sql);
    const values = params as Array<null | number | bigint | string>;
    if (method === "run") {
      statement.run(...values);
      return { rows: [] as unknown[] };
    }
    statement.setReturnArrays(true);
    const rows = statement.all(...values) as unknown as unknown[][];
    // drizzleのproxyは、get()で該当なしの場合にundefinedを期待する。
    return { rows: (method === "get" ? rows[0] : rows) as unknown[] };
  };

  const db = drizzle(
    async (sql, params, method) => {
      await options.beforeQuery?.(sql);
      return run(sql, params, method);
    },
    async (queries) => {
      await options.beforeBatch?.(queries.map((q) => q.sql));
      sqlite.exec("BEGIN");
      try {
        const results = queries.map((q) => run(q.sql, q.params, q.method));
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    { schema },
  ) as unknown as Db;

  // DrizzleのD1ドライバーは、引数を持つdb.run(sql)などをbatchで実行できない。テストだけ通るのを防ぐ。
  const batch = db.batch.bind(db);
  db.batch = ((queries: Parameters<typeof batch>[0]) => {
    if (queries.some((query) => is(query, SQLiteRaw) && query.getQuery().params.length > 0))
      throw new Error("D1のbatchでは引数つきの生SQLを使えない（insert().select()などを使う）");
    return batch(queries);
  }) as unknown as typeof db.batch;

  return { db, sqlite };
};

const now = "2026-01-01T00:00:00.000Z";
export const otherUserId = "0190a000-0000-7000-8000-000000000002";
export const otherWorkspaceId = "0190a000-0000-7000-8000-000000000012";
export const otherWorkspaceProjectId = "0190a000-0000-7000-8000-000000000021";

// db/seed.tsと同じ開発用データに加え、権限・所属範囲の検証に使う別Workspaceと別ユーザーを作る。
export const seedTestDb = (sqlite: DatabaseSync) => {
  const exec = (sql: string, ...params: Array<string | null>) => sqlite.prepare(sql).run(...params);
  exec(
    "INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)",
    devFixtures.userId,
    "開発ユーザー",
    "dev@example.com",
    now,
    now,
  );
  exec(
    "INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)",
    otherUserId,
    "他のユーザー",
    "other@example.com",
    now,
    now,
  );
  exec(
    "INSERT INTO workspaces (id,name,created_at,updated_at) VALUES (?,?,?,?)",
    devFixtures.workspaceId,
    "開発用",
    now,
    now,
  );
  exec(
    "INSERT INTO workspaces (id,name,created_at,updated_at) VALUES (?,?,?,?)",
    otherWorkspaceId,
    "別のワークスペース",
    now,
    now,
  );
  exec(
    "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    "0190a000-0000-7000-8000-000000000011",
    devFixtures.workspaceId,
    devFixtures.userId,
    "owner",
    now,
    now,
  );
  exec(
    "INSERT INTO memberships (id,workspace_id,user_id,role,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    "0190a000-0000-7000-8000-000000000013",
    otherWorkspaceId,
    otherUserId,
    "owner",
    now,
    now,
  );
  exec(
    "INSERT INTO projects (id,workspace_id,name,created_at,updated_at) VALUES (?,?,?,?,?)",
    devFixtures.projectId,
    devFixtures.workspaceId,
    "学習",
    now,
    now,
  );
  exec(
    "INSERT INTO projects (id,workspace_id,name,created_at,updated_at) VALUES (?,?,?,?,?)",
    otherWorkspaceProjectId,
    otherWorkspaceId,
    "別",
    now,
    now,
  );
  exec(
    "INSERT INTO roadmaps (id,project_id,workspace_id,name,description,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    devFixtures.roadmapId,
    devFixtures.projectId,
    devFixtures.workspaceId,
    "はじめてのロードマップ",
    null,
    devFixtures.userId,
    now,
    now,
  );
  exec(
    "INSERT INTO labels (id,workspace_id,name,color,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    devFixtures.labelId,
    devFixtures.workspaceId,
    "基礎",
    "#3B82F6",
    now,
    now,
  );
};
