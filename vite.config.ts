import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import path from "path";
import { defineConfig, lazyPlugins } from "vite-plus";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { voidPlugin } from "void";

// packagesからアプリ（@/ = src/）は参照できない。
const appImports = {
  group: ["@/**"],
  message: "packagesからアプリのファイルは参照しない。必要なものはパッケージへ移す。",
};

export default defineConfig({
  // pnpm workspaceのルートがアプリ本体のため、vp dev/build/previewの対象をルートに固定する。
  defaultPackage: ".",
  staged: {
    "*": "vp check --fix",
  },
  // .claude/skills は .agents/skills へのリンク。辿って検査や整形をしないように両方を除く。
  fmt: { ignorePatterns: [".agents/**", ".claude/skills/**"] },
  lint: {
    ignorePatterns: [
      // shadcn CLI が利用側の別名に書き換えるファイル。このリポジトリでは解決できない。
      "packages/kanban-ui/registry/**",
      "src/api/generated/**",
      "packages/api-contract/src/**",
      ".agents/**",
      ".claude/skills/**",
    ],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    // パッケージの依存は api-contract ← domain ← ui ← アプリ の一方向に保つ。
    // google-driveとkanbanはどのパッケージにも依存せず、アプリだけが使う。
    // kanban-uiは、uiのButtonとcnだけを使う（レジストリでは利用側のものに置き換わる）。
    overrides: [
      {
        files: ["packages/**"],
        rules: { "no-restricted-imports": ["error", { patterns: [appImports] }] },
      },
      {
        files: ["packages/google-drive/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                appImports,
                {
                  regex:
                    "^(react|react-dom|@roadmapper/(api-contract|domain|ui|kanban|kanban-ui)|@tanstack/[^/]+|void)(/.*)?$",
                  message:
                    "google-driveはDriveの読み書きだけを担い、画面やアプリの内容を知らない。",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["packages/kanban/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                appImports,
                {
                  regex: "^(@roadmapper/[^/]+|@tanstack/[^/]+|void)(/.*)?$",
                  message: "kanbanは公開できる汎用の部品で、アプリの内容を知らない。",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["packages/kanban-ui/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                appImports,
                {
                  regex:
                    "^(@roadmapper/(api-contract|domain|google-drive|kanban)|@tanstack/[^/]+|void)(/.*)?$",
                  message:
                    "kanban-uiは公開できる画面の部品で、アプリの内容を知らない。boardの型は自分で定義する。",
                },
              ],
            },
          ],
        },
      },
      // テストでは、本物の useKanban と組み合わせて確かめる。
      {
        files: ["packages/kanban-ui/**/*.test.tsx"],
        rules: { "no-restricted-imports": ["error", { patterns: [appImports] }] },
      },
      {
        files: ["packages/domain/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                appImports,
                {
                  regex: "^(react|react-dom|@roadmapper/(ui|google-drive|kanban|kanban-ui))(/.*)?$",
                  message: "domainは画面に依存しない純粋なロジックに限る。",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["packages/ui/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                appImports,
                {
                  group: ["@tanstack/**", "void", "void/**", "@roadmapper/google-drive/**"],
                  message:
                    "uiは表示だけを担い、ルーティング・データ取得・サーバー機能はアプリに置く。",
                },
              ],
            },
          ],
        },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
  server: {
    port: 3000,
  },
  resolve: {
    tsconfigPaths: true,
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  plugins: lazyPlugins(() => [
    voidPlugin(),
    tailwindcss(),
    tanstackStart({
      srcDirectory: "src",
    }),
    viteReact(),
  ]),
});
