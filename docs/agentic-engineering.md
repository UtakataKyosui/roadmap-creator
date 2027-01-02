# Agentic Engineering のツール

コーディングエージェントと人が、仕様と設計の前提を共有して確認するためのツール。すべて devDependencies なので `pnpm install` で入る。

| ツール                                             | パッケージ             | 用途                                                      |
| -------------------------------------------------- | ---------------------- | --------------------------------------------------------- |
| [tla-ts](https://github.com/aidenybai/tla-ts)      | `tla`                  | TypeScript のモデル（`*.tla.ts`）や TLA+ の仕様を検査する |
| [react-tla](https://github.com/kitten/react-tla)   | `@0no-co/react-tla`    | React の挙動を TLA+ モデルで調べる                        |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) | `@fission-ai/openspec` | 変更の提案と仕様を `openspec/` で管理する                 |
| [AEL](https://github.com/0xff-ai/ael)              | `@0xff-ai/ael`         | コンポーネントの境界を `.ael/` に書き、コードと照合する   |

`vp run verify` と CI に含めるのは `ael:check` だけ。ほかは関係する変更をしたときに手元で実行する。

## tla-ts

```sh
pnpm tla:check                # リポジトリのモデルをすべて検査する
pnpm tla path/to/model.tla.ts # 任意のモデルや .tla を検査する
pnpm tla -help
```

[`src/server/task-version.tla.ts`](../src/server/task-version.tla.ts) は `updateTask` の楽観ロックを2人のクライアントで検査する。確かめる性質は次の2つ。

- 読んでいない他人の変更を上書きしない
- 409 になった更新はラベルも変えず、成功した更新はタイトルとラベルの両方を変える

モデルは実装を手で写したもので、`tasks.ts` 自体は実行しない。`updateTask` を変えたらモデルも直す。version は4まで、削除・並び順・権限・入力検証は扱わない。合格はこの範囲についてだけの結果。

[`src/sync/member-sync.tla.ts`](../src/sync/member-sync.tla.ts) は、メンバー間の同期を、編集できる2人と2回までの切断で検査する。確かめる性質は次の2つ。

- 「共有済み」と表示している編集は、相手が必ず持っている
- 編集も切断も止まれば、2人の画面と Drive が同じ内容に揃い、どちらも共有済みになる

扱わないものはファイルの先頭に書いた。`src/sync/member-sync.ts` の手順を変えたらモデルも直す。

カンバンの移動は、2つのモデルと2つのテストで調べる。

| 対象                                                                   | 置き場所                                                        | 道具      | 範囲                               |
| ---------------------------------------------------------------------- | --------------------------------------------------------------- | --------- | ---------------------------------- |
| 1枚のカードの移動と保存の順序（`use-kanban.ts` と `TaskBoard.tsx`）    | [`use-kanban.tla.ts`](../packages/kanban/src/use-kanban.tla.ts) | tla-ts    | 3つの位置。別の人の変更か削除は1回 |
| 複数のカードの並びとドラッグ中の画面（`use-kanban.ts` と `kanban-ui`） | [`KanbanBoard.tla`](../packages/kanban/model/KanbanBoard.tla)   | sTLA+     | カード3枚、2列、利用者の移動は2回  |
| 実装そのもの                                                           | `use-kanban.fuzz.test.tsx`、`kanban.fuzz.test.tsx`              | `vp test` | 固定した種の無作為な操作           |

使い分けの理由は状態の数。tla-ts は TypeScript で書けるが1スレッドで、40万状態ほどで1分近くかかる。並びを扱うモデルは100万状態を超えるため、TLA+ で書いて sTLA+（ネイティブ版の TLC、数秒）で調べる。sTLA+ は npm にないので、[`scripts/stla.mjs`](../scripts/stla.mjs) が版と sha256 を固定して GitHub Releases から取得し、`node_modules/.cache` に置く。Linux（glibc 2.34 以上）と macOS だけに対応し、ほかの環境では失敗する。

カード4枚、3列の大きい範囲は、変更が大きいときに手で実行する（1分ほど）。状態が約1,000万になるため、「保存はいつか終わる」などの性質は、ふだんの範囲だけで調べる。

```sh
node scripts/stla.mjs packages/kanban/model/KanbanBoard.tla -config KanbanBoard.big.cfg
```

モデルが省くもの: 自動の再試行、閲覧者の権限、dnd-kit の当たり判定、フォーカス、見た目。並びのモデルは `onSettled` の失敗と、応答だけが失われる場合も扱わない（1枚のモデルが扱う）。省いた部分は、テストとブラウザーで確かめる。

0.0.22 では、公平さと「いつかは成り立つ」を `@fair` と `@eventually` のタグで書く（公式サイトの `TLA.fair` などは使えない）。

`--version` や `--help` はなく、ヘルプは `-help`（終了コードは1）。Node 22 では実行前の準備に数秒かかるという通知が出る。

## react-tla

```sh
pnpm react-tla find                  # 調べられる領域の一覧
pnpm react-tla explain useState      # API の性質と根拠
pnpm react-tla check --only l5/library-contracts/SelectorStore.alt.cfg
```

このアプリ固有のモデルはまだない。React 本体やライブラリの公開された性質を調べる用途で使う。

## OpenSpec

```sh
pnpm openspec list      # 進行中の変更
pnpm openspec list --specs
pnpm openspec validate --all
```

設定とプロジェクトの前提は [`openspec/config.yaml`](../openspec/config.yaml)。`pnpm openspec` は利用統計の送信を無効にする。`pnpm exec openspec` で直接実行する場合は `OPENSPEC_TELEMETRY=0` を指定する。

## AEL

```sh
pnpm ael:check                         # 境界と仕様の整合を検査する
pnpm ael contract src/server/tasks.ts  # 編集前に守ることを確認する
pnpm ael map
```

[`.ael/system.k`](../.ael/system.k) にあるのは、パッケージの依存方向（`api-contract` ← `domain` ← `ui` ← アプリ）だけ。振る舞いや設計判断は書いていない。同じ方針は `vite.config.ts` の lint にもあるため、依存の方針を変えるときは両方を直す。

- `vp run verify` と CI が `ael:check` を実行する。`@/` やパッケージ名の import は lint が拒否するが、`../../../src/...` のような相対パスの逆方向 import は `ael check` が検出する
- `ael check` が見るのはソースの静的 import。対象外のパス（生成クライアント、設定ファイル、`scripts/`、`designs/`、`public/`、`.agents/`）は [`.ael/kcl.mod`](../.ael/kcl.mod) の `ignore` にある
- `.ael/` に未コミットの変更があると、`ael check` は承認の必要な仕様変更として失敗する。内容を確認したら `pnpm ael check --yes` で検査する
- `.ael/.gen/` は実行時に生成されるためコミットしない

## バージョンの扱い

- `tla` と `@0no-co/react-tla` は 0.0.x なので固定している。公開直後の版は pnpm の最小公開経過時間で入らないことがある
- `react-tla` は内部で `tla-ts` 0.0.22 を使う。直接使う `tla` も同じ 0.0.22 にそろえている。更新するときは両方を確認する
- `react-tla` の peer は `react` と `react-dom` が 19.3.1 の完全一致、`typescript` が ^6.0.3。React を更新すると peer の警告が出る
- `typescript` の peer 警告は `@typescript/typescript6` の版番号（6.0.2）によるもので、実際に読み込まれる TypeScript は 6.0.3
