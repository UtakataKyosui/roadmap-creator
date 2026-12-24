import { readdirSync } from "node:fs";
import { join } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { configure } from "@testing-library/dom";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vite-plus/test";
import { createQueryClient } from "@/api/query-client";
import type { SessionUser } from "@/server/session-user";
import { devFixtures } from "../../db/dev-fixtures";

// 画面の操作テストの土台。画面からのfetchは、APIルートのhandlerへそのまま渡す。

// 混んだCIでも、描画の待ちが時間切れにならないようにする。
configure({ asyncUtilTimeout: 5000 });

// jsdomにないdialogの開閉を補う。closeイベントは、ブラウザーと同じく後から届ける。
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  if (!this.open) return;
  this.open = false;
  setTimeout(() => this.dispatchEvent(new Event("close")));
};
window.scrollTo = () => {};
HTMLElement.prototype.scrollIntoView = () => {};

type Handler = (context: { request: Request; params: Record<string, string> }) => Promise<Response>;

const apiDir = join(import.meta.dirname, "../routes/api");

// ファイル名からパスの正規表現を作る（TanStack Routerのフラットな命名）。
const loadApiRoutes = () =>
  Promise.all(
    readdirSync(apiDir, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/(^|\/)-/.test(file))
      .map(async (file) => {
        const { Route } = (await import(/* @vite-ignore */ `${apiDir}/${file}`)) as {
          Route: { options: { server?: { handlers?: Record<string, Handler> } } };
        };
        const pattern = `/api/${file.replace(/\.tsx?$/, "").replaceAll(".", "/")}`;
        return {
          pattern: new RegExp(
            `^${pattern.replace(/\$(\w*)/g, (_, name: string) => `(?<${name || "_splat"}>${name ? "[^/]+" : ".*"})`)}$`,
          ),
          handlers: Route.options.server?.handlers ?? {},
        };
      }),
  );

// fetchをAPIルートにつなぐ。戻り値は後始末。
export const connectApi = async () => {
  const routes = await loadApiRoutes();
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const { method = "GET", headers, body } = init;
    const request = new Request(new URL(input, window.location.origin), { method, headers, body });
    const { pathname } = new URL(request.url);
    for (const { pattern, handlers } of routes) {
      const match = pattern.exec(pathname);
      if (match) return handlers[method]({ request, params: { ...match.groups } });
    }
    throw new Error(`APIルートがありません: ${method} ${pathname}`);
  });
  return () => vi.unstubAllGlobals();
};

export const devUser: SessionUser = {
  id: devFixtures.userId,
  name: "開発ユーザー",
  email: "dev@example.com",
  avatarUrl: null,
};

// 画面を、アプリと同じQueryClientとルーターの文脈で描く。移動先は空の画面にする。
export const renderPage = async (page: () => ReactNode, path = "/") => {
  const queryClient = createQueryClient();
  const rootRoute = createRootRouteWithContext<{ user: SessionUser }>()();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path, component: page }),
      createRoute({ getParentRoute: () => rootRoute, path: "$", component: () => null }),
    ]),
    context: { user: devUser },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  root.render(
    <QueryClientProvider client={queryClient}>
      {/* テスト用のルーターは、アプリの登録型（Register）と別の形になる。 */}
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const unmount = () => {
    root.unmount();
    queryClient.clear();
    container.remove();
  };
  return { router, unmount };
};
