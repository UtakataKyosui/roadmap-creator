import { defineConfig } from "void/config";

// 本番環境。配備時に prepare-deployment.mjs がルートへコピーする。
// cloudflare は void.lock.json の resolved と一致させる（docs/deployment.md）。
export default defineConfig({
  cloudflare: {
    account_id: "a5fe722b1d3ed1cb2dd9665abafcd39e",
    name: "roadmapper-prod",
    // 中継のWebSocketを画面とAPIより先に受ける入口（src/worker.ts）。
    main: "./src/worker.ts",
    compatibility_date: "2026-02-24",
    workers_dev: true,
    preview_urls: false,
    routes: [],
    assets: { binding: "ASSETS" },
    observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
    durable_objects: { bindings: [{ name: "WORKSPACE_RELAY", class_name: "WorkspaceRelay" }] },
    // 配備した項目は、消したり並べ替えたりしない。
    migrations: [{ tag: "v1", new_sqlite_classes: ["WorkspaceRelay"] }],
    d1_databases: [
      {
        binding: "DB",
        database_name: "roadmapper-prod-db",
        database_id: "cb341d67-a281-4dff-aed5-f66d63594764",
        migrations_dir: "./db/migrations",
      },
    ],
  },
  routing: { isr: false },
});
