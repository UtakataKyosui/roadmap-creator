/**
 * 保存と中継のモデル（tla-ts で検査する。`vp run tla:check`）。
 *
 * 対象は `member-sync.ts`、`document-sync.ts`、`relay-room.ts`。編集できる2人が、それぞれ1回ずつ編集する。
 * 接続は途中で2回まで切れ、送っている途中の通信は失われる。画面を閉じて開き直した場合も、
 * 端末に残した内容から始まるので、切れた場合と同じになる。対象を変えたら、このモデルも合わせて変える。
 *
 * 文書は「どの編集を含むか」だけで表す（1=Aの編集、2=Bの編集、3=両方）。Yjsの統合は順番によらないので、
 * 和集合とする。要約値は内容そのものとする（同じ内容なら同じ値、違う内容なら違う値）。
 *
 * 端末への保存は、編集や受信と同時に終わるとみなす（実際は短い間だけ遅れ、失敗すれば画面に示す）。
 *
 * 扱わないもの: 3人以上、閲覧者と役割の変更、同じ人の別の端末、大きさの上限、Driveのファイルの消失。
 */

/** 含んでいる編集。 */
type Content = 0 | 1 | 2 | 3;
/** 通信。0は、送っているものがないことを表す。 */
type Mail = 0 | 1 | 2 | 3;

const union = (a: Content, b: Content): Content => {
  if (a === b || b === 0) return a;
  return a === 0 ? b : 3;
};

// 名前の終わりのAとBは、その人の画面の値。届くまでの通信は、受け取る側の名前にする。
let docA: Content = 0;
let docB: Content = 0;
let savedA = true;
let savedB = true;
let updateForA: Mail = 0;
let updateForB: Mail = 0;
/** 相手から最後に届いた要約値。切れるまで覚えておく。 */
let heardByA: Mail = 0;
let heardByB: Mail = 0;
/** いまの組み合わせで、もう問い合わせたか。 */
let askedA = false;
let askedB = false;
let askForA = false;
let askForB = false;
/** いまの接続で、要約値を送り終えた内容か。つながるたび、変わるたびに、送り直す。 */
let announcedA = false;
let announcedB = false;
/** 「共有済み」と表示しているか。 */
let sharedA = true;
let sharedB = true;
let connected = false;
let cuts: 0 | 1 | 2 = 0;
/** これより後は、編集も切断もない。 */
let quiet = false;

/** 編集する。つながっていれば相手へ送る。 */
export const editA = () => {
  if (quiet || docA === 1 || docA === 3) return;
  docA = union(docA, 1);
  savedA = false;
  sharedA = false;
  announcedA = false;
  askedA = false;
  if (connected) updateForB = union(updateForB, 1);
};
export const editB = () => {
  if (quiet || docB === 2 || docB === 3) return;
  docB = union(docB, 2);
  savedB = false;
  sharedB = false;
  announcedB = false;
  askedB = false;
  if (connected) updateForA = union(updateForA, 2);
};

/** @fair */
export const settleDown = () => {
  quiet = true;
};

/**
 * つながる。自動でつなぎ直し続けるので、いつかは成功する。
 * @fair
 */
export const connect = () => {
  if (connected) return;
  connected = true;
  announcedA = false;
  askedA = false;
  announcedB = false;
  askedB = false;
};

/** 通信が切れ、送っている途中のものが失われる。 */
export const cut = () => {
  if (quiet || !connected || cuts === 2) return;
  cuts = cuts === 0 ? 1 : 2;
  connected = false;
  updateForA = 0;
  updateForB = 0;
  heardByA = 0;
  heardByB = 0;
  askedA = false;
  askedB = false;
  askForA = false;
  askForB = false;
};

/**
 * 落ち着いたら要約値を送る。
 * @fair
 */
export const announceA = () => {
  if (!connected || announcedA) return;
  announcedA = true;
  // 空の文書の要約値は送らない。
  if (docA === 0 || heardByB === docA) return;
  heardByB = docA;
  askedB = false;
};
/** @fair */
export const announceB = () => {
  if (!connected || announcedB) return;
  announcedB = true;
  // 空の文書の要約値は送らない。
  if (docB === 0 || heardByA === docB) return;
  heardByA = docB;
  askedA = false;
};

/** @fair */
export const receiveUpdateA = () => {
  if (updateForA === 0) return;
  const next = union(docA, updateForA);
  updateForA = 0;
  if (next === docA) return;
  docA = next;
  savedA = false;
  announcedA = false;
  askedA = false;
};
/** @fair */
export const receiveUpdateB = () => {
  if (updateForB === 0) return;
  const next = union(docB, updateForB);
  updateForB = 0;
  if (next === docB) return;
  docB = next;
  savedB = false;
  announcedB = false;
  askedB = false;
};

/**
 * 同じ値なら共有済みとし、違えば足りない変更を1回だけ問い合わせる。送った順に届くので、先の変更を待つ。
 * @fair
 */
export const compareA = () => {
  if (!announcedA || heardByA === 0 || updateForA !== 0) return;
  if (heardByA === docA) sharedA = true;
  else if (!askedA) {
    askedA = true;
    askForB = true;
  }
};
/** @fair */
export const compareB = () => {
  if (!announcedB || heardByB === 0 || updateForB !== 0) return;
  if (heardByB === docB) sharedB = true;
  else if (!askedB) {
    askedB = true;
    askForA = true;
  }
};

/** @fair */
export const answerA = () => {
  if (!askForA) return;
  askForA = false;
  updateForB = union(updateForB, docA);
};
/** @fair */
export const answerB = () => {
  if (!askForB) return;
  askForB = false;
  updateForA = union(updateForA, docB);
};

/** @fair */
export const saveA = () => {
  savedA = true;
};
/** @fair */
export const saveB = () => {
  savedB = true;
};

/** 「共有済み」と示している自分の編集は、相手の端末に必ずある。 */
export const sharedIsTrue = () =>
  (!sharedA || docA === 0 || docA === 2 || docB === 1 || docB === 3) &&
  (!sharedB || docB === 0 || docB === 1 || docA === 2 || docA === 3);

/**
 * 編集も切断も止まれば、2人の画面とDriveは同じ内容に揃い、どちらも共有済みと示す。
 * 止まった後は、内容は増えるだけで、共有済みも戻らないので、揃った状態は崩れない。
 * @eventually
 */
export const converges = () => quiet && docA === docB && savedA && savedB && sharedA && sharedB;
