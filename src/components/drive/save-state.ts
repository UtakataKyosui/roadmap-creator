import type { MembershipRole } from "@roadmapper/api-contract/models";
import { can } from "@roadmapper/domain/permissions";
import type { SyncStatus } from "@/sync/document-sync";
import type { MemberStatus } from "@/sync/member-sync";

// 保存と共有の状態を、画面に出す文言に変える。文言は採用したデザイン（#176）に合わせる。

/** 利用者が選べる操作。 */
export type SaveAction =
  /** Googleの画面で許可し直す。 */
  | "reconnect"
  | "login"
  /** 保存をもう一度試す。 */
  | "save"
  /** 見つからないファイルを、端末の内容から作り直す。 */
  | "restore"
  | "reload";

export type SaveTone =
  | "saved"
  | "saving"
  /** 待てば直る。 */
  | "waiting"
  /** 利用者の操作が要る。 */
  | "attention"
  /** 変更を失うおそれがある。 */
  | "danger";

export type SaveView = {
  readonly tone: SaveTone;
  readonly label: string;
  /** 狭い画面で使う短い文言。 */
  readonly shortLabel: string;
  /** 他のメンバーに届いていないことを、ヘッダーに添えるか。 */
  readonly unshared: boolean;
  /** 開いたときの詳細。 */
  readonly device: string;
  readonly drive: string;
  readonly members: string;
  /** 内容の上に出す説明。操作が要るときだけ。 */
  readonly notice?: string;
  readonly action?: { readonly type: SaveAction; readonly label: string };
};

export type SaveContext = {
  readonly sync: SyncStatus;
  /** 1人だけで使っていて、つないでいなければなし。 */
  readonly members: MemberStatus | undefined;
  readonly role: MembershipRole | undefined;
  /** 自分以外のメンバーの数。 */
  readonly others: { readonly total: number; readonly editors: number };
};

type Situation = Pick<SaveView, "tone" | "label" | "shortLabel" | "notice" | "action"> & {
  /** Driveの状態。未保存の変更があれば「未保存。」を前に付ける。 */
  readonly drive: string;
};

const onDevice = "変更はこの端末に残っています。";

const signedOut: Situation = {
  tone: "attention",
  label: "ログインが必要",
  shortLabel: "要対応",
  drive: "ログインが必要です",
  notice: `ログインの期限が切れました。${onDevice}もう一度ログインすると、保存を再開します。`,
  action: { type: "login", label: "ログイン" },
};

const driveSituationOf = ({ sync, members }: SaveContext): Situation => {
  if (members?.connection === "signed_out") return signedOut;
  switch (sync.problem) {
    case "signed_out":
      return signedOut;
    case "reconnect":
      return {
        tone: "attention",
        label: "再連携が必要",
        shortLabel: "要対応",
        drive: "再連携が必要です",
        notice: `${onDevice}Google Driveに保存するには、再連携が必要です。`,
        action: { type: "reconnect", label: "再連携" },
      };
    case "quota":
      return {
        tone: "attention",
        label: "Driveに未保存",
        shortLabel: "要対応",
        drive: "空き容量が足りません",
        notice: `Google Driveの空き容量が足りません。${onDevice}空きを増やしてから、もう一度保存してください。`,
        action: { type: "save", label: "もう一度保存" },
      };
    case "too_large":
      return {
        tone: "attention",
        label: "Driveに未保存",
        shortLabel: "要対応",
        drive: "保存できる大きさを超えました",
        notice:
          "このワークスペースは、保存できる大きさを超えました。使い終えたロードマップを削除すると、保存を再開できます。",
      };
    case "missing":
      return {
        tone: "attention",
        label: "ファイルがありません",
        shortLabel: "要対応",
        drive: "ファイルが見つかりません",
        notice:
          "Google Driveに、このワークスペースのファイルが見つかりません。この端末に残っている内容から作り直せます。",
        action: { type: "restore", label: "作り直す" },
      };
    case "broken":
      return {
        tone: "attention",
        label: "保存を停止中",
        shortLabel: "要対応",
        drive: "ファイルを読めないため、止めています",
        notice:
          "Google Driveのファイルを読めないため、保存を止めています。Driveでファイルの「版を管理」を開き、前の版に戻してください。",
        action: { type: "save", label: "もう一度読む" },
      };
    case "newer":
      return {
        tone: "attention",
        label: "更新が必要",
        shortLabel: "要対応",
        drive: "新しい版のアプリで保存されています",
        notice: "新しい版のアプリで保存されています。再読み込みすると、続けられます。",
        action: { type: "reload", label: "再読み込み" },
      };
    case "unexpected":
      return {
        tone: "attention",
        label: "Driveに未保存",
        shortLabel: "要対応",
        drive: "保存できませんでした",
        notice: `Google Driveに保存できませんでした。${onDevice}`,
        action: { type: "save", label: "もう一度保存" },
      };
    case "incomplete":
      return {
        tone: "waiting",
        label: "変更の到着待ち",
        shortLabel: "到着待ち",
        drive: "一部の変更が届くのを待っています",
      };
    // 保存するものがなければ、つながらなくても困らない。
    case "unavailable":
      if (!sync.unsaved) break;
      return {
        tone: "waiting",
        label: "Driveに未保存",
        shortLabel: "未保存",
        drive: "つながると自動で保存します",
      };
  }
  if (sync.unsaved) {
    return { tone: "saving", label: "保存中…", shortLabel: "保存中…", drive: "保存しています…" };
  }
  return {
    tone: "saved",
    label: "保存済み",
    shortLabel: "保存済み",
    drive: sync.nearLimit ? "保存済み。大きさの上限に近づいています" : "保存済み",
  };
};

type Remedy = Pick<Situation, "action"> & { readonly advice: string };

const saveAgain: SaveView["action"] = { type: "save", label: "もう一度保存" };

// 端末にもDriveにもない変更は、この画面を移ると失われる。移らずに済む直し方だけを示す。
const remedyOf = ({ sync, members }: SaveContext): Remedy => {
  const problem = members?.connection === "signed_out" ? "signed_out" : sync.problem;
  switch (problem) {
    case "signed_out":
      return {
        advice: "別のタブでログインしてから、もう一度保存してください。",
        action: saveAgain,
      };
    case "reconnect":
      return {
        advice: "別のタブでGoogle Driveと再連携してから、もう一度保存してください。",
        action: saveAgain,
      };
    case "quota":
      return {
        advice:
          "Google Driveの空き容量が足りません。空きを増やしてから、もう一度保存してください。",
        action: saveAgain,
      };
    case "too_large":
      return {
        advice:
          "Google Driveには、保存できる大きさを超えたため保存できません。使い終えたロードマップを削除してから、もう一度保存してください。",
        action: saveAgain,
      };
    case "missing":
      return {
        advice:
          "Google Driveにも、このワークスペースのファイルが見つかりません。この画面の内容から作り直せます。",
        action: { type: "restore", label: "作り直す" },
      };
    case "broken":
      return {
        advice:
          "Google Driveのファイルも読めません。別のタブでDriveを開き、ファイルの「版を管理」から前の版に戻してください。",
        action: { type: "save", label: "もう一度読む" },
      };
    case "newer":
      return sync.unsaved
        ? {
            advice:
              "新しい版のアプリで保存されているため、Google Driveにも保存できません。再読み込みすると失われます。ブラウザーの空き容量を増やして、もう一度保存してください。",
            action: saveAgain,
          }
        : {
            advice: "新しい版のアプリで保存されています。再読み込みしてください。",
            action: { type: "reload", label: "再読み込み" },
          };
  }
  return { advice: "ブラウザーの空き容量を確かめてください。", action: saveAgain };
};

const situationOf = (context: SaveContext): Situation => {
  const { sync } = context;
  const situation = driveSituationOf(context);
  if (sync.device !== "failed") return situation;
  const { advice, action } = remedyOf(context);
  return {
    tone: "danger",
    label: "端末に保存できません",
    shortLabel: "保存不可",
    drive: situation.drive,
    notice: `この端末に保存できません。画面を閉じると、変更が失われることがあります。${advice}`,
    action,
  };
};

const unsharedText = (members: MemberStatus) => {
  if (members.tooLarge) return "一度に送れる大きさを超えたため、届けられません";
  return members.editorsOnline > 0
    ? `まだ届いていません。いま${members.editorsOnline}人が開いているので、まもなく届きます`
    : "まだ届いていません。他のメンバーと同時に開くと、自動で届きます";
};

const membersOf = ({ members, role, others }: SaveContext) => {
  if (others.total === 0) {
    return { unshared: false, text: "このワークスペースのメンバーは、あなただけです" };
  }
  if (role && !can(role, "edit")) {
    return { unshared: false, text: "閲覧者のため、共有する変更はありません" };
  }
  // 「共有済み」は、編集できる他のメンバーが持っていることだけを表す。いなければ確かめられない。
  if (others.editors === 0) {
    return { unshared: false, text: "閲覧者には、同時に開くと自動で届きます" };
  }
  if (!members) return { unshared: false, text: "確かめています…" };
  return members.unshared
    ? { unshared: true, text: unsharedText(members) }
    : { unshared: false, text: "編集できるメンバーの1人以上に届いています" };
};

const DEVICE_TEXT = { saved: "保存済み", saving: "保存しています…", failed: "保存できません" };

export const describeSave = (context: SaveContext): SaveView => {
  const { sync } = context;
  const { drive, ...situation } = situationOf(context);
  const { unshared, text } = membersOf(context);
  const pending = sync.unsaved && situation.tone !== "saving";
  return {
    ...situation,
    unshared,
    device: DEVICE_TEXT[sync.device],
    drive: pending ? `未保存。${drive}` : drive,
    members: text,
  };
};
