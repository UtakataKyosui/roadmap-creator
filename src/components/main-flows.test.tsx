// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { InvitationAcceptPage } from "@/components/members/InvitationAcceptPage";
import { MembersPage } from "@/components/members/MembersPage";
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
import { authUsers, labels, memberships, taskLabels, tasks, workspaces } from "../../db/schema";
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

describe("タスクの編集画面でのラベル操作", () => {
  // 条件に合う通信だけを横取りする。それ以外はそのままAPIルートへ渡す。
  const intercept = (
    method: string,
    path: RegExp,
    respond: (send: () => Promise<Response>) => Promise<Response>,
  ) => {
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) =>
      (init.method ?? "GET") === method && path.test(input)
        ? respond(() => send(input, init))
        : send(input, init),
    );
  };

  const openLabels = async () => {
    const task = await newTask();
    const onClose = await openEditor({ taskId: task.id });
    await type(TITLE, "書き換えたタイトル");
    await click("ラベルを作成・管理");
    return { task, onClose };
  };

  test("追加したラベルは選択され、タスクの保存で紐づく", async () => {
    const { task, onClose } = await openLabels();
    await type("新しいラベル名", "追加のラベル");
    await click("追加");
    const checkbox = await screen.findByRole<HTMLInputElement>("checkbox", {
      name: "追加のラベル",
    });
    await waitFor(() => expect(checkbox.checked).toBe(true));
    await click("保存");

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const [added] = await db.select().from(labels).where(eq(labels.name, "追加のラベル"));
    expect(await db.select().from(taskLabels)).toMatchObject([
      { taskId: task.id, labelId: added.id },
    ]);
  });

  test("ラベルの追加の応答を待つ間は、タスクを保存しない", async () => {
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    intercept("POST", /\/labels$/, async (send) => {
      await waiting;
      return send();
    });
    const { onClose } = await openLabels();
    await type("新しいラベル名", "追加のラベル");
    await click("追加");
    await click("保存");
    expect(await storedTasks()).toMatchObject([{ title: "元のタイトル", version: 1 }]);

    release();
    await screen.findByRole("checkbox", { name: "追加のラベル" });
    expect(onClose).not.toHaveBeenCalled();
    expect(await storedTasks()).toMatchObject([{ title: "元のタイトル", version: 1 }]);
  });

  test("追加していないラベルの入力があれば、タスクを保存せず入力欄へ移す", async () => {
    const { onClose } = await openLabels();
    await type("新しいラベル名", "書きかけ");
    await click("保存");

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "新しいラベル名" })),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(await storedTasks()).toMatchObject([{ title: "元のタイトル", version: 1 }]);
  });

  test("ラベルの削除後に一覧の再取得が失敗しても、削除したラベルを残さない", async () => {
    await openLabels();
    const [label] = await db.select().from(labels);
    await screen.findByRole("checkbox", { name: label.name });
    intercept("GET", /\/labels$/, () => Promise.resolve(new Response("{}", { status: 500 })));
    await click(`ラベル「${label.name}」を削除`);
    await click("削除する");

    await waitFor(() => expect(screen.queryByRole("checkbox", { name: label.name })).toBeNull());
    expect(screen.queryByRole("button", { name: `ラベル「${label.name}」を削除` })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "新しいラベル名" }));
    expect(await db.select().from(labels)).toHaveLength(0);
  });

  test.each([
    ["保存", "PATCH", "を編集", "保存"],
    ["削除", "DELETE", "を削除", "削除する"],
  ])(
    "ラベルの%sを待つ間に別の欄へ移ったら、フォーカスを奪わない",
    async (_, method, open, send) => {
      let release = () => {};
      const waiting = new Promise<void>((resolve) => (release = resolve));
      intercept(method, /\/labels\/[^/]+$/, async (request) => {
        await waiting;
        return request();
      });
      await openLabels();
      const [label] = await db.select().from(labels);
      const row = `ラベル「${label.name}」${open}`;
      await click(row);
      const panel = within(screen.getByRole("group", { name: "ラベルの作成と管理" }));
      await userEvent.click(panel.getByRole("button", { name: send }));
      const description = screen.getByRole("textbox", { name: "説明" });
      await userEvent.click(description);

      release();
      // 通信が終わると、行は元に戻るか消える。
      await waitFor(() => expect(panel.queryByRole("button", { name: send })).toBeNull());
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "保存" }).ariaDisabled).not.toBe("true"),
      );
      // フォーカスは描画の後の処理で移るため、それが済むのを待つ。
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(document.activeElement).toBe(description);
    },
  );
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

test("メールアドレスが未確認のアカウントで招待を受諾すると、確認するよう案内する", async () => {
  const now = new Date();
  await db.insert(authUsers).values({
    id: userId,
    name: devUser.name,
    email: devUser.email,
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
  });
  const { inviteUrl } = await createInvitation(db, otherUserId, otherWorkspaceId, {
    email: devUser.email,
  });
  const token = inviteUrl.split("/").at(-1)!;
  await render(
    () => <InvitationAcceptPage token={token} userEmail={devUser.email} />,
    "/invitations/token",
  );
  await click("参加する");
  expect((await screen.findByRole("alert")).textContent).toContain("確認されていません");
  // 確認を済ませた後に、ログインし直してこの招待へ戻れる。
  expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /参加する/ })).toBeNull();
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

describe("メンバー管理", () => {
  const openMembers = async () => {
    await db.insert(memberships).values({
      id: "0190a000-0000-7000-8000-0000000000b1",
      workspaceId,
      userId: otherUserId,
      role: "member",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    return render(() => (
      <MembersPage workspace={{ id: workspaceId, name: "開発用" }} currentUserId={userId} />
    ));
  };
  const otherRole = async () =>
    (await db.select().from(memberships).where(eq(memberships.userId, otherUserId))).find(
      (row) => row.workspaceId === workspaceId,
    )?.role;

  test("役割を選んで確認すると変更し、削除は確認してから外す", async () => {
    await openMembers();
    const select = await screen.findByRole("combobox", {
      name: "他のユーザーの役割",
    });
    // 最後のownerである自分には、役割の変更も退会も出さない。
    expect(screen.queryByRole("combobox", { name: "開発ユーザーの役割" })).toBeNull();
    expect(screen.queryByRole("button", { name: "このワークスペースから退会" })).toBeNull();

    await userEvent.selectOptions(select, "viewer");
    expect(await otherRole()).toBe("member");
    await click("変更する");
    await waitFor(async () => expect(await otherRole()).toBe("viewer"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(document.activeElement).toBe(select);

    await click("他のユーザーを削除");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "やめる" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "他のユーザーを削除" }));
    await click("他のユーザーを削除");
    await click("削除する");
    await waitFor(async () => expect(await otherRole()).toBeUndefined());
    await waitFor(() => expect(screen.queryByText("other@example.com")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /参加中のメンバー/ }));
  });

  test("閲覧者には、タスクを変更する操作を出さない", async () => {
    const task = await createTask(db, userId, workspaceId, roadmapId, {
      title: "読むだけ",
      status: "todo",
      priority: "medium",
    });
    await db.update(memberships).set({ role: "viewer" }).where(eq(memberships.userId, userId));
    await openEditor({ taskId: task.id });
    const title = await screen.findByRole<HTMLInputElement>("textbox", { name: TITLE });
    await waitFor(() => expect(title.matches(":disabled")).toBe(true));
    await screen.findByRole("heading", { name: /学習メモ/ });
    for (const name of ["保存", "削除", "メモを投稿"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });
});
