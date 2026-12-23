import { createStart } from "@tanstack/react-start";
import { describe, expect, test, vi } from "vite-plus/test";
import { requestGuards, securityHeaders } from "./request-guard";

// リクエストの文脈はTanStack Startの内部にしかないため、ヘッダーの設定先だけを差し替える。
const responseHeaders = vi.hoisted(() => new Map<string, string>());
vi.mock("@tanstack/react-start/server", () => ({
  setResponseHeader: (name: string, value: string) => responseHeaders.set(name, value),
}));

const origin = "https://roadmap.test";
const api = `${origin}/api/workspaces/w/roadmaps/r`;

// src/start.tsと同じ順でミドルウェアを通し、最後まで届いたときだけrunを呼ぶ。
const send = async (
  url: string,
  init: RequestInit = {},
  handlerType: "router" | "serverFn" = "router",
) => {
  const run = vi.fn(() => Response.json({ ok: true }));
  const { requestMiddleware } = await createStart(() => ({
    requestMiddleware: requestGuards,
  })).getOptions();
  const request = new Request(url, init);
  const dispatch = async (index: number): Promise<Response> => {
    const server = requestMiddleware?.[index]?.options.server as
      | ((context: unknown) => Promise<Response>)
      | undefined;
    return server
      ? server({ request, handlerType, context: {}, next: () => dispatch(index + 1) })
      : run();
  };
  responseHeaders.clear();
  const response = await dispatch(0);
  for (const [name, value] of responseHeaders) response.headers.set(name, value);
  return { response, run };
};

const expectSecurityHeaders = (response: Response) => {
  for (const [name, value] of securityHeaders) expect(response.headers.get(name)).toBe(value);
};

describe("状態を変えるAPIの送信元の検査", () => {
  test.each(["POST", "PATCH", "DELETE"])(
    "別オリジンからの%sは403になり、処理に届かない",
    async (method) => {
      const cases: Record<string, string>[] = [
        { origin: "https://other.test" },
        { origin: "null" },
        { "sec-fetch-site": "cross-site" },
        { "sec-fetch-site": "same-site", origin: "https://sub.roadmap.test" },
      ];
      for (const headers of cases) {
        const { response, run } = await send(api, { method, headers });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "forbidden" });
        expect(run).not.toHaveBeenCalled();
        expectSecurityHeaders(response);
      }
    },
  );

  // ルーターはどれもAPIの経路として扱う。
  test.each(["/API/workspaces", "/%61pi/workspaces", "/api/%77orkspaces", "/api/AUTH/sign-out"])(
    "綴りを変えた%sも検査する",
    async (path) => {
      const headers = { origin: "https://other.test", "sec-fetch-site": "cross-site" };
      const { response, run } = await send(`${origin}${path}`, { method: "POST", headers });
      expect(response.status).toBe(403);
      expect(run).not.toHaveBeenCalled();
    },
  );

  test.each(["POST", "PATCH", "DELETE"])("同じオリジンからの%sは通る", async (method) => {
    const cases: Record<string, string>[] = [
      { origin },
      { "sec-fetch-site": "same-origin", origin },
    ];
    for (const headers of cases) {
      const { response, run } = await send(api, { method, headers });
      expect(response.status).toBe(200);
      expect(run).toHaveBeenCalledOnce();
    }
  });

  test("送信元のヘッダーがない要求（ブラウザー以外）は通る", async () => {
    const { response } = await send(api, { method: "POST" });
    expect(response.status).toBe(200);
  });

  test("読み取り、画面の表示、Better Authの経路は検査しない", async () => {
    const headers = { origin: "https://other.test", "sec-fetch-site": "cross-site" };
    expect((await send(api, { headers })).response.status).toBe(200);
    expect((await send(`${origin}/login`, { headers })).response.status).toBe(200);
    const auth = await send(`${origin}/api/auth/sign-in/social`, { method: "POST", headers });
    expect(auth.response.status).toBe(200);
  });
});

test("サーバー関数の既定の検査を保つ", async () => {
  const url = `${origin}/_serverFn/x`;
  const status = async (headers: Record<string, string>) =>
    (await send(url, { headers }, "serverFn")).response.status;
  expect(await status({ "sec-fetch-site": "cross-site" })).toBe(403);
  expect(await status({})).toBe(403);
  expect(await status({ "sec-fetch-site": "same-origin" })).toBe(200);
});

test("画面とAPIの応答にセキュリティヘッダーを付ける", async () => {
  for (const url of [`${origin}/login`, api]) expectSecurityHeaders((await send(url)).response);
});
