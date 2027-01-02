<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Imports

Import `defineConfig` from `vite-plus` in `vite.config.ts`. Import test APIs from `vite-plus/test`, for example `import { describe, expect, it } from 'vite-plus/test'`, not from `vitest`. A single `vite-plus` install provides them.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

## このプロジェクトの基本原則

自分や知り合いが学習を進めるための、ロードマップを作る Web アプリ。少人数で使う前提で、仕組みを増やしすぎない。

- **正本は1か所に置く。** API の契約は `openapi/openapi.yaml`（型、Zod、クライアントは生成し、手で直さない）、DB の構造は `db/schema.ts`、変更の仕様は `openspec/`、境界は `.ael/`。
- **依存は一方向にする。** `api-contract` ← `domain` ← `ui` ← アプリ。`google-drive` はアプリだけが使い、ほかのパッケージに依存しない。業務の決まりは、画面に依存しない純粋な関数として `domain` に置く。
- **`.ael/` の変更は、オーナーの承認を得てから行う。**
- **利用者の入力と変更を黙って失わせない。** 同時の更新を検出し、失敗しても入力を残し、次にできることを画面に示す。元に戻せない操作は、失われるものを示して確認する。
- **事実だけを表示する。** 読み込み中、0件、取得失敗を区別し、確かめていないことを「保存済み」「共有済み」と書かない。
- **権限はサーバーで確かめる。** 画面での確認は補助とする。役割と操作の対応は `packages/domain/src/permissions.ts` に集める。
- **秘密と個人の情報を残さない。** このリポジトリは公開なので、秘密値、メールアドレス、未修正の脆弱性を、コード、Issue、PR、ログに書かない。
- **画面は 1440px と 375px、キーボード操作で確かめる。** 状態は、色だけでなくアイコンと文言でも区別する。
- **新しい見た目や操作は、デザインを決めてから実装する**（[`docs/contributing.md`](docs/contributing.md)）。

文書、コメント、画面の文言は日本語で書く。Claude Code 向けの作業の決まりは [`.claude/rules/`](.claude/rules/) に置く。

## Code Review Rules

PR は、最新のコミットで Codex のレビューを受け、指摘に対応してからマージする（[`docs/code-review.md`](docs/code-review.md) の「必ず守ること」）。

PR をレビューするときは、先に [`docs/code-review.md`](docs/code-review.md) を読み、対象ごとの観点に沿う。

- 指摘は日本語で書き、起きる条件、利用者への影響、該当する行を示す。
- その PR が持ち込んだ問題だけを指摘する。積み上げた PR では、base のブランチとの差分だけを見る。
- 次を優先する: 変更や入力が黙って失われる、同時の更新を上書きする、権限をサーバーで確かめていない、秘密値や個人の情報が漏れる、事実と違う「保存済み」「共有済み」、キーボードで操作できない。
- 秘密値や個人の情報を見つけたら、値は書き写さず、場所と種類だけを書く。
- 整形、lint、型、境界など、CI が調べる点と、好みの書き換えは指摘しない。

## Agent Skill の指示より、このリポジトリの決まりを優先する

Agent Skill の助言がこのリポジトリの決まり（AGENTS.md、`vite.config.ts` の lint 設定、`docs/`、パッケージ境界）と食い違うときは、リポジトリの決まりを優先する（詳しくは [`docs/agent-skills.md`](docs/agent-skills.md)）。
