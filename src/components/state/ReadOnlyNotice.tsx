import { Notice } from "./StateViews";

export function ReadOnlyNotice() {
  return <Notice tone="info">閲覧者として参加しているため、内容の追加や変更はできません。</Notice>;
}
