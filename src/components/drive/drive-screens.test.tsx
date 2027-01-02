// @vitest-environment jsdom
import { Blob as NodeBlob } from "node:buffer";
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { createRoadmap } from "@roadmapper/domain/document/edit";
import { createDocument, owner, workspaceId } from "@roadmapper/domain/document/testing";
import { createFakeDrive } from "@roadmapper/google-drive/testing";
import { DeviceStoreError } from "@/sync/device-store";
import { forgetDriveSession, openDriveSession } from "@/sync/drive-session";
import type { MemberStatus, MemberSync } from "@/sync/member-sync";
import {
  countUnsavedDocuments,
  DeviceNotClearedError,
  disconnectAndClear,
  UnsavedChangesError,
} from "@/sync/sign-out";
import { devUser, renderPage } from "@/testing/ui-harness";
import { DriveConnect } from "./DriveConnect";
import { DriveSection } from "./DriveSection";
import { SaveNotice, SaveStatus } from "./SaveStatus";
import { useSaveStatus } from "./use-save-status";
import { WorkspaceRemoved } from "./WorkspaceRemoved";

vi.mock("@/server/better-auth", () => ({ getAuth: vi.fn() }));
vi.mock("@/server/database", () => ({ database: {} }));
// 数え方と消去は drive-session.test.ts で確かめる。
vi.mock("@/sync/sign-out", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sync/sign-out")>()),
  countUnsavedDocuments: vi.fn(),
  disconnectAndClear: vi.fn(),
}));

const user = userEvent.setup();
let unmount = () => {};
const open = async (page: Parameters<typeof renderPage>[0], path = "/") => {
  const rendered = await renderPage(page, path.split("?")[0]);
  if (path.includes("?")) await rendered.router.navigate({ to: path } as never);
  unmount = rendered.unmount;
};
const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
const alertText = async () => (await screen.findByRole("alert")).textContent;
const returnTo = (form: HTMLFormElement) => new FormData(form).get("returnTo");

let status: string;
let online: boolean;
let authorized: boolean;
let drive: ReturnType<typeof createFakeDrive>;

beforeEach(() => {
  status = "connected";
  online = true;
  authorized = true;
  drive = createFakeDrive();
  vi.stubGlobal("indexedDB", new IDBFactory());
  // jsdomのBlobにはstreamがなく、圧縮できない。
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input === "/api/me/drive-connection") return Response.json({ status });
    if (!online) throw new TypeError("断");
    if (input !== "/api/me/drive-connection/access-token") return drive.fetch(input, init);
    return authorized
      ? Response.json({ userId: devUser.id, accessToken: "token-1", expiresIn: 3599 })
      : Response.json({ code: "drive_not_connected", message: "未連携" }, { status: 409 });
  });
});
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("連携していないとき", () => {
  test("理由と範囲を示し、選んだときだけ、今の画面を戻り先にしてGoogleへ移る", async () => {
    await open(DriveConnect, "/w?projectId=p1&drive=denied#top");
    const button = await screen.findByRole("button", { name: "もう一度連携" });
    const form = button.closest("form")!;
    expect(form.method).toBe("post");
    expect(new URL(form.action).pathname).toBe("/drive/connect");
    expect(returnTo(form)).toBe("/w?projectId=p1#top");
    expect(screen.getByText(/アプリで作ったファイル/)).toBeDefined();
  });

  test.each([
    ["denied", "Googleの画面で許可してください"],
    ["permission_missing", "Google Driveの項目にチェックを入れて"],
    ["wrong_account", devUser.email],
    ["expired", "もう一度お試しください"],
    ["failed", "もう一度お試しください"],
  ])("失敗の理由（%s）を示す", async (result, message) => {
    await open(DriveConnect, `/w?drive=${result}`);
    expect(await alertText()).toContain(message);
  });

  test.each(["", "?drive=connected", "?drive=constructor", "?drive=%3Cb%3E"])(
    "知らない結果（%s）は、表示しない",
    async (query) => {
      await open(DriveConnect, `/w${query}`);
      await screen.findByRole("button", { name: "Google Driveと連携" });
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
});

describe("設定での連携と解除", () => {
  const start = async (unsaved = 0) => {
    vi.mocked(countUnsavedDocuments).mockResolvedValue(unsaved);
    vi.mocked(disconnectAndClear).mockImplementation(async () => {
      status = "disconnected";
    });
    await open(DriveSection);
    await click("連携を解除");
    return screen.findByRole("alertdialog");
  };

  test("確認してから解除し、連携し直せる", async () => {
    const dialog = await start();
    expect(dialog.textContent).toContain("Driveのファイルは残り");
    expect(dialog.textContent).not.toContain("失われます");
    await click("解除する");
    await screen.findByText("連携していません");
    expect(disconnectAndClear).toHaveBeenCalledExactlyOnceWith(devUser.id, 0);
    expect(screen.getByRole("button", { name: "Google Driveと連携" })).toBeDefined();
  });

  test("未保存の変更があれば、失われる数を示す。やめると何もしない", async () => {
    const dialog = await start(2);
    expect(dialog.textContent).toContain("2件");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("やめる"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("連携を解除"));
    expect(disconnectAndClear).not.toHaveBeenCalled();
    await click("連携を解除");
    await click("変更を捨てて解除");
    await screen.findByText("連携していません");
    expect(disconnectAndClear).toHaveBeenCalledExactlyOnceWith(devUser.id, 2);
  });

  test("確認した後に未保存の変更が増えたら、解除せずに、もう一度確認する", async () => {
    const dialog = await start();
    vi.mocked(disconnectAndClear).mockRejectedValueOnce(new UnsavedChangesError(1, false, true));
    await click("解除する");
    expect(await alertText()).toContain("まだ解除していません");
    expect(dialog.textContent).toContain("1件");
    await click("変更を捨てて解除");
    await screen.findByText("連携していません");
    expect(disconnectAndClear).toHaveBeenLastCalledWith(devUser.id, 1);
  });

  test("解除の途中で変更が増えたら、解除済みと示し、残すか捨てるかを選べる", async () => {
    const dialog = await start();
    vi.mocked(disconnectAndClear).mockImplementationOnce(async () => {
      status = "disconnected";
      throw new UnsavedChangesError(1, true, true);
    });
    await click("解除する");
    expect(await alertText()).toContain("連携は解除しました");
    await screen.findByText("連携していません");
    expect(dialog.textContent).toContain("連携し直したときに保存を再開します");
    expect(screen.getByRole("button", { name: "変更を捨てる" })).toBeDefined();
    await click("残す");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(disconnectAndClear).toHaveBeenCalledOnce();
  });

  test("残った変更を端末に保存できていなければ、別のタブでの連携を案内する", async () => {
    const dialog = await start();
    vi.mocked(disconnectAndClear)
      .mockImplementationOnce(async () => {
        status = "disconnected";
        throw new UnsavedChangesError(1, true, false);
      })
      .mockRejectedValueOnce(new UnsavedChangesError(2, false, false));
    await click("解除する");
    await waitFor(() => expect(dialog.textContent).toContain("別のタブで連携し直してください"));
    expect(dialog.textContent).not.toContain("連携し直したときに");
    // 捨てる前にさらに増えても、解除は済んだままと示す。
    await click("変更を捨てる");
    await waitFor(() => expect(dialog.textContent).toContain("2件"));
    expect(await alertText()).toContain("連携は解除しました");

    // 端末やサーバーの失敗で捨てられなくても、解除していないとは示さない。
    for (const cause of [new DeviceStoreError({ cause: undefined }), new TypeError("断")]) {
      vi.mocked(disconnectAndClear).mockRejectedValueOnce(cause);
      await click("変更を捨てる");
      await waitFor(() => expect(dialog.textContent).toContain("捨てられませんでした"));
      expect(await alertText()).toContain("連携は解除しました");
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "変更を捨てる" }).ariaDisabled).not.toBe("true"),
      );
    }
  });

  test("端末の内容を確かめられなければ、確認を出さずに知らせる", async () => {
    vi.mocked(countUnsavedDocuments).mockRejectedValue(new DeviceStoreError({ cause: "失敗" }));
    await open(DriveSection);
    await click("連携を解除");
    expect(await alertText()).toContain("連携を解除していません。もう一度お試しください");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(disconnectAndClear).not.toHaveBeenCalled();
  });

  test("端末の内容を消せなければ、確認を残して知らせる", async () => {
    await start();
    vi.mocked(disconnectAndClear).mockRejectedValue(new DeviceNotClearedError());
    await click("解除する");
    expect(await alertText()).toContain("消せませんでした");
    expect(screen.getByRole("button", { name: "解除する" })).toBeDefined();
  });

  test("許可が切れていれば、再連携と失敗の理由を出す", async () => {
    status = "reconnect_required";
    await open(DriveSection, "/settings?drive=permission_missing");
    const button = await screen.findByRole("button", { name: "再連携" });
    expect(returnTo(button.closest("form")!)).toBe("/settings");
    expect(await alertText()).toContain("チェックを入れて");
  });
});

describe("保存の状態", () => {
  const reconnectMembers = vi.fn();
  const openWorkspace = async (shared: Partial<MemberStatus> = {}) => {
    const session = await openDriveSession(devUser.id);
    const { doc, projectId } = createDocument();
    const sync = session.open({ kind: "workspace", id: workspaceId }, { initial: doc });
    const members: MemberStatus = {
      connection: "connected",
      unshared: false,
      editorsOnline: 0,
      tooLarge: false,
      ...shared,
    };
    const member = {
      getStatus: () => members,
      subscribe: () => () => {},
      reconnect: reconnectMembers,
    } as unknown as MemberSync;
    await open(() => {
      const { view, onAction } = useSaveStatus(sync, member, {
        role: "owner",
        others: { total: 1, editors: 1 },
      });
      return (
        view && (
          <>
            <SaveStatus view={view} onAction={onAction} />
            <SaveNotice view={view} onAction={onAction} />
            <button>内容</button>
          </>
        )
      );
    });
    await screen.findByRole("button", { name: /^保存の状態：保存済み/ });
    const previous = unmount;
    unmount = () => {
      previous();
      void session.close();
      forgetDriveSession();
    };
    return { sync, edit: (name: string) => createRoadmap(doc, owner, projectId, { name }) };
  };
  const shows = (label: string) =>
    screen.findByRole("button", { name: new RegExp(`^保存の状態：${label}`) });
  const details = async () => within(await screen.findByRole("region", { name: "保存の詳細" }));

  test("つながらない間の変更は未保存と示し、つながると、再読み込みせずに保存済みになる", async () => {
    const { sync, edit } = await openWorkspace();
    online = false;
    edit("オフライン");
    await shows("保存中");
    void sync.sync();
    await user.click(await shows("Driveに未保存"));
    const shown = await details();
    expect(shown.getByText("保存済み")).toBeDefined();
    expect(shown.getByText("未保存。つながると自動で保存します")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();

    online = true;
    window.dispatchEvent(new Event("online"));
    await shows("保存済み");
  });

  test("許可が切れたら、変更を端末に残したまま、再連携を選べる", async () => {
    const { sync, edit } = await openWorkspace();
    authorized = false;
    drive.failNext(() => new Response(null, { status: 401 }));
    edit("許可切れ");
    void sync.sync();
    await shows("再連携が必要");
    expect(await alertText()).toContain("変更はこの端末に残っています");
    const button = screen.getByRole("button", { name: "再連携" });
    expect(new URL(button.closest("form")!.action).pathname).toBe("/drive/connect");
  });

  test("見つからないファイルは、選んだときだけ端末の内容から作り直す", async () => {
    const { sync } = await openWorkspace();
    drive.files.clear();
    void sync.sync();
    await shows("ファイルがありません");
    expect(drive.files.size).toBe(0);
    await click("作り直す");
    await shows("保存済み");
    // もう一度保存するときは、メンバーとの接続も確かめ直す。
    expect(reconnectMembers).toHaveBeenCalledOnce();
    expect(drive.files.size).toBeGreaterThan(0);
  });

  test("未共有を添え、Escapeで閉じるとフォーカスが戻る。外へ移っても閉じる", async () => {
    await openWorkspace({ unshared: true });
    const button = await shows("保存済み、他のメンバーには未共有");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect((await details()).getByText(/同時に開くと、自動で届きます/)).toBeDefined();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region")).toBeNull();
    expect(document.activeElement).toBe(button);

    await user.click(button);
    await user.tab();
    expect(document.activeElement?.textContent).toBe("内容");
    expect(screen.queryByRole("region")).toBeNull();

    await user.click(button);
    fireEvent.pointerDown(screen.getByText("内容"));
    await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  });
});

describe("ワークスペースから外されたとき", () => {
  test.each(["応用情報 勉強会", "長い名前".repeat(25)])(
    "開けないことと残るものを示し、一覧へ移れる（%s）",
    async (name) => {
      await open(() => <WorkspaceRemoved name={name} />);
      await screen.findByRole("heading", {
        level: 1,
        name: "このワークスペースのメンバーではなくなりました",
      });
      expect(
        screen.getByText(
          `「${name}」は開けません。あなたのGoogle Driveに保存できた内容は、そのまま残っています。共有していなかった変更は、他のメンバーには届きません。`,
        ),
      ).toBeDefined();
      const link = screen.getByRole("link", { name: "ワークスペースの一覧へ" });
      expect(link.getAttribute("href")).toBe("/workspaces");
    },
  );
});
