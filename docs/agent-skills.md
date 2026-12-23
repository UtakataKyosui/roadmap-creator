# Agent Skills

コーディングエージェントが作業中に読む手順書。正本は `.agents/skills/<name>/` に置き、Claude Code 向けに `.claude/skills/<name>` から相対シンボリックリンクを張る。

| Skill                                | 使う場面                           | 出所と版                                                                                                 | 管理方法 | ライセンス                      |
| ------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------- | -------- | ------------------------------- |
| `design-taste-frontend`              | 画面の見た目を作る、直す、批評する | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) `v2.6.0`（配布 ZIP の compact 版）       | vendored | MIT（同梱フォントは各 OFL.txt） |
| `react-best-practices`               | React コンポーネントや hook を書く | [Facta-Dev/beautiful-react](https://github.com/Facta-Dev/beautiful-react) `6d66582`                      | vendored | MIT                             |
| `react-review`                       | React の差分をレビューする         | 同上                                                                                                     | vendored | MIT                             |
| `typescript-best-practices`          | TypeScript を書く、整理する        | [LioRael/BeautifulTypeScript](https://github.com/LioRael/BeautifulTypeScript) `547f827`（`evals/` 除く） | vendored | MIT                             |
| `typescript-review`                  | TypeScript の差分をレビューする    | 同上                                                                                                     | vendored | MIT                             |
| `tla`                                | tla-ts でモデルを書いて検査する    | [aidenybai/tla-ts](https://github.com/aidenybai/tla-ts) タグ `tla@0.0.22` の `skills/tla`                | vendored | MIT                             |
| `react-tla`                          | React の挙動の根拠を調べる         | `@0no-co/react-tla` 0.0.1 パッケージ内                                                                   | pnpm     | MIT                             |
| `openspec`、`openspec-*`（計7つ）    | 変更の提案、適用、仕様の同期       | `@fission-ai/openspec` 2.4.2 が生成                                                                      | 生成     | MIT                             |
| `ael`                                | `.ael/` の境界を確認する           | `@0xff-ai/ael` 0.2.0 が生成                                                                              | 生成     | パッケージに従う                |
| `void`、`migrate-cloudflare-to-void` | Void の CLI と移行                 | `void` パッケージ内                                                                                      | pnpm     | パッケージに従う                |
| `react-start`                        | TanStack Start の API              | `@tanstack/react-start` パッケージ内                                                                     | pnpm     | パッケージに従う                |
| `stitch`                             | Stitch でのデザイン作業            | 以前からコミット済み。`.claude/skills` にはリンクがなく、Claude Code からは自動で見つからない            | vendored | -                               |

- **vendored**: 上流のファイルをそのままコミットしている。整形、lint、`ael check`（[`.ael/kcl.mod`](../.ael/kcl.mod) の `ignore`）の対象外
- **生成**: 各ツールが書き出したファイルをコミットしている。手で直さず、ツールで作り直す
- **pnpm**: `pnpm install` がパッケージ内の Skill へ `pnpm-*` のリンクを張る。リンクはコミットしない。対象は [`pnpm-workspace.yaml`](../pnpm-workspace.yaml) の `permissions` に書く

## このリポジトリの決まりを優先する

外部の Skill は一般向けに書かれている。食い違うときは、[`AGENTS.md`](../AGENTS.md)、`vite.config.ts` の lint 設定、`docs/`、[パッケージ境界](../README.md#パッケージ境界)が優先する。Skill 内に「例外なし」と書かれた規則があっても同じ。

- 検査は `vp check`、`vp run test --run`、`vp run build`。このリポジトリでは `devEngines` の指定により `npx` が失敗する。Skill に `npx tsc`、`npx eslint`、`npx vitest` とあっても使わない。ESLint や Oxlint の追加インストールもしない
- `ael` と `openspec` は `pnpm ael`、`pnpm openspec` で実行する
- `react-best-practices` と `react-review` は Facta 社の構成（View → ViewModel → SDK、ページ単位の i18n、ブランドトークン、D3、独自の lint 設定）を前提にしている。このアプリはその構成ではないので、層の規則や `PLAYBOOK_*` への参照は適用しない。React 一般の指摘だけを使う
- `react-review` の `ocr`（Open Code Review）は任意の外部 CLI で、導入していない。`ocr review` は差分を外部の LLM に送り、`ANTHROPIC_AUTH_TOKEN` などを使うため、このリポジトリでは実行しない
- `ael` Skill は `ael check --yes` を自分で付けないよう指示している。[`agentic-engineering.md`](agentic-engineering.md) の `--yes` は、人が仕様の変更を確認した後の手順

## 使うときの注意

- `design-taste-frontend` のスクリプトは Node 22 以上で動く。画面の確認（`look.mjs` など）には Chrome、Edge、Chromium のどれかが必要。確認するページのスクリプトは通信できるので、信頼できる手元のページだけを対象にする。出力は `.taste-skill/`（コミットしない）。付属の Claude Stop hook は配布 ZIP に含まれず、使っていない
- `tla` は実行前に `https://tla-ts.com/llms.txt` のドキュメントを読むよう指示している。取得できない環境では `pnpm tla -help` と検査の出力に従う。`statechart.ts` が作る `chart.html` は jsDelivr からフォントを読み込む
- `react-best-practices` には、配布元にしかないファイル（`lints/`、`examples/`、`react-port`）への言及がある。このリポジトリにはない
- `react-best-practices` の `references/react-19.md` は `<title>` が複数ある場合に最も深いものが勝つと書いているが、React の公式ドキュメントではブラウザの挙動は未定義
- `typescript-*` の `evals/`（保守者向けの評価ケース）は入れていない。`SKILL.md` に残る `evals/` への言及は無視してよい

## 上流からの変更

- `tla`: このリポジトリで動くように、`SKILL.md` の `npx tla` を `pnpm tla` に、`statechart.ts` が起動する `npx tla` を `pnpm exec tla` に変えた
- `beautiful-react`、`BeautifulTypeScript`、`tla`: 配布元のルートの `LICENSE` を各 Skill のディレクトリに置いた
- ほかの vendored ファイルは上流と同一

## 更新手順

上流の差分とスクリプトを読んでから入れ替える。取得は空の一時ディレクトリで行う。

- `design-taste-frontend`: [リリース](https://github.com/Leonxlnx/taste-skill/releases)から `design-taste-frontend-<版>.zip` と `SHA256SUMS.txt` を取得し、`sha256sum -c --ignore-missing SHA256SUMS.txt` で確認して展開したディレクトリと置き換える。リポジトリ全体（約120MB）はコピーしない
- `react-*`、`typescript-*`: 配布元を clone して対象コミットの `skills/<name>/` をコピーし、`LICENSE` を添える。`typescript-*` は `evals/` を除く
- `tla`: `tla` の版を上げるときに、同じ版のタグの `skills/tla/` と `LICENSE` をコピーし、上の変更を入れ直す
- OpenSpec: `pnpm openspec update`
- AEL: `pnpm ael setup --yes --skills all --no-serve --no-daemon`。`.claude/skills/ael` がリンクのまま残り、`.ael/` が変わらないことを確認する
- pnpm で管理するもの: パッケージを更新して `pnpm install`

更新後は、この表の版と commit を直す。

## 入れていないもの

| Skill                                       | 理由                                                             |
| ------------------------------------------- | ---------------------------------------------------------------- |
| beautiful-react の `landing-assets`         | 有料の画像生成 API を使う                                        |
| beautiful-react の `react-port`             | 移植する Vue や Angular などのコードがない                       |
| beautiful-react と BeautifulTypeScript の他 | 実装とレビュー以外の用途は、必要になってから追加する             |
| taste-skill の full kit と Stop hook        | 約120MB あり、hook は入れない方針                                |
| taste-skill の `taste-copywriting`          | 同じ執筆ガイドが `design-taste-frontend` の `references/` にある |
