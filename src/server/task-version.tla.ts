/**
 * タスク更新の楽観ロックのモデル（tla-ts で検査する。`pnpm tla:check`）。
 *
 * 対象は `tasks.ts` の `updateTask`。2人が同じタスクを読み、それぞれのタイミングで
 * title と labelIds を PATCH する。`updateTask` を変えたら、このモデルも合わせて変える。
 *
 * 前提: D1 の batch は1トランザクションなので、`save` は分割されない1ステップとする。
 * 扱わないもの: 削除（404）、並び順、権限、入力検証。
 */

type Client = "alice" | "bob";
type Author = "initial" | Client;

/** version は無限に増えるため、探索はここで打ち切る。 */
const maxVersion = 4;

let task: { version: number; titleBy: Author; labelsBy: Author } = {
  version: 1,
  titleBy: "initial",
  labelsBy: "initial",
};

/** 各クライアントが画面に持っている内容。 */
let seen: Record<Client, { version: number; titleBy: Author }> = {
  alice: { version: 1, titleBy: "initial" },
  bob: { version: 1, titleBy: "initial" },
};

/** 検査用: 一度も読んでいない他人の変更を上書きしたら true。 */
let overwroteUnseenChange = false;

/** GET: 現在の内容を読み直す（409 のあとの再取得もこれ）。 */
export const read = (client: Client) => {
  seen[client] = { version: task.version, titleBy: task.titleBy };
};

/** PATCH: 不一致なら何も書かずに 409、一致ならラベルとタスクを更新して version を進める。 */
export const save = (client: Client) => {
  if (task.version >= maxVersion) return;
  const base = seen[client];

  // batch内の順序どおり、ラベルの付け替え（versionを条件にする）がタスク更新より先。
  if (task.version === base.version) task.labelsBy = client;

  if (task.version !== base.version) return; // 409 version_conflict
  if (task.titleBy !== base.titleBy) overwroteUnseenChange = true;
  task.titleBy = client;
  task.version += 1;
  // 成功した応答は更新後のタスクを返す。
  seen[client] = { version: task.version, titleBy: task.titleBy };
};

export const noLostUpdate = () => !overwroteUnseenChange;

/** 409 になった PATCH はラベルも変えず、成功した PATCH は両方を変える。 */
export const titleAndLabelsStayTogether = () => task.titleBy === task.labelsBy;
