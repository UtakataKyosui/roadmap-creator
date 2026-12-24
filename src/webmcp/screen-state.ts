// ツールが画面から受け取る状態。画面の部品が書き、ツールは呼ばれた時点の値を読む。

let selectedTaskId: string | null = null;

export const getSelectedTaskId = () => selectedTaskId;

// 編集画面で開いているタスクを伝える。戻り値で取り消す。
export const selectTask = (taskId: string) => {
  selectedTaskId = taskId;
  return () => {
    if (selectedTaskId === taskId) selectedTaskId = null;
  };
};

let session = new AbortController();
const listeners = new Set<() => void>();

export const getSessionSignal = () => session.signal;

export const subscribeSession = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

// ログアウトを始めるときに呼ぶ。画面が切り替わる前でも、すぐにツールを解除する。
// 戻り値は、ログアウトの処理が終わった後に呼ぶ。失敗して画面に残る場合は登録し直す。
export const endAgentSession = () => {
  session.abort();
  return () => {
    session = new AbortController();
    listeners.forEach((listener) => listener());
  };
};
