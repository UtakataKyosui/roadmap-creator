/**
 * 1枚のカードの移動と保存のモデル（tla-ts で検査する。`vp run tla:check`）。
 *
 * 対象は `use-kanban.ts` の `move` と `retry`、それを使う `TaskBoard.tsx` の `onMove` と `onSettled`。
 * 1枚のカードを3つの位置の間で動かす。画面を閉じる、disabled を切り替える、別の人が1回だけ動かすか削除する、
 * 応答だけが失われる、再取得が失敗する、画面の更新が遅れて古いボタンが押される、を任意の順に挟む。
 * 対象を変えたら、このモデルも合わせて変える。
 *
 * 前提: サーバーは version が一致したときだけ書く（`src/server/task-version.tla.ts` で検査済み）。
 * 送った要求には、いつか応答か通信の失敗が返る。
 * 扱わないもの: 複数のカードの並び順とドラッグ中の画面の並び（../model/KanbanBoard.tla で調べる）、
 * 自動の再試行、閲覧者。
 */

/** "gone" は削除された状態。 */
type Place = "a" | "b" | "c" | "gone";
type Version = 1 | 2 | 3 | 4;

let serverAt: Place = "a";
let serverVersion: Version = 1;
let othersMoved = false;

/** 画面が持つ内容。移動すると、応答を待たずに変える。 */
let shownAt: Place = "a";
let shownVersion: Version = 1;
/** 失敗したときに戻す内容。 */
let beforeAt: Place = "a";
let beforeVersion: Version = 1;

/** 次の移動を受け付けない印（ref）。すぐに変わる。 */
let locked = false;
/** 描かれているボタンの状態。描き直すまで遅れる。 */
let drawnLocked = false;
/** preparing は、onMove が進行中の再取得を止めるのを待つ間。 */
let phase: "idle" | "preparing" | "sending" | "answered" | "settling" = "idle";
let target: Place = "a";
let answer: "none" | "ok" | "error" = "none";
/** 表示している失敗。再試行で送る位置を覚えておく。 */
let failure: "none" | Place = "none";
let open = true;
let disabled = false;

/** 画面に戻ったときなどの再取得。始めた時点の内容を、後から受け取る。 */
let refetching = false;
let refetchedAt: Place = "a";
let refetchedVersion: Version = 1;
/** 最後の再取得の失敗を、画面に示しているか。 */
let refetchFailed = false;

/** 検査用の記録。 */
let inFlight: 0 | 1 | 2 = 0;
let lastResult: "none" | "ok" | "error" = "none";
let overwroteUnseen = false;
/** 最後に保存するか読み直した後に、別の人が変えたか。 */
let changedSince = false;
/** これより後は、利用者も別の人も操作しない。 */
let quiet = false;

const send = (to: Place) => {
  // カードがなければ、useKanban は何もしない。
  if (locked || disabled || shownAt === "gone") return;
  locked = true;
  failure = "none";
  // 進行中の再取得を止める。
  refetching = false;
  target = to;
  phase = "preparing";
  answer = "none";
  lastResult = "none";
};

/** 再取得を止め終わったら、その時点の内容をもとにする。 @fair */
export const prepare = () => {
  if (phase !== "preparing") return;
  // 待つ間の再取得でカードが消えていたら、何も送らずに終わる。
  if (shownAt === "gone") {
    phase = "idle";
    locked = false;
    return;
  }
  beforeAt = shownAt;
  beforeVersion = shownVersion;
  shownAt = target;
  phase = "sending";
  inFlight = inFlight === 0 ? 1 : 2;
};

/** 描かれているボタンが古くても、押せる。 */
export const move = (to: Place) => {
  if (quiet || !open || drawnLocked || to === shownAt) return;
  send(to);
};
export const retry = () => {
  if (quiet || !open || drawnLocked || failure === "none" || locked || disabled) return;
  // 対象のカードがなくなっていれば、失敗の表示だけを消す。
  if (shownAt === "gone") {
    failure = "none";
    lastResult = "none";
    return;
  }
  send(failure);
};

/** @fair */
export const draw = () => {
  drawnLocked = locked;
};

/** 要求が届き、書くか、409を返す。 */
const serve = () => {
  if (serverAt === "gone" || beforeVersion !== serverVersion || serverVersion === 4) return false;
  if (beforeAt !== serverAt) overwroteUnseen = true;
  serverAt = target;
  serverVersion = (serverVersion + 1) as Version;
  changedSince = false;
  return true;
};
/** @fair */
export const respond = () => {
  if (phase !== "sending") return;
  answer = serve() ? "ok" : "error";
  phase = "answered";
  inFlight = 0;
};
/** 書いた後に、応答だけが失われる。 */
export const loseAnswer = () => {
  if (phase !== "sending") return;
  serve();
  answer = "error";
  phase = "answered";
  inFlight = 0;
};
/** 届く前に切れる。または、保存の処理が想定外のエラーで止まる。 */
export const breakOff = () => {
  if (phase !== "sending") return;
  answer = "error";
  phase = "answered";
  inFlight = 0;
};

/** @fair */
export const receive = () => {
  if (phase !== "answered" || answer === "none") return;
  lastResult = answer;
  if (answer === "error") {
    shownAt = beforeAt;
    shownVersion = beforeVersion;
    failure = target;
  }
  phase = "settling";
};

/** 終わった後の再取得。進んでいた再取得は止める。画面を閉じていても、ここまで進める。 */
const settle = () => {
  refetching = false;
  phase = "idle";
  locked = false;
};
/** @fair */
export const settleWithLatest = () => {
  if (phase !== "settling") return;
  shownAt = serverAt;
  shownVersion = serverVersion;
  changedSince = false;
  refetchFailed = false;
  settle();
};
export const settleWithoutLatest = () => {
  if (phase !== "settling") return;
  refetchFailed = true;
  settle();
};

export const startRefetch = () => {
  if (quiet || refetching || phase === "settling") return;
  refetching = true;
  refetchedAt = serverAt;
  refetchedVersion = serverVersion;
};
export const finishRefetch = () => {
  if (!refetching) return;
  refetching = false;
  shownAt = refetchedAt;
  shownVersion = refetchedVersion;
  if (refetchedVersion === serverVersion) changedSince = false;
  refetchFailed = false;
};

export const changeByOther = (to: Place) => {
  if (quiet || othersMoved || serverVersion === 4 || to === serverAt) return;
  othersMoved = true;
  changedSince = true;
  serverAt = to;
  serverVersion = (serverVersion + 1) as Version;
};

/** disabled は次の移動を止めるだけで、送っている保存は止めない。 */
export const toggleDisabled = () => {
  if (quiet) return;
  disabled = !disabled;
};

/** 画面を閉じる。送っている保存は止めない。 */
export const close = () => {
  open = false;
};

/** @fair */
export const settleDown = () => {
  quiet = true;
};

/** 保存は1つずつ送る。 */
export const oneAtATime = () => inFlight !== 2;

/** 読んでいない他人の移動を上書きしない。 */
export const noLostUpdate = () => !overwroteUnseen;

/** 失敗したら、次の操作をするまで必ず失敗を示し、送った位置を覚えている。成功したら示さない。 */
export const failureIsShown = () =>
  phase !== "idle" || lastResult === "none" || (lastResult === "error") === (failure !== "none");

/** 成功の後は、その後に別の人が変えず、再取得の失敗も示していなければ、画面はサーバーと同じ。 */
export const successIsTrue = () =>
  phase !== "idle" ||
  lastResult !== "ok" ||
  changedSince ||
  refetchFailed ||
  refetching ||
  shownAt === serverAt;

/**
 * 操作が止まれば、成功でも失敗でも、画面を閉じていても、保存は最後まで進み、次の操作を受け付ける。
 * @eventually
 */
export const unlocks = () => quiet && !locked && phase === "idle" && !drawnLocked;
