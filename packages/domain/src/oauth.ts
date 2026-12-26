// 外部のMCPクライアントに許可できる範囲。サーバーの認可と同意画面の文言が同じ表を使う。
export const MCP_SCOPES = ["roadmap:read", "roadmap:write"] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

const SCOPE_LABEL: Record<string, string> = {
  "roadmap:read": "参加しているワークスペースのロードマップとタスクを見る",
  "roadmap:write": "タスクを作成・更新する",
  offline_access: "接続を解除するまで、ログインし直さずに使い続ける",
};

export const scopeLabel = (scope: string) => SCOPE_LABEL[scope] ?? scope;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// 戻り先が利用者自身の端末か。端末内のどのアプリでも受け取れるため、同意画面で注意を出す。
export const isLoopbackUri = (uri: string) =>
  URL.canParse(uri) && LOOPBACK_HOSTS.has(new URL(uri).hostname);
