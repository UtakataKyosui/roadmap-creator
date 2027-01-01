# Proposal

> **保留中。この案のまま実装しない。** サーバーがDrive APIを直接呼ぶ案として書いたが、その後、remoteStorageを使う方針に変わった。共同編集の形が決まったら、この変更を書き直す。

## Why

ロードマップの内容を、アプリの運営者のデータベースではなく、利用者自身のGoogle Driveに置きたい。今はすべてD1にあり、利用者は自分のデータを手元に持てない。

## What Changes

- **BREAKING** プロジェクト、ロードマップ、タスク、ラベル、コメントの正本を、ワークスペースの保存先オーナーのGoogle Driveに移す。D1には内容の写しを持たない。
- 今の共同編集（招待、役割、担当者、コメント、通知、`version` による競合の検出）は残す。メンバーはDriveの連携も、ファイルの共有も要らない。
- オーナーがGoogle Driveと連携する操作、連携の解除、保存先を別のオーナーへ移す操作を足す。
- **BREAKING** ワークスペースの作成には、作成者のDrive連携が要る。
- **BREAKING** Driveを使えないときは、そのワークスペースの内容を読み書きできない。APIに `storage_unavailable`（503）を足す。
- **BREAKING** マイタスクと通知の応答に、読み込めなかったワークスペースを足す。
- ログイン、利用者、メンバー、招待、ワークスペース名、通知の宛先と既読は、引き続きD1に置く。

## Capabilities

### New Capabilities

- `drive-connection`: Google Driveの利用の許可、連携の状態、解除と再連携
- `workspace-storage`: ワークスペースの内容をDriveに保存し、共同編集の規則を保つこと

### Modified Capabilities

なし（`openspec/specs/` にはまだ仕様がない）。

## Impact

- サーバー: `src/server/` のうち tasks、roadmaps、labels、comments、my-tasks、notifications、members、workspaces
- DB: 内容の6テーブル（projects、roadmaps、labels、tasks、task_labels、comments）を廃止し、連携と保存先のテーブルを足す
- API: `openapi/openapi.yaml` と生成物。画面は連携の設定、ワークスペースの作成、保存先を使えない状態
- 配備: Durable Objectを初めて使う。`void.config.ts`、`deploy/prod/`、プレビューの設定と手順
- 外部: Google CloudでDrive APIの有効化と、同意画面への `drive.file` の追加が要る
- 関連: リモートMCP（#167）は同じサービスの関数を呼ぶため、先にマージされたら対象に含める
