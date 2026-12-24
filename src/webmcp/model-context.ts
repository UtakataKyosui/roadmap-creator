// WebMCPのブラウザーAPIに触れるのは、このファイルだけにする。
//
// 形は仕様 webmachinelearning/webmcp の index.bs（コミット 1fb314b、2026-12-10）と、
// 同じ形の webmcp-types 0.2.1 に合わせる。Chrome 149のOrigin Trial以降が対象。
// 最新の草案（33c77fa、2026-12-23）は window.toolManager へ作り替えているが、
// 対応する実装がないため使わない。詳しくは docs/webmcp.md。

export type WebMcpTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
  // 戻り値はJSONにして呼び出し側へ渡る。optionsのsignalは、その呼び出しの中止を伝える。
  execute: (input: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;
};

type ModelContext = {
  // 登録の解除はsignalの中止で行う。解除用のメソッドはない。
  registerTool: (tool: WebMcpTool, options: { signal: AbortSignal }) => Promise<void>;
};

// SSRと非対応のブラウザーではundefined。
const modelContext = (): ModelContext | undefined => {
  if (typeof document === "undefined") return undefined;
  const context = (document as Document & { modelContext?: ModelContext }).modelContext;
  return typeof context?.registerTool === "function" ? context : undefined;
};

export const isWebMcpSupported = () => modelContext() !== undefined;

// signalを中止すると、登録したツールをすべて解除する。失敗しても画面の操作は妨げない。
export const registerTools = (tools: WebMcpTool[], signal: AbortSignal) => {
  const context = modelContext();
  if (!context || signal.aborted) return;
  for (const tool of tools) {
    const report = (error: unknown) => {
      // 登録の完了前に解除すると、中止の理由で拒否される。それは失敗ではない。
      if (!signal.aborted) console.warn(`WebMCPのツールを登録できません: ${tool.name}`, error);
    };
    try {
      void Promise.resolve(context.registerTool(tool, { signal })).catch(report);
    } catch (error) {
      report(error);
    }
  }
};
