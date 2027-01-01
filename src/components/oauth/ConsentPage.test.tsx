// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { ConsentRequest } from "@/api/oauth";
import { devUser, renderPage } from "@/testing/ui-harness";
import { ConsentPage } from "./ConsentPage";

// サーバー側の検証はoauth.test.tsで行う。ここでは表示と、送る内容だけを確かめる。
vi.mock("@/server/better-auth", () => ({ getAuth: vi.fn() }));
vi.mock("@/server/database", () => ({ database: {} }));

const request: ConsentRequest = {
  oauthQuery: "client_id=c&sig=s",
  clientName: "Claude",
  redirectHost: "claude.ai",
  loopback: false,
  scopes: ["roadmap:read", "roadmap:write"],
};

const user = userEvent.setup();
const sent: { url: string; body: unknown }[] = [];
let unmount = () => {};

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    sent.push({ url: String(input), body: JSON.parse(init.body as string) as unknown });
    return Response.json({ message: "invalid" }, { status: 400 });
  });
});

afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

const show = async (value: ConsentRequest | null) => {
  ({ unmount } = await renderPage(() => <ConsentPage request={value} userEmail={devUser.email} />));
};

test.each([
  ["許可する", true],
  ["拒否する", false],
])("「%s」を押すと、署名付きのクエリと一緒に送る", async (name, accept) => {
  await show(request);
  await screen.findByText("claude.ai");
  screen.getByText("タスクを作成・更新する");
  await user.click(screen.getByRole("button", { name }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0].url).toContain("/api/auth/oauth2/consent");
  expect(sent[0].body).toEqual({ accept, oauth_query: request.oauthQuery });
  // 失敗したら理由を出し、もう一度押せる。
  await screen.findByRole("alert");
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false),
  );
});

test("端末内に戻るアプリでは、そのことを知らせる", async () => {
  await show({ ...request, redirectHost: "localhost:3118", loopback: true });
  await screen.findByText(/お使いの端末で動いているアプリ/);
});

test("内容を確かめられなければ、許可のボタンを出さない", async () => {
  await show(null);
  await screen.findByRole("heading", { name: "接続を続けられません" });
  expect(screen.queryByRole("button")).toBeNull();
});
