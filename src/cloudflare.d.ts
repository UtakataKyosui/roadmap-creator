// void.config.tsで結びつけたDurable Objectの型。
declare namespace Cloudflare {
  interface Env {
    WORKSPACE_RELAY: DurableObjectNamespace<import("./worker").WorkspaceRelay>;
  }
}
