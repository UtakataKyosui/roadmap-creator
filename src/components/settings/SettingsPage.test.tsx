// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { eq } from "drizzle-orm";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { cacheProfile, sessionQueryKey } from "@/api/cache";
import { getListWorkspaceMembersQueryKey } from "@/api/generated/endpoints/workspaces/workspaces";
import { createTestDb, otherUserId, seedTestDb } from "@/server/testing/test-db";
import { connectApi, devUser, renderPage } from "@/testing/ui-harness";
import { memberships, notificationSettings, users, workspaces } from "../../../db/schema";
import { devFixtures } from "../../../db/dev-fixtures";
import { SettingsPage } from "./SettingsPage";

// 設定画面の操作テスト。画面からAPIルート、サーバー処理、テスト用DBまでを通して確かめる。

const holder = vi.hoisted(() => ({ db: {} as object }));
vi.mock("void/db", () => ({
  db: new Proxy(
    {},
    {
      get: (_, key) => {
        const value: unknown = Reflect.get(holder.db, key);
        return typeof value === "function" ? (value.bind(holder.db) as unknown) : value;
      },
    },
  ),
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeaders: () => new Headers() }));

const { userId, workspaceId } = devFixtures;
let db: ReturnType<typeof createTestDb>["db"];
let disconnect: () => void;
let unmount: (() => void) | undefined;

beforeEach(async () => {
  const testDb = createTestDb();
  seedTestDb(testDb.sqlite);
  db = testDb.db;
  holder.db = db;
  disconnect = await connectApi();
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
  disconnect();
});

const open = async () => {
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  ({ unmount } = await renderPage(
    () => <SettingsPage workspace={workspace} currentUserId={userId} />,
    "/settings",
  ));
};

const click = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));
const type = async (name: string, value: string) => {
  const input = await screen.findByRole("textbox", { name });
  await userEvent.clear(input);
  if (value) await userEvent.type(input, value);
};
const section = (name: string) => within(screen.getByRole("region", { name }));
const myName = async () => (await db.select().from(users).where(eq(users.id, userId)))[0].name;

describe("設定画面", () => {
  test("表示名を保存すると、画面に反映して成功を知らせる", async () => {
    await open();
    await click("プロフィールを編集");
    await type("表示名", " 山田 花子 ");
    await click("保存");

    await screen.findByText("表示名を保存しました。");
    expect(await myName()).toBe("山田 花子");
    expect(section("プロフィール").getByText("山田 花子")).toBeDefined();
  });

  test("空白だけの表示名は保存せず、入力を残す。キャンセルで破棄する", async () => {
    await open();
    await click("プロフィールを編集");
    await type("表示名", "   ");
    await click("保存");

    expect((await screen.findByRole("alert")).textContent).toBe("名称を入力してください");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "表示名" }).value).toBe("   ");
    await click("キャンセル");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(await myName()).toBe("開発ユーザー");
  });

  test("保存に失敗したら理由を出して入力を残し、もう一度保存できる", async () => {
    await open();
    await click("プロフィールを編集");
    await type("表示名", "新しい名前");
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) =>
      init.method === "PATCH" ? Promise.reject(new TypeError("offline")) : send(input, init),
    );
    await click("保存");

    expect((await screen.findByRole("alert")).textContent).toContain("ネットワーク");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "表示名" }).value).toBe(
      "新しい名前",
    );
    expect(screen.queryByText("表示名を保存しました。")).toBeNull();
    vi.stubGlobal("fetch", send);
    await click("保存");
    await screen.findByText("表示名を保存しました。");
  });

  test("ワークスペース名を保存して反映し、メンバー数と管理画面への導線を出す", async () => {
    await open();
    await click("ワークスペースを編集");
    await type("ワークスペース名", "新しいチーム");
    await click("保存");

    await screen.findByText("ワークスペース名を保存しました。");
    await waitFor(() => expect(section("ワークスペース").getByText("新しいチーム")).toBeDefined());
    expect(section("メンバー").getByText("参加中のメンバー：1人")).toBeDefined();
    for (const name of ["メンバーを管理", "権限を管理"]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        `/w/${workspaceId}/members`,
      );
    }
  });

  test("通知の受け取りを保存すると概要に反映し、開き直しても保たれる", async () => {
    await open();
    await screen.findByText("2種類とも受け取る");
    await click("通知設定を管理");
    await userEvent.click(screen.getByRole("checkbox", { name: "タスクの担当者に設定されたとき" }));
    await click("保存");

    await screen.findByText("通知設定を保存しました。");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("通知設定を管理"));
    expect(section("通知").getByText("学習メモの投稿だけ受け取る")).toBeDefined();
    expect(await db.select().from(notificationSettings)).toMatchObject([
      { userId, taskAssigned: false, taskCommented: true },
    ]);
    unmount?.();
    await open();
    await screen.findByText("学習メモの投稿だけ受け取る");
  });

  test("通知設定の保存に失敗したら選択を残し、もう一度保存できる", async () => {
    await open();
    await click("通知設定を管理");
    const checkbox = () =>
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "担当するタスクに学習メモが投稿されたとき",
      });
    await userEvent.click(checkbox());
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) =>
      init.method === "PUT" ? Promise.reject(new TypeError("offline")) : send(input, init),
    );
    await click("保存");

    expect((await screen.findByRole("alert")).textContent).toContain("保存できませんでした");
    expect(checkbox().checked).toBe(false);
    vi.stubGlobal("fetch", send);
    await click("保存");
    await screen.findByText("担当者になったときだけ受け取る");
  });

  test("通知設定の保存中は選択を変えられず、送った内容と表示が一致する", async () => {
    await open();
    await click("通知設定を管理");
    const send = globalThis.fetch;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
      if (init.method === "PUT") await gate;
      return send(input, init);
    });
    await click("保存");
    await screen.findByRole("button", { name: "保存中…" });
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "タスクの担当者に設定されたとき",
    });
    await userEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    expect(checkbox.getAttribute("aria-disabled")).toBe("true");

    release();
    await screen.findByText("2種類とも受け取る");
    vi.stubGlobal("fetch", send);
  });

  test("memberにはワークスペース名の編集を出さない", async () => {
    await db.update(memberships).set({ role: "member" }).where(eq(memberships.userId, userId));
    await open();

    await screen.findByText("名称を変更できるのはオーナーと管理者だけです。");
    expect(screen.queryByRole("button", { name: "ワークスペースを編集" })).toBeNull();
    await screen.findByRole("button", { name: "プロフィールを編集" });
  });
});

test("表示名の変更は、ヘッダーのセッションとメンバー一覧のキャッシュに反映する", async () => {
  const queryClient = new QueryClient();
  const me = { id: userId, name: "旧", email: "dev@example.com", createdAt: "t", updatedAt: "t" };
  const other = { ...me, id: otherUserId, name: "他の人" };
  const key = getListWorkspaceMembersQueryKey(workspaceId);
  queryClient.setQueryData(sessionQueryKey, { ...devUser, name: "旧" });
  queryClient.setQueryData<unknown>(key as readonly unknown[], {
    data: [
      { user: me, role: "owner" },
      { user: other, role: "member" },
    ],
  });

  await cacheProfile(queryClient, { ...me, name: "新" });

  expect(queryClient.getQueryData(sessionQueryKey)).toMatchObject({ name: "新" });
  expect(queryClient.getQueryData(key)).toMatchObject({
    data: [{ user: { name: "新" } }, { user: { name: "他の人" } }],
  });
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
});
