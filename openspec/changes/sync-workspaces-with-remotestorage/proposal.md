# Proposal

## Why

ロードマップの内容を、アプリの運営者のデータベースではなく、利用者自身のGoogle Driveに置きたい。[remoteStorageを使う実装パターン](https://zenn.dev/konnyaku256/articles/web-app-impl-patttern-using-remote-storage)に沿い、ブラウザーから利用者の保存先へ直接保存する。この方式には共同編集の仕組みがないため、メンバーそれぞれのDriveに複製し、ブラウザー同士で同期する。

## What Changes

- **BREAKING** プロジェクト、ロードマップ、タスク、ラベル、コメントを、各メンバーのGoogle Driveに保存する。サーバーには保存しない。
- **BREAKING** 閲覧者を含む全員に、Google Driveとの連携が要る。
- メンバー同士の変更は、WebSocketで中継して統合する。届くのは、変更を持つ編集者と受け取る人が同時にアプリを開いている間だけ。
- **BREAKING** 同時に編集したときの `version_conflict`（409）をやめ、自動で統合する。同じ項目への変更は、どちらか1つの値に揃う。
- オフラインでも編集でき、つながったときに同期する。
- マイタスクと通知は、ブラウザーが手元のデータから作る。
- **BREAKING** 内容を扱うREST APIを廃止する。リモートMCP（#167）は、サーバーが内容を読めないため、この構成では提供できない。画面内のWebMCPは残す。
- ログイン、利用者、メンバー、役割、招待、ワークスペース名は、引き続きサーバーが持つ。

## Capabilities

### New Capabilities

- `drive-connection`: Google Driveの利用の許可、連携の状態、解除と再連携
- `workspace-sync`: ワークスペースの内容を各自の保存先に置き、メンバー同士で同期すること

### Modified Capabilities

なし（`openspec/specs/` にはまだ仕様がない）。

## Impact

- 画面: 内容を読み書きするすべての画面。取得元がREST APIから手元のデータに変わる
- サーバー: 内容のサービスとルートを廃止し、Driveの許可の更新とWebSocketの中継を足す
- DB: 内容と通知のテーブルを廃止し、`drive_connections` を足す
- API: `openapi/openapi.yaml` から内容の操作を外す
- 依存: `remotestoragejs`（2.0.0のベータ版）、`yjs`、`y-protocols`、`y-indexeddb` を足す。`remotestoragejs` には1行の修正を当てる
- 配備: Durable Objectを初めて使う
- 外部: Google CloudでDrive APIの有効化と、同意画面への `drive.file` の追加が要る
