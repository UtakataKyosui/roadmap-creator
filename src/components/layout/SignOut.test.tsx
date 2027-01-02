// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  areUnsavedChangesKept,
  DeviceNotClearedError,
  signOutAndClear,
  UnsavedChangesError,
} from "@/sync/sign-out";
import { devUser, renderPage } from "@/testing/ui-harness";
import { useSignOut } from "./SignOut";

// 未保存の判定と消去は drive-session.test.ts で確かめる。ここでは確認の画面だけを見る。
vi.mock("@/server/better-auth", () => ({ getAuth: vi.fn() }));
vi.mock("@/server/database", () => ({ database: {} }));
vi.mock("@/sync/sign-out", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sync/sign-out")>()),
  signOutAndClear: vi.fn(),
  areUnsavedChangesKept: vi.fn(),
}));

const user = userEvent.setup();
let page: Awaited<ReturnType<typeof renderPage>>;

function Page() {
  const { signOut, failure, confirm } = useSignOut();
  return (
    <>
      <button onClick={signOut}>ログアウト</button>
      {failure && <p role="alert">{failure}</p>}
      {confirm}
    </>
  );
}

beforeEach(async () => {
  vi.mocked(signOutAndClear).mockResolvedValue();
  vi.mocked(areUnsavedChangesKept).mockResolvedValue(true);
  page = await renderPage(Page);
});
afterEach(() => {
  page.unmount();
  vi.resetAllMocks();
});
const start = async () => user.click(await screen.findByRole("button", { name: "ログアウト" }));
const pathname = () => page.router.state.location.pathname;

test("未保存の変更がなければ、確認せずにログアウトする", async () => {
  await start();
  await waitFor(() => expect(pathname()).toBe("/login"));
  expect(signOutAndClear).toHaveBeenCalledExactlyOnceWith(devUser.id, 0);
});

test("未保存の変更があれば、失われることを示し、選んだときだけログアウトする", async () => {
  // 確認している間に、別のタブで増えることがある。
  const unsaved = [2, 2, 3];
  vi.mocked(signOutAndClear).mockImplementation(async (_, acknowledged) => {
    const count = unsaved.shift() ?? 3;
    if (count > acknowledged) throw new UnsavedChangesError(count, false, true);
  });
  await start();
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("2件");
  await user.click(screen.getByRole("button", { name: "ログアウトしない" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(pathname()).toBe("/");
  await waitFor(() => expect(document.activeElement?.textContent).toBe("ログアウト"));

  await start();
  await user.click(await screen.findByRole("button", { name: "変更を捨ててログアウト" }));
  await waitFor(() => expect(screen.getByRole("alertdialog").textContent).toContain("3件"));
  expect(pathname()).toBe("/");
  await user.click(screen.getByRole("button", { name: "変更を捨ててログアウト" }));
  await waitFor(() => expect(pathname()).toBe("/login"));
});

test.each([
  ["残してログイン画面へ", 1],
  ["変更を捨てる", 2],
])(
  "ログアウトの途中で変更が増えたら、済んだことを示す。「%s」でログイン画面へ移る",
  async (name, calls) => {
    vi.mocked(signOutAndClear).mockRejectedValueOnce(new UnsavedChangesError(1, true, true));
    await start();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("まだ消していません");
    await user.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(pathname()).toBe("/login"));
    expect(signOutAndClear).toHaveBeenCalledTimes(calls);
  },
);

const stay = async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(pathname()).toBe("/");
  return screen.getByRole("alertdialog").textContent;
};

test("残った変更を端末に保存できていなければ、画面に留まり、保存できてから移る", async () => {
  vi.mocked(signOutAndClear)
    .mockRejectedValueOnce(new UnsavedChangesError(1, true, false))
    // 保存し直しても残っている。
    .mockRejectedValueOnce(new UnsavedChangesError(1, false, false))
    .mockRejectedValueOnce(new TypeError("断"));
  await start();
  await screen.findByRole("alertdialog");
  expect(screen.queryByRole("button", { name: "残してログイン画面へ" })).toBeNull();
  expect(screen.getByRole("link").getAttribute("target")).toBe("_blank");
  await user.keyboard("{Escape}");
  expect(await stay()).toContain("別のタブで");

  await user.click(screen.getByRole("button", { name: "もう一度保存" }));
  expect(await stay()).toContain("ログアウトしましたが");
  await user.click(screen.getByRole("button", { name: "もう一度保存" }));
  await screen.findAllByRole("alert");
  const text = await stay();
  expect(text).toContain("もう一度お試しください");
  expect(text).not.toContain("ログアウトできませんでした");
  expect(vi.mocked(signOutAndClear).mock.calls.map(([, acknowledged]) => acknowledged)).toEqual([
    0, 0, 0,
  ]);

  await user.click(screen.getByRole("button", { name: "もう一度保存" }));
  await waitFor(() => expect(pathname()).toBe("/login"));
});

test("「残して」を選んだときに端末へ保存できなくなっていたら、移らない", async () => {
  vi.mocked(signOutAndClear).mockRejectedValueOnce(new UnsavedChangesError(1, true, true));
  vi.mocked(areUnsavedChangesKept).mockResolvedValue(false);
  await start();
  await user.click(await screen.findByRole("button", { name: "残してログイン画面へ" }));
  await screen.findByRole("button", { name: "もう一度保存" });
  await stay();
});

test("端末の内容を消せなければ、画面に残して知らせる", async () => {
  vi.mocked(signOutAndClear).mockRejectedValue(new DeviceNotClearedError());
  await start();
  expect((await screen.findByRole("alert")).textContent).toContain("消せませんでした");
  expect(pathname()).toBe("/");
});
