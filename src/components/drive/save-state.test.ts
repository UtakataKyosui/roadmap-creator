import { describe, expect, test } from "vite-plus/test";
import type { DriveProblem, SyncStatus } from "@/sync/document-sync";
import type { MemberStatus } from "@/sync/member-sync";
import { describeSave, type SaveContext } from "./save-state";

const sync: SyncStatus = {
  loaded: true,
  empty: false,
  device: "saved",
  unsaved: false,
  syncing: false,
  problem: undefined,
  nearLimit: false,
};
const members: MemberStatus = {
  connection: "connected",
  unshared: false,
  editorsOnline: 0,
  tooLarge: false,
};
const view = (
  status: Partial<SyncStatus>,
  context: Partial<Omit<SaveContext, "sync" | "members">> & {
    members?: Partial<MemberStatus>;
  } = {},
) =>
  describeSave({
    role: "member",
    others: { total: 1, editors: 1 },
    ...context,
    sync: { ...sync, ...status },
    members: { ...members, ...context.members },
  });

describe("保存の状態", () => {
  test("保存済み、保存中、保存の待ちを見分ける", () => {
    expect(view({})).toMatchObject({ tone: "saved", label: "保存済み", drive: "保存済み" });
    expect(view({ unsaved: true })).toMatchObject({ tone: "saving", label: "保存中…" });
    // 読み込みだけの通信では、保存中にしない。
    expect(view({ syncing: true }).label).toBe("保存済み");
    expect(view({ nearLimit: true }).drive).toContain("上限に近づいています");
  });

  test("つながらないときは、未保存の変更があるときだけ知らせる", () => {
    expect(view({ problem: "unavailable" }).label).toBe("保存済み");
    expect(view({ problem: "unavailable", unsaved: true })).toMatchObject({
      tone: "waiting",
      label: "Driveに未保存",
      device: "保存済み",
      drive: "未保存。つながると自動で保存します",
    });
  });

  test.each<[DriveProblem, string, string | undefined]>([
    ["reconnect", "再連携が必要", "reconnect"],
    ["signed_out", "ログインが必要", "login"],
    ["quota", "Driveに未保存", "save"],
    ["too_large", "Driveに未保存", undefined],
    ["missing", "ファイルがありません", "restore"],
    ["broken", "保存を停止中", "save"],
    ["newer", "更新が必要", "reload"],
    ["unexpected", "Driveに未保存", "save"],
  ])("操作が要る状態（%s）は、次にすることを示す", (problem, label, action) => {
    const shown = view({ problem, unsaved: true });
    expect(shown).toMatchObject({ tone: "attention", label, shortLabel: "要対応" });
    expect(shown.notice).toBeTruthy();
    expect(shown.action?.type).toBe(action);
    expect(shown.drive.startsWith("未保存。")).toBe(true);
  });

  test("変更が揃うのを待つ間は、操作を求めない", () => {
    expect(view({ problem: "incomplete" })).toMatchObject({
      tone: "waiting",
      label: "変更の到着待ち",
    });
  });

  test("自動で直る状態では、内容の上に説明を出さない", () => {
    for (const problem of ["unavailable", "incomplete"] as const) {
      const shown = view({ problem, unsaved: true });
      expect([shown.notice, shown.action]).toEqual([undefined, undefined]);
    }
  });

  test("端末に保存できないことを、ほかの状態より優先する", () => {
    expect(view({ device: "failed", problem: "reconnect", unsaved: true })).toMatchObject({
      tone: "danger",
      label: "端末に保存できません",
      device: "保存できません",
      action: { type: "save" },
    });
  });

  test("端末に保存できないときは、別のタブでログインか再連携をしてから保存するよう案内する", () => {
    const failed = { device: "failed", unsaved: true } as const;
    expect(view({ ...failed, problem: "reconnect" }).notice).toContain(
      "別のタブでGoogle Driveと再連携",
    );
    expect(view({ ...failed, problem: "signed_out" }).notice).toContain("別のタブでログイン");
    expect(view(failed, { members: { connection: "signed_out" } }).notice).toContain(
      "別のタブでログイン",
    );
    expect(view(failed).notice).toContain("空き容量");
  });

  test.each<[DriveProblem, string, string]>([
    ["missing", "作り直せます", "restore"],
    ["quota", "Google Driveの空き容量が足りません", "save"],
    ["too_large", "使い終えたロードマップを削除", "save"],
    ["broken", "前の版に戻して", "save"],
    // 再読み込みすると変更が失われるので、ボタンは出さない。
    ["newer", "再読み込みすると失われます", "save"],
  ])("端末に保存できない間も、Driveの原因（%s）と直し方を示す", (problem, notice, action) => {
    const shown = view({ device: "failed", problem, unsaved: true });
    expect(shown).toMatchObject({ tone: "danger", label: "端末に保存できません" });
    expect(shown.notice).toContain("画面を閉じると、変更が失われる");
    expect(shown.notice).toContain(notice);
    expect(shown.notice).not.toContain("端末に残って");
    expect(shown.drive.startsWith("未保存。")).toBe(true);
    expect(shown.action?.type).toBe(action);
  });

  test("端末に保存できなくても、Driveに保存済みなら再読み込みできる", () => {
    expect(view({ device: "failed", problem: "newer" }).action?.type).toBe("reload");
  });

  test("未保存の変更がなければ、未保存と書かない", () => {
    expect(view({ problem: "reconnect" }).drive).toBe("再連携が必要です");
    expect(view({ device: "failed" }).drive).toBe("保存済み");
  });

  test("中継だけでログインが切れても、ログインを求める", () => {
    expect(view({}, { members: { connection: "signed_out" } }).action?.type).toBe("login");
  });
});

describe("他のメンバーへの共有", () => {
  test("届いていない変更と、届く条件を示す", () => {
    expect(view({}, { members: { unshared: true } })).toMatchObject({
      unshared: true,
      members: "まだ届いていません。他のメンバーと同時に開くと、自動で届きます",
    });
    expect(view({}, { members: { unshared: true, editorsOnline: 2 } }).members).toContain(
      "いま2人が開いている",
    );
    expect(
      view({}, { members: { unshared: true, editorsOnline: 2, tooLarge: true } }).members,
    ).toContain("届けられません");
  });

  test("届いていても、全員に届いたとは書かない", () => {
    expect(view({})).toMatchObject({
      unshared: false,
      members: "編集できるメンバーの1人以上に届いています",
    });
  });

  test.each([
    ["1人だけ", { others: { total: 0, editors: 0 } }],
    ["閲覧者", { role: "viewer" as const }],
    ["他は閲覧者だけ", { others: { total: 2, editors: 0 } }],
  ])("%sなら、未共有と書かない", (_, context) => {
    expect(view({}, { ...context, members: { unshared: true } }).unshared).toBe(false);
  });

  test("つながる前は、届いたとも届いていないとも書かない", () => {
    const shown = describeSave({
      sync,
      members: undefined,
      role: "member",
      others: { total: 1, editors: 1 },
    });
    expect(shown).toMatchObject({ unshared: false, members: "確かめています…" });
  });
});
