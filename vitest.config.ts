import { defineConfig } from "vite-plus";

// アプリ用のvite.config.tsはvoidとTanStack Startのプラグインを読み込むため、テストでは使わない。
export default defineConfig({
  resolve: { tsconfigPaths: true },
  // jsdomの環境はブラウザー向けに解決するため、テスト用DBのnode:sqliteはNodeに読ませる。
  plugins: [
    {
      name: "external-node-sqlite",
      enforce: "pre",
      resolveId: (id) => (id === "node:sqlite" ? { id, external: true } : undefined),
    },
    // Workersの中にだけあるモジュール。知らせの中身は、確かめるテストがvi.mockで置き換える。
    {
      name: "cloudflare-workers",
      enforce: "pre",
      resolveId: (id) => (id === "cloudflare:workers" ? "\0cloudflare:workers" : undefined),
      load: (id) =>
        id === "\0cloudflare:workers"
          ? "export const env = { WORKSPACE_RELAY: { getByName: () => ({ recheck: async () => {} }) } };"
          : undefined,
    },
  ],
  test: {
    environment: "node",
    // forksのコード転送用一時ファイルで起きるENOENTを避け、スレッド間で直接渡す。
    pool: "threads",
    // 画面の操作テスト（.test.tsx）は、ファイル先頭でjsdomを指定する。
    include: ["src/**/*.test.{ts,tsx}", "packages/*/src/**/*.test.{ts,tsx}"],
  },
});
