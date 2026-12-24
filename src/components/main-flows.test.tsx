// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { InvitationAcceptPage } from "@/components/members/InvitationAcceptPage";
import { TaskEditor, type EditorSelection } from "@/components/task/TaskEditor";
import { WorkspacesPage } from "@/components/workspaces/WorkspacesPage";
import { createInvitation } from "@/server/invitations";
import { createRoadmap } from "@/server/roadmaps";
import { createTask, updateTask } from "@/server/tasks";
import {
  createTestDb,
  otherUserId,
  otherWorkspaceId,
  otherWorkspaceProjectId,
  seedTestDb,
} from "@/server/testing/test-db";
import { connectApi, devUser, renderPage } from "@/testing/ui-harness";
import { memberships, tasks, workspaces } from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";

// 主要な画面操作のテスト。画面からAPIルート、サーバー処理、テスト用DBまでを通して確かめる。

const holder = vi.hoisted(() => ({ db: {} as object }));
// 認証の環境変数がないため、テスト（開発ビルド扱い）では開発用ユーザーになる。
vi.mock("void/env", () => ({ env: {} }));
// void/dbをテストDBに置き換える。DBはテストごとに作り直すため、参照はその都度引き直す。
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

// 文字入力と描画の待ちがあるため、混んだCIでも時間切れにならないようにする。
vi.setConfig({ testTimeout: 30_000 });

const { userId, workspaceId, roadmapId } = devFixtures;
const scope = { workspaceId, roadmapId };
const TITLE = "学ぶこと・取り組むこと（必須）";

let db: ReturnType<typeof createTestDb>["db"];
let disconnect: () => void;
let unmount: (() => void) | undefined;

beforeEach(async () => {
  const testDb = createTestDb();
  seedTestDb(testDb.sqlite);
  db = testDb.db;
  holder.db = db;
  disconnect = await connectApi();
  // 招待の送信は行わないため、開発ビルドのログだけを抑える。
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
  disconnect();
});

const render = async (...args: Parameters<typeof renderPage>) => {
  const page = await renderPage(...args);
  unmount = page.unmount;
  return page;
};

// 選択肢の読み込み中などで無効なボタンは、押せるようになるのを待つ。
const click = async (name: string | RegExp) => {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name });
  await waitFor(() => expect(button.disabled).toBe(false));
  await userEvent.click(button);
};

const type = async (name: string, value: string) => {
  const input = await screen.findByRole("textbox", { name });
  await userEvent.clear(input);
  await userEvent.type(input, value);
};

const openEditor = async (selection: EditorSelection) => {
  const onClose = vi.fn();
  await render(() => <TaskEditor scope={scope} selection={selection} onClose={onClose} />);
  return onClose;
};

const newTask = () =>
  createTask(db, userId, workspaceId, roadmapId, {
    title: "元のタイトル",
    status: "todo",
    priority: "medium",
  });

const storedTasks = () => db.select().from(tasks);

describe("タスクの作成・編集・競合", () => {
  test("入力した内容でタスクを作成して閉じる", async () => {
    const onClose = await openEditor({ status: "todo" });
    await type(TITLE, "新しい学習");
    await type("説明", "第1章を読む");
    await click("作成");

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(await storedTasks()).toMatchObject([
      { title: "新しい学習", description: "第1章を読む", createdBy: userId },
    ]);
  });

  test("タスクを編集して保存する", async () => {
    const task = await newTask();
    const onClose = await openEditor({ taskId: task.id });
    await type(TITLE, "書き換えたタイトル");
    await click("保存");

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(await storedTasks()).toMatchObject([{ title: "書き換えたタイトル", version: 2 }]);
  });

  test("他の更新と競合したら上書きせず、最新を読み込み直して保存できる", async () => {
    const task = await newTask();
    const onClose = await openEditor({ taskId: task.id });
    await type(TITLE, "自分の変更");
    await updateTask(db, userId, workspaceId, roadmapId, task.id, {
      title: "先に保存された変更",
      version: 1,
    });
    await click("保存");

    await screen.findByRole("button", { name: /最新の内容を読み込む/ });
    expect(onClose).not.toHaveBeenCalled();
    expect(await storedTasks()).toMatchObject([{ title: "先に保存された変更", version: 2 }]);

    await click(/最新の内容を読み込む/);
    await waitFor(() =>
      expect(screen.getByRole<HTMLInputElement>("textbox", { name: TITLE }).value).toBe(
        "先に保存された変更",
      ),
    );
    await type(TITLE, "読み直してからの変更");
    await click("保存");

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(await storedTasks()).toMatchObject([{ title: "読み直してからの変更", version: 3 }]);
  });
});

test("招待を受諾すると参加して、ロードマップを開く", async () => {
  const roadmap = await createRoadmap(db, otherUserId, otherWorkspaceId, otherWorkspaceProjectId, {
    name: "共有のロードマップ",
  });
  const { inviteUrl } = await createInvitation(db, otherUserId, otherWorkspaceId, {
    email: devUser.email,
  });
  const token = inviteUrl.split("/").at(-1)!;
  const { router } = await render(
    () => <InvitationAcceptPage token={token} userEmail={devUser.email} />,
    "/invitations/token",
  );
  await screen.findByRole("heading", { name: "「別のワークスペース」への招待" });
  await click("参加する");

  const board = `/w/${otherWorkspaceId}/p/${otherWorkspaceProjectId}/r/${roadmap.id}/board`;
  await waitFor(() => expect(router.state.location.pathname).toBe(board));
  const joined = await db.select().from(memberships).where(eq(memberships.userId, userId));
  expect(joined.map((membership) => membership.workspaceId)).toContain(otherWorkspaceId);
});

test("名前を入力して確認すると、ワークスペースを削除する", async () => {
  await render(() => <WorkspacesPage />, "/workspaces");
  await click("「開発用」を削除");
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "完全に削除する" });
  const nameInput = "確認のため、ワークスペース名を入力してください。";

  await type(nameInput, "開発");
  expect(confirm.disabled).toBe(true);
  await type(nameInput, "開発用");
  await click("完全に削除する");

  await waitFor(() => expect(screen.queryByRole("heading", { name: "開発用" })).toBeNull());
  expect((await db.select().from(workspaces)).map((w) => w.id)).toEqual([otherWorkspaceId]);
});
