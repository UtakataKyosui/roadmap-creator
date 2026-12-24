import { execFileSync } from "node:child_process";

// 引数は、生成物のディレクトリ（api:check と db:check が指定する）。
const generated = process.argv.slice(2);
if (generated.length === 0) throw new Error("Specify the generated directories to check");

// 検証でindexを変更しない。追跡済みの差分と新規生成ファイルの両方を検出する。
execFileSync("git", ["diff", "--exit-code", "HEAD", "--", ...generated], {
  stdio: "inherit",
});
const untracked = execFileSync(
  "git",
  ["ls-files", "--others", "--exclude-standard", "--", ...generated],
  { encoding: "utf8" },
);
if (untracked.trim()) throw new Error(`Commit newly generated files:\n${untracked}`);
