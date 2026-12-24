let stop = () => {};

// 再描画で部品が作り直されたり並べ替えられたりすると、フォーカスはbodyに戻る。
// 利用者が別の場所を操作するまで、失われるたびに find の部品へ戻す。
export const keepFocus = (find: () => HTMLElement | null) => {
  stop();
  const restore = () => {
    const active = document.activeElement;
    if (!active || active === document.body) find()?.focus();
  };
  const observer = new MutationObserver(restore);
  const onFocus = (event: FocusEvent) => {
    if (event.target !== find()) stop();
  };
  const onPointer = (event: PointerEvent) => {
    if (!find()?.contains(event.target as Node)) stop();
  };
  stop = () => {
    observer.disconnect();
    document.removeEventListener("focusin", onFocus, true);
    document.removeEventListener("pointerdown", onPointer, true);
  };
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("pointerdown", onPointer, true);
  restore();
};

// 送信の完了時に、フォーカスが元のフォームに残っているか、失われているかを確かめる。
// 送信中も入力欄を無効にしないフォームは、完了とともに消える要素を form に渡す。
export const isFocusUnmoved = (form: HTMLElement | null = null) => {
  const active = document.activeElement;
  // 入力欄を無効にするフォームでは、フォーカスはbodyか無効な部品にある。
  return (
    !active || active === document.body || active.matches(":disabled") || !!form?.contains(active)
  );
};

// 保存の完了時に使う。待つ間に別の場所へ移っていたら、フォーカスを奪わない。
export const keepFocusAfterSave = (
  find: () => HTMLElement | null,
  form: HTMLElement | null = null,
) => {
  if (isFocusUnmoved(form)) keepFocus(find);
};
