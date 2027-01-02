import ael
import ael.impl
import ael.ref

# パッケージの依存方向。vite.config.ts の no-restricted-imports と同じ方針を記録する。
# api-contract ← domain ← ui ← app の順に利用し、逆方向は禁止する。

ael.Component("api_contract") {
    title = "API契約の生成物"
    statement = "openapi/openapi.yaml から Orval が生成する型と Zod スキーマを持つ。"
    forbids = [
        ael.Forbid(ref.component("domain")) { reason = "生成される契約は他の層に依存しない。" }
        ael.Forbid(ref.component("ui")) { reason = "生成される契約は他の層に依存しない。" }
        ael.Forbid(ref.component("app")) { reason = "packagesからアプリのファイルは参照しない。" }
    ]
}

ael.Component("domain") {
    title = "ドメインロジック"
    statement = "画面に依存しない純粋なロジックを持つ。"
    uses = [ael.Use(ref.component("api_contract")) { purpose = "契約の型と Zod スキーマを使う。" }]
    forbids = [
        ael.Forbid(ref.component("ui")) { reason = "domainは画面に依存しない。" }
        ael.Forbid(ref.component("app")) { reason = "packagesからアプリのファイルは参照しない。" }
        ael.Forbid(ref.component("react")) { reason = "domainは画面に依存しない。" }
    ]
}

ael.Component("ui") {
    title = "表示部品"
    statement = "表示だけを担う。ルーティング・データ取得・サーバー機能はアプリに置く。"
    uses = [
        ael.Use(ref.component("api_contract")) { purpose = "契約の型を使う。" }
        ael.Use(ref.component("domain")) { purpose = "表示に使う純粋なロジックを呼ぶ。" }
    ]
    forbids = [
        ael.Forbid(ref.component("app")) { reason = "packagesからアプリのファイルは参照しない。" }
        ael.Forbid(ref.component("app_frameworks")) { reason = "uiは表示だけを担う。" }
    ]
}

ael.Component("google_drive") {
    title = "Google Driveとの連携"
    statement = "Google Driveのファイルの読み書きと同期だけを担う。画面やアプリの内容を知らない。"
    forbids = [
        ael.Forbid(ref.component("api_contract")) { reason = "Driveの読み書きはアプリの内容を知らない。" }
        ael.Forbid(ref.component("domain")) { reason = "Driveの読み書きはアプリの内容を知らない。" }
        ael.Forbid(ref.component("ui")) { reason = "Driveの読み書きは画面に依存しない。" }
        ael.Forbid(ref.component("app")) { reason = "packagesからアプリのファイルは参照しない。" }
        ael.Forbid(ref.component("react")) { reason = "Driveの読み書きは画面に依存しない。" }
        ael.Forbid(ref.component("app_frameworks")) { reason = "Driveの読み書きは画面とサーバーの機能に依存しない。" }
    ]
}

ael.Component("kanban") {
    title = "カンバンの移動の仕組み"
    statement = "列の並び、ドラッグ、失敗と再試行だけを担う。見た目とアプリの内容を知らない。"
    uses = [ael.Use(ref.component("react")) { purpose = "フックとして提供する。" }]
    forbids = [
        ael.Forbid(ref.component("api_contract")) { reason = "npmに公開できるよう、アプリの内容を知らない。" }
        ael.Forbid(ref.component("domain")) { reason = "npmに公開できるよう、アプリの内容を知らない。" }
        ael.Forbid(ref.component("ui")) { reason = "見た目を持たない。" }
        ael.Forbid(ref.component("google_drive")) { reason = "保存先を知らない。" }
        ael.Forbid(ref.component("app")) { reason = "packagesからアプリのファイルは参照しない。" }
        ael.Forbid(ref.component("app_frameworks")) { reason = "データ取得とサーバーの機能に依存しない。" }
    ]
}

ael.Component("kanban_ui") {
    title = "カンバンの表示部品"
    statement = "カンバンの見た目、掴んで動かす操作、読み上げ、保存中と失敗の表示を担う。アプリの内容と保存先を知らない。"
    uses = [
        ael.Use(ref.component("react")) { purpose = "部品として提供する。" }
        ael.Use(ref.component("ui")) { purpose = "ボタンと、classをまとめる関数だけを使う。shadcnで配るときは、利用側のものに置き換わる。" }
        ael.Use(ref.component("kanban")) { purpose = "テストで、実際の移動の仕組みと組み合わせて確かめる。部品の本体では使わない。" }
    ]
    forbids = [
        ael.Forbid(ref.component("api_contract")) { reason = "shadcnで配れるよう、アプリの内容を知らない。" }
        ael.Forbid(ref.component("domain")) { reason = "shadcnで配れるよう、アプリの内容を知らない。" }
        ael.Forbid(ref.component("google_drive")) { reason = "保存先を知らない。" }
        ael.Forbid(ref.component("app")) { reason = "packagesからアプリのファイルは参照しない。" }
        ael.Forbid(ref.component("app_frameworks")) { reason = "データ取得とサーバーの機能に依存しない。" }
    ]
}

ael.Component("app") {
    title = "アプリ本体"
    statement = "ルーティング、データ取得、サーバー処理、DBスキーマを持つ。"
    uses = [
        ael.Use(ref.component("api_contract")) { purpose = "API の型と Zod スキーマを使う。" }
        ael.Use(ref.component("domain")) { purpose = "ドメインロジックを呼ぶ。" }
        ael.Use(ref.component("ui")) { purpose = "画面を組み立てる。" }
        ael.Use(ref.component("kanban")) { purpose = "ステップ一覧の移動に使う。" }
        ael.Use(ref.component("kanban_ui")) { purpose = "ステップ一覧の表示と操作に使う。" }
    ]
}

ael.Component("react") {
    title = "React"
    statement = "画面描画のための外部依存。"
    external = True
}

ael.Component("app_frameworks") {
    title = "TanStack と Void"
    statement = "ルーティング・データ取得・サーバー機能を担う外部依存。"
    external = True
}

impl.Bind(ref.component("api_contract")) { owns = [impl.glob("packages/api-contract/**")] }
impl.Bind(ref.component("domain")) { owns = [impl.glob("packages/domain/**")] }
impl.Bind(ref.component("ui")) { owns = [impl.glob("packages/ui/**")] }
impl.Bind(ref.component("google_drive")) { owns = [impl.glob("packages/google-drive/**")] }
impl.Bind(ref.component("kanban")) { owns = [impl.glob("packages/kanban/**")] }
impl.Bind(ref.component("kanban_ui")) { owns = [impl.glob("packages/kanban-ui/**")] }
impl.Bind(ref.component("app")) { owns = [impl.glob("src/**"), impl.glob("db/**"), impl.glob("env.ts")] }
impl.Bind(ref.component("react")) { packages = ["react", "react-dom"] }
impl.Bind(ref.component("app_frameworks")) {
    packages = ["@tanstack/react-router", "@tanstack/react-query", "@tanstack/react-start", "@tanstack/react-router-devtools", "@tanstack/react-router-ssr-query", "void"]
}
