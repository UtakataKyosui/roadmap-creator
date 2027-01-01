# WebMCP（AIからのロードマップ操作）

ロードマップ画面（マップ・ステップ一覧・学習スケジュール）を開いている間だけ、ブラウザーのWebMCPに次の4つのツールを登録する（#78）。対応していないブラウザーとSSRでは何もしない。新しい画面や操作部品はない。画面を開かずに使うときは[リモートMCP](./mcp.md)。

| ツール                | 内容                                                                   | annotations                            |
| --------------------- | ---------------------------------------------------------------------- | -------------------------------------- |
| `get_current_context` | workspaceId・projectId・roadmapId と、編集画面で開いているtaskId       | `readOnlyHint`                         |
| `list_tasks`          | 現在のロードマップのタスク検索。条件は `GET .../tasks` と同じ          | `readOnlyHint`・`untrustedContentHint` |
| `create_task`         | タスクの作成。項目は `TaskCreate`                                      | `untrustedContentHint`                 |
| `update_task`         | taskIdとversionを指定した部分更新。項目は `TaskUpdate`（並べ替え以外） | `untrustedContentHint`                 |

- 対象は画面から決める。workspaceやroadmapは指定できず、知らない項目を含む入力は拒否する。
- 選択中のtaskIdは、編集画面を開いている間だけ返し、それ以外は `null`。
- 成功は `{ ok: true, ... }`、失敗は `{ ok: false, error: { code, message, nextAction, status?, details? } }`。`code` はAPIのものに加えて `network_error`・`invalid_response`・`aborted`・`unexpected`。
- 古いversionの更新は `version_conflict` を返す。自動で取り直して上書きしない。
- タスクの本文は他のメンバーが書くため、AIへの指示が含まれ得る。`untrustedContentHint` はその目印で、従わないことは保証しない。削除・招待・権限変更のツールはない。
- 画面の切り替え・アンマウント・ログアウトの開始で解除する。解除後は、まだ送っていない書き込みを始めない。送信済みの書き込みは取り消せない。

## 構成

| ファイル                            | 役割                                                         |
| ----------------------------------- | ------------------------------------------------------------ |
| `src/webmcp/model-context.ts`       | ブラウザーAPIに触れる唯一の場所                              |
| `src/webmcp/roadmap-tools.ts`       | ツールの定義と応答                                           |
| `packages/domain/src/task-tools.ts` | リモートMCPと共用する入力スキーマとタスクの応答              |
| `src/webmcp/use-roadmap-tools.ts`   | ロードマップ画面での登録と解除                               |
| `src/webmcp/screen-state.ts`        | 選択中のタスクと、ログアウトによる解除                       |
| `src/api/task-operations.ts`        | 画面と共用する作成・更新（検証 → 生成クライアント → 再取得） |

## 確認した仕様（2026-12-24）

[webmachinelearning/webmcp](https://github.com/webmachinelearning/webmcp) の `index.bs`。

- 使う形: コミット `1fb314b`（2026-12-10）。`document.modelContext.registerTool(tool, { signal })`、解除はsignalの中止、`execute(input, { signal })` の戻り値はJSONになる値、annotationsは真偽値。
- 最新の草案 `33c77fa`（2026-12-23）は、`window.toolManager`、`naturalLanguageProperties`（`outputSchema` が必須）、列挙値のannotations（`effectHint`・`outputTrustHint`）へ作り替えられた。対応する実装がないため使っていない。ブラウザーが移行したら `model-context.ts` を直す。
- `navigator.modelContext`（仕様が `Document` へ移す前の形）には登録しない。
- [実装状況](https://github.com/webmachinelearning/webmcp/blob/main/implementation-status.md)にはChrome 149のOrigin Trial、Edge 150のOrigin Trialなどが載っている。本番で一般の利用者に使えるようにするにはOrigin Trialのトークンが要るが、設定していない。

## 手動確認

1. 対応するブラウザーで有効にする。Chromeは `chrome://flags/#enable-webmcp-testing`。
2. `vp run db:migrate`、`vp run db:seed`、`vp dev` の後、ロードマップのステップ一覧を開く。
3. 開発者ツールのコンソールで呼ぶ。

```js
const tools = await document.modelContext.getTools(); // 4件
const call = (name, input = {}) =>
  document.modelContext.executeTool(
    tools.find((tool) => tool.name === name),
    input,
  );
await call("create_task", { title: "WebMCPの確認" }); // カードが増える
await call("list_tasks", { q: "WebMCP" }); // idとversionを控える
await call("update_task", { taskId: "<id>", version: 1, status: "done" }); // 列が移る
```

4. 同じ `update_task` をもう一度呼ぶと `version_conflict` になる。ログアウトするとツールがなくなる。

PlaywrightのChromium 159では、起動引数 `--enable-features=WebMCP,WebMCPTesting` で上の手順を自動で確認できた（`WebMCPTesting` だけでは有効にならない）。AIクライアント（ブラウザー内蔵のエージェントや拡張機能）からの発見と実行は未確認。
