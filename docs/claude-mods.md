# Claude Code の Mod

[`UtakataKyosui/utakata-cc-mod`](https://github.com/UtakataKyosui/utakata-cc-mod) の Mod（プラグイン）を、[`.claude/settings.json`](../.claude/settings.json) でプロジェクトスコープに有効化している。各 Mod の詳しい仕様は utakata-cc-mod の `plugins/<名前>/README.md` を参照。

Mod はローカルで実行されるコードで、バージョンは固定していない。取得元の更新内容は各自で確認する。

## 有効にしている Mod

選定は harness-profile の `standard` から rustxng-mcp を除き、harness-profile・stack-pr・approval-guard を加えたもの。

| Mod                 | 役割                                             | このリポジトリで気をつけること                                                                           |
| ------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| source-citation     | 調査した内容には出典 URL を付けさせる            | 調査後は `.md` などへの書き込みに URL がないと拒否する（下の「注意点」）                                 |
| verification-gate   | 検証コマンドの結果から完了を判定する             | `.claude/goals/` の直接編集を拒否する                                                                    |
| task-checkpoint     | ゴールとタスクを保存し、再開後に復元する         | `.claude/checkpoints/`・`.claude/goals/` に書く                                                          |
| execution-budget    | SubAgent の起動に上限を設ける                    | 既定は起動 30 回・同時 4・再試行 5 回・120 分。超えると起動を止める（`/budget resume` で再開）           |
| trust-boundary      | 外部内容を取り込んだ後の危険な操作を確認に回す   | `git push`、`gh pr create`、`curl`、`.claude/` や `AGENTS.md` の編集などが対象                           |
| goal-orchestrator   | `/goal` をタスクに分解し SubAgent に委譲させる   | `.claude/goals/` に書く                                                                                  |
| change-review       | 別の SubAgent に差分をレビューさせる             | Goal はレビューが通るまで完了できない                                                                    |
| workspace-isolation | 並列の書き込みタスクに git worktree を割り当てる | `git reset --hard`、`git clean -f`、`git push --force`、`git worktree remove --force` を拒否する         |
| auto-compact        | 自動 Compaction と引き継ぎ規則                   | 使用率 65% 以上、またはキャッシュ失効（5 分）かつ 30% 以上で圧縮し、要約を `.claude/compactions/` に保存 |
| code-finder         | `fd` / `rg` の検索ツールを追加する               | 入っている CLI のツールだけが登録される                                                                  |
| harness-profile     | `/harness` で不足している CLI や設定を診断する   | `standard` は rustxng-mcp を含むため、その分は「不足」になる                                             |
| stack-pr            | 大きい変更を Stack PR に分割させる               | Issue の実装を頼むと手順書が添付される                                                                   |
| approval-guard      | 不可逆な `gh` 操作と force push を確認する       | `gh pr create` の本文に `Closes #番号`（`Fixes`・`Resolves`）か「Issue 対応ではない」旨がないと拒否する  |

`gh pr create` で一部対応の PR を作るときは `Refs #番号` だけでは通らない。「Issue 対応ではない」などの一文が必要になる。

## 有効化のしかた

1. Claude Code でリポジトリを開き、ワークスペースを信頼する。
2. マーケットプレイスと Mod の導入を案内されたら、内容を確認して承認する。
3. `/plugin` で状態を確認する。設定を変えたら Claude Code を再起動する。

案内が出ない場合は手動で追加する。

```sh
claude plugin marketplace add UtakataKyosui/utakata-cc-mod
claude plugin install <Mod名>@utakata-cc-mod --scope project
```

Mod のフックを実行できる Claude Code が必要。マニフェストの検証と導入は 2.1.357 で確認した。実セッションでの各 Mod の動作は未確認。

## 前提

| CLI                           | 使う Mod                                         |
| ----------------------------- | ------------------------------------------------ |
| `git`                         | verification-gate、workspace-isolation など      |
| `rg`、`fd`                    | code-finder（Ubuntu の `fdfind` は検出されない） |
| `gh` と `gh stack` 拡張       | stack-pr（`gh` は approval-guard の対象）        |
| `ael` 0.2.0 以上（`PATH` 上） | verification-gate など（下の手順が必須）         |

### 起動前に `ael` を `PATH` に入れる（必須）

このリポジトリには [`.ael/kcl.mod`](../.ael/kcl.mod) があるため、verification-gate が Read / Write / Edit のたびに `PATH` 上の `ael` を呼ぶ。`ael` が見つからないと、`.ael/` と `.claude/goals/` 以外の Edit / Write はすべて拒否される。`pnpm install` で入る `node_modules/.bin/ael` は自動では使われないため、リポジトリ直下で次のように起動する。

```sh
PATH="$PWD/node_modules/.bin:$PATH" claude
```

`ael` がある場合も、制約を持つファイルは、初回の Edit / Write が制約の提示のために一度保留される。再実行すれば通る。verification-gate と AEL 自体の Claude Code フックは同時に有効にしない。

## このリポジトリ向けの設定

stack-pr と workspace-isolation の検証コマンドは、未設定だと「検証済み」にならない。`pluginConfigs` はプロジェクトの `.claude/settings.json` と `.claude/settings.local.json` からは読まれないため、各自で `/plugin configure` を使うか、`~/.claude/settings.json` に書く。

```json
{
  "pluginConfigs": {
    "stack-pr@utakata-cc-mod": {
      "options": {
        "buildCommand": "[\"pnpm\",\"exec\",\"vp\",\"run\",\"build\"]",
        "testCommand": "[\"pnpm\",\"exec\",\"vp\",\"run\",\"test\",\"--run\"]"
      }
    },
    "workspace-isolation@utakata-cc-mod": {
      "options": {
        "verifyCommand": "pnpm exec vp run test --run"
      }
    }
  }
}
```

ユーザー設定は他のリポジトリにも適用される。別のリポジトリでも作業する場合は、値を切り替える。

## 注意点

- source-citation は、名前に `search` や `fetch` を含む MCP ツールも調査とみなす。code-finder の `search_code` も該当するため、コードを検索しただけでも、以降の `.md` などへの書き込みに URL を求められることがある。邪魔になる場合はどちらかを無効にする。
- task-checkpoint の `/checkpoint` は、Claude Code 2.1.357 の `claude plugin validate` で「組み込みの名前と重複し登録できない」と警告される。開始時に復元失敗の通知が出る可能性がある。台帳を操作するツール自体とは別の問題。
- trust-boundary の確認（`ask`）は、`bypassPermissions` では自動承認されることがある。
- auto-compact は、Max プランなどキャッシュが 1 時間の環境では `cacheTtlMinutes` を `60` にする。

## 有効にしていない Mod

| 分類                               | Mod                                                                                | 理由                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------- |
| セルフホストのサーバーが必要       | rustxng-mcp                                                                        | RustXNG を各自で用意する必要がある                |
| ローカル LLM や外部の判定 API 前提 | subagent-router、workers-ai-decision、gemini-decision、agent-router、act-now-guard | ollama・LocalJev・API キーなどが必要              |
| 外部サービスの設定が必要           | notion-knowledge                                                                   | Notion と ollama が必要で、知識を自動記録する     |
| シェル操作の好み                   | advanced-rust-cli、bash-hints                                                      | 追加の CLI が前提で、2 つは助言が競合する         |
| 個人の作業環境向け                 | ghq-pane、repo-storage-manager、prompt-retrospective、session-guard                | 手元のリポジトリや会話ログを対象にする            |
| 作業の進め方を変える               | task-flow-haiku、lean-spec、clarify-fix-request                                    | 必要な人が個別に有効化する（lean-spec は Lean 4） |

## 個別に無効化する

`.claude/settings.local.json`（Git 管理外）で上書きする。

```json
{
  "enabledPlugins": {
    "approval-guard@utakata-cc-mod": false
  }
}
```

## ollama との関係

ollama は不要。code-finder、verification-gate、change-review のローカル LLM 利用（`llmMode`）は既定で `off` で、有効にしない限り通信しない。使う場合は各自のユーザー設定で `llmMode` を `auto` にする。
