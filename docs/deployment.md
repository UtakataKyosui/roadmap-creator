# 配備とCI/CD（#19・#20）

現行workflowは手動実行。PR作成・更新時のpreviewとmainマージ時のprodを自動化する
後続計画は [自動配備設計](./automatic-deployment-design.md) を参照する。

## 担当とバージョン

Void 1.18.1 が Cloudflare Workers のアプリ、D1、binding、マイグレーション、配備履歴を管理する。
`cf` で同じWorker・D1を重複管理しない。Cloudflare AccessのポリシーやGitHub Environmentは管理者が別途設定する。
ローカルの同梱資料 `node_modules/void/docs/guide/deployment.md`、
`integrations/cloudflare.md`、`reference/cli/deploy.md` と `vp run void deploy --help` でコマンドを確認した。
Nodeは `.node-version`、pnpmは `package.json`、Void・Vite+はlockfileに固定する。

## 環境の分離

現在のルート設定のWorker名は `tanstack-start-example-basic`。既存の配備IDやDBを流用・変更しない。
Voidの直接Cloudflare配備は名前付き環境（`--env`）をサポートしない。
今後は `preview`（PRごとの検証用）と `prod`（本番用）の2種類に分ける。stagingは作らない。
独立したWorker、D1、API_ORIGIN、Access保護を用意し、
レビュー済みの `void.config.ts` と初回配備で得た `void.lock.json` を `deploy/<environment>/` に記録する。
環境別の設定・lockがない状態では手動CDも失敗する。

| 環境       | 配備単位       | URL・DB                                                     |
| ---------- | -------------- | ----------------------------------------------------------- |
| ローカル   | `vp run dev`   | localhost:3000、ローカルD1                                  |
| prod       | 承認済みWorker | 管理者が確定するHTTPS originと専用D1。本番OAuth検証後に公開 |
| PR preview | PR専用Worker   | `rm-<repository-id>-pr-<number>`、専用D1、Access保護        |

PRプレビューの作成・配備・削除は後述の承認手順で行う。設定未完了の状態では配備しない。

## 初回セットアップ（管理者の承認後）

1. `vp install --frozen-lockfile`、`vp run void prepare`、`vp run verify`。
2. 対象環境専用のチェックアウトで `vp run void connect --platform cloudflare`。
3. 環境別のWorker名とアカウント、Accessの対象ホスト・サービス認証を確定する。
   同一Worker/DBをpreviewとprodで共有しない。設定のD1 bindingとlockをレビューする。
   `workers_dev: true`、`routes: []` とし、`env.ts` のサーバー値は `vars` に書かない（[手動CD](#手動cd)）。
4. `vp run db:generate` でSQLを生成・レビューしてリポジトリに記録する。
5. 初回配備を明示的に承認し、Access保護の設定を確認してから `vp run void:deploy`。
   Voidが未適用マイグレーションを適用して配備する。出力のURLとWorker versionを保存する。
   この時点ではシークレットが未登録でログインできない（`API_ORIGIN` は `env.ts` の既定値の localhost、認証用の3項目は省略可能）。
6. 配備した同じチェックアウトで、[Workerのシークレット](#workerのシークレット) 4件を1件ずつ登録する。
7. 初回配備で確定した設定とlockを `deploy/prod/`（previewは後述のPR別ディレクトリ） に記録する。
   ローカルの認証状態や `.void/` キャッシュは記録しない。
8. GitHub EnvironmentのVariables・Secretsを設定し、[手動CD](#手動cd) で再配備して配備後の確認まで通す。

開発用ユーザーは開発ビルドに限定され、配備ビルドの匿名APIは401になる。
Accessを通過してもseedユーザーは有効にならない。#13のGoogle認証設定を各環境に用意する。
認証回避のために `import.meta.env.DEV` を配備で有効化しない。

## リモートMCPの公開パス

[リモートMCP](./mcp.md)のクライアントは自分のサーバーから接続するため、Accessのログイン画面を通れない。
使う環境では、次の7つのパスだけをAccessの対象から外す。ほかは保護したままにする。

| パス                                               | 外しても守られる理由                                   |
| -------------------------------------------------- | ------------------------------------------------------ |
| `/mcp`                                             | アプリがトークンを検証し、なければ401                  |
| `/.well-known/oauth-protected-resource`            | 接続先のURLだけを返す                                  |
| `/.well-known/oauth-protected-resource/mcp`        | 同上                                                   |
| `/.well-known/oauth-authorization-server/api/auth` | 同上                                                   |
| `/api/auth/oauth2/register`                        | クライアントの登録だけで、データは読めない             |
| `/api/auth/oauth2/token`                           | 本人が同意して得た認可コードか、更新用のトークンが要る |
| `/api/auth/oauth2/revoke`                          | 渡されたトークンを無効にするだけで、データは読めない   |

- ログイン（`/login`・`/api/auth/oauth2/authorize`）と同意画面（`/oauth/*`）は外さない。初めてつなぐ人はAccessも通る。
- つないだ後の `/mcp` と `token` はAccessを通らず、Accessのポリシーから外しただけでは接続は止まらない。
  - すぐに止めるには、アプリでもワークスペースから外す。発行済みのトークンでも、そのワークスペースは読み書きできなくなる。
  - その人の `oauth_refresh_tokens` を消すと、新しいトークンは出なくなる。発行済みのアクセストークンは、期限が切れるまで
    最大1時間使える。
- 前方一致で広く外さない。`/api/*` や `/.well-known/*` を外すと、ほかの経路も公開される。
- 設定後、未ログインで `/mcp` へのPOSTが401（`WWW-Authenticate` 付き）になり、`/` と `/api/workspaces` がAccessで
  遮断されることを確かめる。
- PRプレビューでは外さない。

## 招待メールの設定

招待メールは Cloudflare Email で送る（[backend.md](./backend.md#招待メール)）。差出人ドメインは未定で、
設定するまで本番ではメールを送らず、画面の招待 URL を共有する。リポジトリには架空のドメインを書かない。
手順の根拠は同梱の `node_modules/void/docs/guide/email/domains.md`（Your own Cloudflare account）。

1. 配備先アカウントの Cloudflare ゾーンに、自分が所有する送信ドメインを用意する。
   既存のメールに影響しないよう、`mail.example.com` のようなメール用サブドメインを推奨する。
2. このアプリは受信ハンドラー（`email/`）を持たないため、送信には Cloudflare Email Sending を使う。任意の宛先へ送るには
   Workers Paid プランと Email Sending の導入（onboarding）が必要。
3. `void cloudflare login` を使うか、`CLOUDFLARE_API_TOKEN` に配備の権限に加えて
   **Zone Read** と **Email Sending Edit** を付ける（Global API Key は使えない）。CIのSecretsのトークンにも付ける。
4. `deploy/prod/void.config.ts` に `email: { from: "<表示名> <<差出人アドレス>>" }` を `cloudflare` と並べて書く。
5. その設定と `deploy/prod/void.lock.json` をルートに置いた本番専用のチェックアウトで、
   `vp run void email setup --platform cloudflare` を実行し、`vp run void email status --platform cloudflare` で状態を確認する。
6. 更新された `void.lock.json`（`send_email` の `SEND_EMAIL` と `vars.__VOID_EMAIL_FROM` が入る）を
   `deploy/prod/` にコミットする。CDの配備前確認は、この2つが `email.from` と一致しなければ停止する。
   差出人を変えるときは、`email.from` を直して 5・6 をやり直す。
7. 送信ドメインの SPF・DKIM・DMARC を確認し、配備後に実際の招待を1通送って、届くことと認証結果を確認する。

PRプレビューはメールを送らない。`email.from` を設定せず、`send_email` を持つプレビュー設定は配備前に拒否する。

## CI

`Quality` は全PRとmainで、固定バージョン・frozen lockfileの依存導入、Void型生成、
`vp check`、パッケージの依存方向（`ael:check`）、OpenAPI lint、Orvalの生成差分、DBマイグレーションの作り忘れ（`db:check`）、実DBを使うテスト、型検査を含むビルドを実行する。
テストが0件なら失敗する。CIにCloudflare等の秘密情報は渡さない。
PRでは同じ参照の古い実行を取り消す（mainと配備からの呼び出しは取り消さない）。
`Workflow lint` が `.github/workflows/` の変更をactionlintで検査する。
使用するActionはコミットSHAで固定し、Dependabotが週次で更新PRを作る（Actions・npm）。

## 手動CD

`Deploy approved main commit` は書き込み権限者の `workflow_dispatch` 専用。
mainのコミットを選び、`prod`環境とマイグレーションを含むリリース承認を明示する。
品質チェック成功後、Environmentの認可を受け、現在のmainと一致するコミットだけを配備する。
GitHub Environmentが利用プランで承認者をサポートする場合はrequired reviewersとmain限定を設定する。
利用できない場合も、権限者による手動実行と承認入力が必須になる。
Environment変数は初期設定後に管理者が有効化する。自動で設定を変更する処理はない。

各EnvironmentのVariables:

- `DEPLOYMENT_READY=true`: 独立設定・lock・D1をレビュー済み。
- `ACCESS_READY=true`: URLとバージョンURLのアクセス制限を検証済み。
- `AUTH_READY=true`: prodで必須。Googleログイン（#13）の本番OAuth設定と認証テストを確認済み。
- `APP_URL`: クエリや認証情報を含まないHTTPS origin。prodは `https://<Worker名>.<CLOUDFLARE_WORKERS_SUBDOMAIN>.workers.dev`。
- `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_WORKERS_SUBDOMAIN`（workers.devサブドメイン。英小文字・数字・ハイフン）。

`void.config.ts` の `cloudflare` にはlockの `resolved` と同じ明示的なWorker名、アカウント、
`DB` binding（専用D1の名前とID）、`migrations_dir: "./db/migrations"` を記録する。
`env.ts` で宣言したサーバー値（`API_ORIGIN` など）は `cloudflare.vars`、`worker.vars`、lockの `vars` に書かない。
Voidは平文の `vars` にあると配備を中止するため（`node_modules/void/docs/guide/env-vars.md`）、配備前確認でも拒否する。
`vars` に置けるのはVoidが管理する `__VOID_` で始まる値（招待メールの差出人など）だけにする。
prodは workers.dev だけで公開するため `workers_dev: true`、`routes: []` とし、配備前確認はlockのWorker名と
`CLOUDFLARE_WORKERS_SUBDOMAIN` から作るURLが `APP_URL` と一致することを確認する。独自ドメインには未対応。
`cloudflare.observability` は `{ enabled: true, logs: { enabled: true, invocation_logs: false } }` にする（[ログの参照先](#ログの参照先)）。
`preview_urls: false` とし、未保護のバージョンURLを公開しない。バージョン確認にはmetadata bindingを使う。
配備前にルートの既存lock・prod・全PRのlock（旧案のstaging/production lockがあればそれも）と照合し、WorkerやD1の共有を拒否する。

Secrets:

- `CLOUDFLARE_API_TOKEN`: 対象アカウントのWorkers Scripts編集、D1等利用資源の読取・必要な作成更新権限。
- `CF_ACCESS_CLIENT_ID`、`CF_ACCESS_CLIENT_SECRET`: readiness/ヘルス確認用サービス認証。

### Workerのシークレット

Workerには環境ごとに次の4件をシークレットとして登録する。値をGit、配備記録、コマンド引数に残さない。

| 名前                   | 値                                                      |
| ---------------------- | ------------------------------------------------------- |
| `API_ORIGIN`           | その環境の `APP_URL` と同じHTTPS origin                 |
| `BETTER_AUTH_SECRET`   | 環境専用の32文字以上の乱数（`openssl rand -base64 32`） |
| `GOOGLE_CLIENT_ID`     | 環境専用のOAuthクライアント                             |
| `GOOGLE_CLIENT_SECRET` | 同上                                                    |

Googleの承認済みリダイレクトURIは、ログイン用の `<APP_URL>/api/auth/callback/google` と、
Driveの連携用の `<APP_URL>/drive/callback`。

### Google Driveの連携

環境ごとのGoogle Cloudのプロジェクトで、一度だけ設定する。

1. 「APIとサービス」→「ライブラリ」で **Google Drive API** を有効にする。
2. 「Google Auth Platform」→「データアクセス」で、スコープに `https://www.googleapis.com/auth/drive.file` を足す。
   Drive全体を扱う `drive` は足さない。
3. 「クライアント」で、ログインに使うOAuthクライアントに `<APP_URL>/drive/callback` を承認済みのリダイレクトURIとして足す。
4. 「対象」の公開ステータスを「本番環境」にする。「テスト中」では、連携が7日で切れる
   （[公式](https://developers.google.com/identity/protocols/oauth2)）。

Workerのシークレットは増えない。更新トークンは `BETTER_AUTH_SECRET` で暗号化してD1に置くため、
この値を替えると、全員が連携し直すことになる。

確認: ログインして連携し、`GET /api/me/drive-connection` が `{"status":"connected"}` を返すこと。
連携の画面はまだない。

対象環境の `void.config.ts` と `void.lock.json` をルートに置き、`vp run void connect --platform cloudflare` 済みの
チェックアウトで1件ずつ登録する。コマンドはルートの設定のWorkerを対象にするので、Worker名を先に確認する。
値は非表示の入力欄に入力する。

```sh
vp run void secret put API_ORIGIN
vp run void secret put BETTER_AUTH_SECRET
vp run void secret put GOOGLE_CLIENT_ID
vp run void secret put GOOGLE_CLIENT_SECRET
vp run void secret list
```

一括の `void secret sync` には失敗する不具合があるため使わない
（[調査記録](./void-secret-sync-investigation.md)）。再配備しても登録したシークレットは残る。
シークレットの値は読み出せないため、`API_ORIGIN` の登録忘れや誤りは配備後の確認で検出する。

prodとpreviewは別SecretsとDBを使う。秘密値をコード・Issue・ログに書かない。
forkのPRを `pull_request_target` で配備しない。
同一環境はconcurrencyで直列化し、実行中ジョブをキャンセルしない。
古いmainからの配備は拒否する。失敗時はGitHubのジョブ結果を確認し、再実行前に配備状態を見る。

### メンバー間の中継（Durable Object）

`void.config.ts` の `cloudflare` とlockに、`main`、`durable_objects`、`migrations` を書く。値は
`scripts/deployment-config.mjs` の `relayConfig` と同じにし、ルートと `deploy/prod/` が揃っていることを `deployment.test.ts` が確かめる。

- 配備したことのあるWorkerにクラスを足すと、Voidが `--atomic` を求めて配備を止めることがある。CDは付けないので、
  止まったら、対象のWorkerとコミットを示して承認を得てから、`vp run void deploy --platform cloudflare --atomic` を1度だけ実行する。
- クラスを足した配備より前の版には切り戻せない。中継だけを止めたいときは、前進する修正を配備する。
- 配備した `migrations` は、消したり並べ替えたりしない。変更は新しい `tag` で足す。
- 中継のURL（`/api/workspaces/*/relay`）はAccessの対象から外さない。
- Cloudflareへの実際の配備と、Durable Objectを持つプレビュー用Workerの削除は、まだ確かめていない。

## 確認、障害、切り戻し

`vp run void project status` でactive version、ログは[ログの参照先](#ログの参照先)で確認する。
配備後はAccessのサービス認証付きで `/__void/ready` の200と匿名 `/api/workspaces` の401を確認する。
続けて匿名の `/login` の `og:url` と `og:image` が `APP_URL` のoriginを指すことを確認する（`API_ORIGIN` から作る）。
一致しなければ `vp run void secret put API_ORIGIN` で登録し直し、CDを再実行する。
ログイン画面をヘルス成功と誤認しない。認証導入後は認証済み画面/APIのsmokeテストを追加する。
CDはサービス認証なしのreadinessがAccessで遮断されることも確認する。
ジョブサマリーに環境・コミット・URL・Worker versionとマイグレーション数を記録する。

失敗時は既存のactive versionを確認する。マイグレーションは配備前に適用されうるため、
アプリ失敗後もDBが更新済みの可能性がある。DBをリセット・seedせず、追加修正か前進マイグレーションを選ぶ。
旧コードと現行DBの互換性を確認した後、承認を受けて
`vp run void project rollback <previous-version>`。アプリの切り戻しはDBを復元しない（[DBの復元](#dbの復元)）。

### ログの参照先

| 見たいもの                   | 参照先                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| 過去のエラーと `console.*`   | Cloudflareダッシュボードの Workers & Pages → 対象Worker → Observability（Workers Logs）        |
| これから起きるログ           | `vp run void project logs --level error`（直接Cloudflare配備ではliveのtailで、過去分は出ない） |
| 配備・マイグレーションの出力 | GitHub Actionsの `Deploy approved main commit` / `Approved PR preview` のジョブログ            |

- `void.config.ts` の `cloudflare.observability` でWorkers Logsを有効にする。配備した後のログだけが残る。
- Workers Logsの保持は最長7日。調査に必要な行は期限内に控える（秘密値・個人情報は転記しない）。
- 招待URLのトークンがパスに入るため、リクエストURLを記録するinvocation logsは無効にする。
  成功したリクエストの一覧は残らない。エラーは `console.error` の出力で追う。

### DBの復元

D1のTime Travelで、配備先のDBを過去の時点へ戻す。保持はWorkers Freeで7日、Paidで30日。
期限を過ぎると復元できないので、データの欠損に気付いたら先に復元点を控える。
期限後は、打ち消すマイグレーションを新しく追加する。

- 復元点（bookmark）: `void deploy` は未適用のマイグレーションがあると、適用前に復元用の `void db restore --bookmark ...` を出力する。配備ジョブのログから控える。
- bookmarkがない場合は、戻したい時刻を `--timestamp 2026-10-16T09:30:00Z`（ISO 8601、`Z` かオフセット必須）で指定する。
- **復元はDB全体を置き換え、復元点より後の書き込みはすべて失われる。** 実行前に承認を受け、利用者の操作を止められるか確認する。

手順:

1. 対象環境の `void.config.ts` と `void.lock.json`（`deploy/<environment>/`）をルートに置いたチェックアウトを用意する。
   対象を取り違えないよう、Voidが表示するDB名を確認する。
2. 新しい版が配信中で旧スキーマに対応できないときは、先に `vp run void project rollback <previous-version> --platform cloudflare` でコードを戻す。
3. `vp run void db restore --bookmark <bookmark> --platform cloudflare`（または `--timestamp <iso-time>`）。
   確認に答える。`--yes` は確認を省くため、手作業では付けない。
4. 復元を取り消すコマンドが出力されるので控える。
5. 適用済みの記録も巻き戻り、次の配備で同じマイグレーションが再適用される。
   Voidが列挙するファイルのうち原因のものを、直すか取り除いてから配備する。
6. readiness、匿名APIの401、認証後の主要画面を確認し、実施内容を下の記録に残す。

出典: 同梱の `node_modules/void/docs/reference/cli/database.md`（`void db restore`）と `guide/deployment.md`。

#### 復元の試行記録（非本番）

状態: **未実施**。非本番の配備先が未設定のため、実環境では一度も試していない。上の手順は文書の確認だけに基づく。
試したら次を埋める（秘密値は書かない）。

| 項目                                   | 記録   |
| -------------------------------------- | ------ |
| 実施日時・実施者・承認者               | 未実施 |
| 対象環境・DB名                         | 未実施 |
| 指定した復元点（bookmarkかtimestamp）  | 未実施 |
| 復元前後のデータの確認結果             | 未実施 |
| 復元の取り消しと再配備の結果・所要時間 | 未実施 |

## PRプレビュー（#40）

`Approved PR preview` はmainからの `workflow_dispatch` のみで動作する。
書き込み権限者がPR番号とレビュー済みの完全なhead SHAを入力し、配備とマイグレーションを承認する。
fork PRは配備しない。`pull_request_target` は使わず、品質ジョブには配備Secretsを渡さない。
`preview` GitHub Environmentにrequired reviewers（対応プランの場合）、main限定、
`DEPLOYMENT_READY`、`ACCESS_READY`、アカウントID、workers.devサブドメイン、専用の配備・Access Secretsを設定する。

1. 管理者がプレビュー用アカウント（既存と同一でも専用資源必須）、workers.devサブドメインと
   `rm-<repository-id>-pr-<number>.<subdomain>.workers.dev` のAccess保護を確定する。
   この名前空間を他の用途に使わない。人のGoogleログイン用Accessポリシーとサービス認証を用意する。
2. **承認後にのみ**、レビュー済みmainのチェックアウトで `node scripts/provision-preview.mjs` を実行する。
   必須の非秘密環境変数は `GITHUB_REPOSITORY`、`GITHUB_REPOSITORY_ID`、`PR_NUMBER`、
   `DEPLOY_SHA`（レビュー済みhead SHA）、`DEPLOY_ACTOR`（承認した書き込み権限者）、
   `PREVIEW_ACTION=deploy`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_WORKERS_SUBDOMAIN`、
   `PREVIEW_APPROVED=true`、`ACCESS_READY=true`。`GH_TOKEN` と `CLOUDFLARE_API_TOKEN` は安全な認証手段で渡す。
   既存Worker・DBは引き継がず、専用D1を新規作成する。Workerはまだ配備しない。
3. 出力された `deploy/previews/pr-<number>/{ownership.json,void.config.ts,void.lock.json}` をレビューしmainへ記録する。
   名前だけからDBの所有権を推測しない。作成途中で中断した場合はCloudflare上のIDを管理者が照合し、
   記録を復旧する。既存DBを自動削除・再利用して再試行しない。
4. プレビュー専用OAuthクライアントとセッションsecretを用意する。prodの認証情報やseedを使わない。
   Access保護を管理者が確認するまで `DEPLOYMENT_READY` を有効にしない。
5. `Approved PR preview` をmainから `action=deploy`、PR番号、完全なSHA、承認入力で実行する。
   品質チェックが通ったSHAだけを配備する。設定・所有権記録・制御スクリプトはmainのものを使い、PRによる差し替えを防ぐ。
   Environment承認待ちやビルド中にPRが更新・終了した場合は、マイグレーション直前の再確認で古い実行を拒否する。
   すでに開始したマイグレーションはキャンセルしない。同一PRの更新・削除は直列化される。
   新規Workerの初回はシークレットが未登録のため、配備後の `/login` の確認で失敗する。
   `deploy/previews/pr-<number>/` の設定とlockをルートに置いたチェックアウトで
   [Workerのシークレット](#workerのシークレット) 4件を登録し（`API_ORIGIN` は `ownership.json` の `origin`）、再実行する。
6. PR番号・head SHA・URL・Worker version・マイグレーション数をサマリーとVoidの配備ログで対応づける。
   readiness、匿名API、Googleログイン後のWorkspace→Project→Roadmap画面/APIを確認する。
7. PR終了後、同じworkflowを `action=cleanup`、PR番号、**永久削除の承認**で実行する。
   自動のcloseイベントには削除権限を渡さない。main上の所有権記録、実際のDB ID/名前、Workerのbinding、
   他WorkerからのDB参照がないことを検証してからWorker→D1の順に削除する。
   404は削除済みとして再実行可能だが、権限不足・binding変更・共有参照がある場合は削除を拒否する。
   共有のAccessポリシーは残す。全資源の削除成功後にだけ所有権記録をmainから取り除く。

資源作成・削除にはVoidが管理する既存資源を移行しない専用スクリプトを使う。
直接Cloudflare配備の `void project delete` は非対応のため使用しない。
APIの参照: [D1作成](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/create/)、
[Worker設定取得](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/settings/methods/get/)、
[Worker削除](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/delete/)。

## 実環境検証の記録（#39・#40）

秘密値を含めず、対象環境の設定ディレクトリに検証結果を記録する。未実施項目は成功として扱わない。

- 承認者、実施日時、GitHub Actionsのrun URL、対象コミット、PR番号（preview時）
- アカウントID、Worker名、URL、専用D1 ID、配備前/後のWorker version、適用マイグレーション
- Access匿名遮断、サービス認証readiness 200、匿名API 401、認証済み主要画面/API
- ヘルス確認を意図的に失敗させた実行での検知結果と、互換性を確認した旧版への切り戻し結果
- previewの更新、古いSHAの拒否、PR終了後の削除、削除再実行と共有資源の保持

既存のルート設定はアカウント `a5fe722b1d3ed1cb2dd9665abafcd39e`、
Worker `tanstack-start-example-basic`、D1 `tanstack-start-example-basic-db`
（`d5548b00-e360-48ac-9629-35f00cffccfa`）。これは環境別設定ではないため、そのまま複製しない。
2026-10-23の読み取り確認ではGitHub Environmentは `copilot` のみで、配備用Repository Variablesは未登録。
既存環境の用途は未分類であり、環境別の確定情報ファイルは存在しない。
preview/prod分離の提案と既知・未確定の値は [`deploy/README.md`](../deploy/README.md) にまとめる。

## PWA（Service Worker）

`public/` のファイルはそのまま配信される（`public/` 配下は常時再検証、ハッシュ付き `/assets/*` のみ長期キャッシュ）。
`public/sw.js` は本番ビルドでのみ `src/pwa/register.ts` から登録する（スコープ `/`）。
Workers Assetsは `.html` 付きURLをリダイレクトするため、オフライン画面は `/offline`（`public/offline.html`）で参照する。

- キャッシュしない: `/api/**`、非GET、HTML（セッション状態を含むため）。ページ遷移はネットワーク優先で、失敗時のみ `/offline` を返す。
- cache-first: `/assets/*`（ハッシュ付き）。stale-while-revalidate: アイコン。
- 更新: キャッシュ内容を変える変更では `public/sw.js` の `VERSION` を上げる。activate時に旧キャッシュを削除し、`skipWaiting`/`clients.claim` で即時に切り替わる。
- 判定ロジック `classifyRequest` は `src/pwa/sw.test.ts` で検証する。
- maskableアイコンは、現行の丸型アイコンが安全領域を満たさないため未対応。

## 未検証の前提

対象URL・環境別D1 ID・Accessポリシー・GitHub Environmentの承認設定・Secretsは未設定。
この変更ではリモート資源の作成、配備、本番変更を行っていない。
それらのセットアップ後、非本番配備・失敗時の検知・認証済み主要画面の疎通を検証して#19・#20を完了する。
