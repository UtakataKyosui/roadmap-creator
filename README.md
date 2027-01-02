# roadmap-creator

+自分や知り合いが学習を行うためのRoadmapを作成するためのWebアプリケーション

## Issue・PRの作成

用途別テンプレートとOpenPencil / MCPを使ったデザイン・実装の進め方は、[コントリビューションガイド](docs/contributing.md)を参照。

## バックエンドとローカル開発

API サーバーは TanStack Start のサーバールート、DB は Cloudflare D1（Drizzle）。DB 選定の理由、ローカル起動、マイグレーション、seed の手順は [`docs/backend.md`](docs/backend.md) を参照。

## Agentic Engineering のツール

tla-ts、react-tla、OpenSpec、AEL の用途とコマンドは [`docs/agentic-engineering.md`](docs/agentic-engineering.md) を参照。

Claude Code で開くと有効になる Mod と、起動前に必要な `PATH` の設定は [`docs/claude-mods.md`](docs/claude-mods.md) を参照。

Codex に PR のレビューを頼む方法と観点は [`docs/code-review.md`](docs/code-review.md) を参照。

コーディングエージェント向けの Skill の一覧と更新手順は [`docs/agent-skills.md`](docs/agent-skills.md) を参照。

## API 契約

画面構成と操作仕様は [`docs/phase1-screens.md`](docs/phase1-screens.md)、検証・CI/CDと配備手順は [`docs/deployment.md`](docs/deployment.md) を参照。
全検証は `vp run verify`。配備コマンド `vp run void:deploy` も同じ検証を先に実行する。

API 契約の正本は [`openapi/openapi.yaml`](openapi/openapi.yaml)（OpenAPI 3.1）。型、Zod スキーマ、TanStack Query のクエリ／ミューテーションは、すべてこのファイルから [Orval](https://orval.dev) で生成する。API の型は手書きしない。

| コマンド            | 内容                                                                        |
| ------------------- | --------------------------------------------------------------------------- |
| `pnpm api:lint`     | 仕様を検証する（Redocly、設定は `redocly.yaml`）                            |
| `pnpm api:generate` | `src/api/generated/` と `packages/api-contract/src/` を再生成する           |
| `pnpm db:check`     | スキーマとマイグレーションのずれがないことを確認する（CI でも実行）         |
| `pnpm api:check`    | 再生成して、コミット済みの生成物との差分がないことを確認する（CI でも実行） |

### 仕様を変更するとき

1. `openapi/openapi.yaml` を編集する
2. `pnpm api:lint` で仕様を検証する
3. `pnpm api:generate` で再生成し、生成物を仕様と同じコミットに含める

`src/api/generated/` と `packages/api-contract/src/` は直接編集しない。生成物は Orval が書き出した後に `vp fmt` で整形されるため、再生成しても差分は出ない。

### 構成

| パス                                | 内容                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `src/api/generated/endpoints/`      | タグごとの API クライアントと `useXxx` フック、`getXxxQueryKey`                                                          |
| `packages/api-contract/src/models/` | TypeScript の型（`@roadmapper/api-contract/models`）。サーバー・ドメインロジックと共有する契約                           |
| `packages/api-contract/src/zod/`    | Zod スキーマ（`@roadmapper/api-contract/zod/<tag>/<tag>.zod`）                                                           |
| `src/api/http.ts`                   | 共通 HTTP 層（手書き）。Cookie の送信（SSR 時は受信した Cookie を転送）、サーバー側の絶対 URL 化、エラーの `ApiError` 化 |

### 規約

- 更新系の PATCH は部分更新。項目の省略は据え置き、`null` は未設定化を表す
- 更新は `version` で楽観ロックし、不一致は 409（`version_conflict`）を返す
- 一覧のうちタスクだけがカーソル式ページングを持つ
- エラーは共通の `Error`（`code` / `message` / `details`）で返す。画面は `code` で文言を決める
- QueryKey は生成される `getXxxQueryKey` を使う。URL に `workspaceId` と `roadmapId` が入るため、キーに自然に反映される
- サーバー側レンダリング時の API オリジンは環境変数 `API_ORIGIN`（既定 `http://localhost:3000`）で指定する。`env.ts` に宣言し `void/env` から読む（Worker 内では `process.env` に値が入らない）。本番は `void secret put API_ORIGIN` で設定する

### 画面からの使い方

- `src/api/query-client.ts`: QueryClient の生成。再試行するのはネットワーク失敗と 5xx のみ（2 回まで）。4xx、検証エラー、不正な JSON は再試行しない。更新系は再試行しない。`src/router.tsx` で生成し、TanStack Router の SSR 連携（`@tanstack/react-router-ssr-query`）で Provider とハイドレーションを設定している
- `packages/domain/src/validation.ts`（`@roadmapper/domain/validation`）: `parseResponse` で応答を Zod 検証し、契約違反は `ResponseValidationError` を投げる。生成クライアントには組み込まれていないため、呼び出し側が明示的に使う。`startDate <= dueDate` のような生成できない横断検証（作成は `CreateTaskInput`、部分更新は現在のタスクの日付を渡す `updateTaskInputFor(current)`）もここに置く（送信前にフォームで使う）
- `src/api/cache.ts`: 作成・更新・移動・削除後の `invalidateTasks`、ログアウト時の `clearUserCache`

## WebMCP

対応するブラウザーでは、ロードマップ画面をAIから参照・作成・更新できます。仕様と確認手順は [docs/webmcp.md](docs/webmcp.md) を参照してください。

## リモートMCP

Claude などのAIから、画面を開かずにロードマップを参照し、タスクを作成・更新できます。つなぎ方、ツール、確認手順は [docs/mcp.md](docs/mcp.md) を参照してください。

## パッケージ境界

ルートがアプリ本体です。`packages/api-contract` は生成された型と Zod、`packages/domain` は純粋なロジック、`packages/ui` は表示部品を持ちます。依存は API 契約 → domain → UI → アプリの順に利用され、逆方向の参照を lint と `ael:check`（相対パスの import）で禁止します。各パッケージは非公開で、TypeScript ソースを直接 export します。

`packages/domain/src/document` は、各自の Google Drive に保存する文書（Yjs）の形式と操作です。画面からはまだ使っていません（[設計](openspec/changes/sync-workspaces-with-google-drive/design.md)）。

`packages/google-drive` は Google Drive のファイルの読み書きと同期だけを担い、ほかのパッケージには依存しません。アプリからは `src/sync` が使い、文書を端末と Drive に保存し、同時に開いているメンバーと揃えます（中継は `src/worker.ts`）。画面はまだ切り替えておらず、いま動くのはログアウト時の未保存の確認と消去だけです。使い方は [パッケージの README](packages/google-drive/README.md) を参照してください。

`packages/kanban` はカンバンの移動（列の並び、ドラッグ、失敗と再試行）を担う、見た目を持たない React フックです。移動の実行には Effect を使います。ほかのパッケージには依存せず、タスクやロードマップを知らないので、npm に公開できる形にしています（まだ公開していません）。使い方は [パッケージの README](packages/kanban/README.md) を参照してください。

`packages/kanban-ui` は、その見た目とドラッグ（dnd-kit）を担う shadcn/ui の部品で、ルートの `registry.json` から shadcn CLI で配ります。`packages/ui` の `Button` と `cn` だけを使い（レジストリでは利用側のものに置き換わります）、アプリの内容は知りません。アプリのステップ一覧（ボード）で使っています。詳しくは [パッケージの README](packages/kanban-ui/README.md) を参照してください。

移動と import の再適用、PR のマージ順は [workspace 移行手順](docs/workspace-migration.md) を参照してください。
