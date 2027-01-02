// sTLA+（https://github.com/vjeux/stlaplus、MIT）の TLC で TLA+ の仕様を検査する。
// npm にないため、版と sha256 を固定して GitHub Releases から取得し、node_modules/.cache に置く。
// 使い方: node scripts/stla.mjs <仕様.tla> [TLC の引数...]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";

const VERSION = "1.57.0";
// 版を上げるときは、すべての環境の配布物を取得して、sha256 を書き換える。
const SHA256 = {
  "linux-x86_64": "ddca1241c9b22038ef55ab3b6ade3c2315b0f907c27e865a645c6189cad54bbb",
  "linux-arm64": "9c53366d6f60d170fc1f92ee9c7457cd57c457e7b1b298be059d89a79e81c028",
  "macos-x86_64": "5e6d8720091432286b51f2ada0e1a4aec2c66b6e77a0ac821d45883fb5cf337a",
  "macos-arm64": "a117cf247da9590dfd9198073954749dc53a2e3d8c34f3e94e0970e3f65f3ab1",
};

const fail = (message) => {
  console.error(`sTLA+ の検査はできていません。${message}`);
  process.exit(1);
};

const os = { linux: "linux", darwin: "macos" }[process.platform];
const arch = { x64: "x86_64", arm64: "arm64" }[process.arch];
const platform = `${os}-${arch}`;
const expected = SHA256[platform];
if (!expected) {
  fail(
    `この環境（${process.platform}-${process.arch}）には対応していません（Linux か macOS が必要です）。`,
  );
}

const root = resolve(import.meta.dirname, "..");
const cache = join(root, "node_modules/.cache/stla");
const install = join(cache, `${VERSION}-${platform}`);
const binary = join(install, "stla/stla");

const run = (command, args, message) => {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) fail(message);
};

if (!existsSync(binary)) {
  mkdirSync(cache, { recursive: true });
  const work = mkdtempSync(join(cache, "download-"));
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  const archive = join(work, "stla.tar.gz");
  const url = `https://github.com/vjeux/stlaplus/releases/download/v${VERSION}/stla-${platform}.tar.gz`;
  run(
    "curl",
    ["--fail", "--location", "--silent", "--show-error", "--proto", "=https", "-o", archive, url],
    `取得に失敗しました: ${url}`,
  );
  const actual = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (actual !== expected) {
    fail(`取得したファイルの sha256 が違います。\n  期待: ${expected}\n  実際: ${actual}`);
  }
  const extracted = join(work, "out");
  mkdirSync(extracted);
  run("tar", ["-xzf", archive, "-C", extracted], "展開に失敗しました。");
  // 並列に実行して先に置かれていれば、そちらを使う。
  try {
    renameSync(extracted, install);
  } catch (error) {
    if (!existsSync(binary)) throw error;
  }
}

const [spec, ...args] = process.argv.slice(2);
if (!spec) fail("仕様のファイルを指定してください: node scripts/stla.mjs <仕様.tla>");

// Java の指定は stla と食い違うため外す。日本語のパスでも読めるように、文字コードを UTF-8 にする。
const env = { ...process.env, LC_ALL: os === "macos" ? "en_US.UTF-8" : "C.UTF-8" };
delete env.JAVA_TOOL_OPTIONS;
delete env._JAVA_OPTIONS;

const result = spawnSync(
  binary,
  [
    "tlc",
    "-workers",
    "auto",
    "-noGenerateSpecTE",
    "-metadir",
    join(cache, "states", basename(spec, ".tla")),
    ...args,
    basename(spec),
  ],
  { cwd: dirname(resolve(spec)), env, stdio: "inherit" },
);
// 11〜13 は、性質の違反。
if (result.error) fail(`起動できませんでした: ${result.error.message}`);
process.exit(result.status ?? 1);
