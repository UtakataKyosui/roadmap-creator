import { spawnSync } from "node:child_process";

// db/schema.ts とマイグレーションの一致を調べる。void db generate は、列の改名のように
// 対話が必要なときに失敗しても終了コード0を返すため、「差分なし」の出力があるときだけ通す。
const { stdout, stderr, status, error } = spawnSync("void", ["db", "generate"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
});
if (error) throw error;
process.stdout.write(stdout);
process.stderr.write(stderr);
if (status !== 0 || !stdout.includes("No schema changes")) {
  throw new Error(
    "db/schema.ts differs from db/migrations. Run `vp run db:generate`, review and commit the files.",
  );
}
