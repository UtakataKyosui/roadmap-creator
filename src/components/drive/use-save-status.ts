import { useSyncExternalStore } from "react";
import type { DocumentSync } from "@/sync/document-sync";
import type { MemberSync } from "@/sync/member-sync";
import { describeSave, type SaveContext } from "./save-state";
import type { RunSaveAction } from "./SaveStatus";

const nothing = () => () => {};

/** 開いている文書の、保存と共有の状態。端末の内容を読み終えるまでは、viewがない。 */
export const useSaveStatus = (
  document: DocumentSync,
  member: MemberSync | undefined,
  context: Pick<SaveContext, "role" | "others">,
) => {
  const sync = useSyncExternalStore(document.subscribe, document.getStatus, document.getStatus);
  const members = useSyncExternalStore<ReturnType<MemberSync["getStatus"]> | undefined>(
    member?.subscribe ?? nothing,
    () => member?.getStatus(),
    () => undefined,
  );
  const onAction: RunSaveAction = (type) => {
    if (type === "reload") return window.location.reload();
    void (type === "restore" ? document.restore() : document.sync());
    member?.reconnect();
  };
  return {
    view: sync.loaded ? describeSave({ sync, members, ...context }) : undefined,
    onAction,
  };
};
