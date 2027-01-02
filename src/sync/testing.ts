import { Effect } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { vi } from "vite-plus/test";
import { createFakeDrive } from "@roadmapper/google-drive/testing";
import { createDriveClient } from "@roadmapper/google-drive/client";

// 同期のテストの土台。模擬のDriveと、端末ごとのIndexedDBを使う。
// IndexedDBと圧縮は実際の時間で動くため、タイマーだけを模擬の時計にする。

export const useTestClock = () =>
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });

const realSetTimeout = globalThis.setTimeout;
const realTick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 模擬の時計を進めながら、裏の処理を進める。 */
export const advance = async (ms: number) => {
  const step = 250;
  for (let passed = 0; passed < ms; passed += step) {
    await vi.advanceTimersByTimeAsync(step);
    for (let i = 0; i < 5; i += 1) await realTick();
  }
};

/**
 * 条件が成り立つまで、模擬の時計を進める。
 * 圧縮など実際の時間がかかる処理もあるため、しばらく進めても成り立たなければ、実際にも待つ。
 */
export const until = async (condition: () => boolean) => {
  for (let count = 0; !condition(); count += 1) {
    if (count > 1_000) {
      throw new Error(`時間内に成り立ちませんでした: ${condition.toString()}`);
    }
    await advance(250);
    if (count > 100) await new Promise((resolve) => realSetTimeout(resolve, 10));
  }
};

/** 約束が終わるまで、模擬の時計を進める。 */
export const finish = async <A>(promise: Promise<A>): Promise<A> => {
  let settled = false;
  const mark = () => {
    settled = true;
  };
  promise.then(mark, mark);
  await until(() => settled);
  return promise;
};

/** 新しい端末に替える。前の端末の内容は見えなくなる。 */
export const switchDevice = (factory = new IDBFactory()) => {
  vi.stubGlobal("indexedDB", factory);
  return factory;
};

export { createFakeDrive };

export const fakeClient = (drive: ReturnType<typeof createFakeDrive>) =>
  createDriveClient({ getAccessToken: () => Effect.succeed("token-1"), fetch: drive.fetch });
