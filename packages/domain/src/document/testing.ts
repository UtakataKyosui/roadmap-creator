import * as Y from "yjs";
import type { Editor } from "./edit";
import { createWorkspaceDocument, readWorkspace } from "./format";

// 文書のテストで使う、人とワークスペース。

export const workspaceId = "0190a000-0000-7000-8000-000000000001";
export const ownerId = "0190a000-0000-7000-8000-000000000011";
export const memberId = "0190a000-0000-7000-8000-000000000012";
export const viewerId = "0190a000-0000-7000-8000-000000000013";
export const missingId = "0190a000-0000-7000-8000-0000000000ff";

const memberIds = new Set([ownerId, memberId, viewerId]);
export const owner: Editor = { userId: ownerId, role: "owner", memberIds };
export const member: Editor = { userId: memberId, role: "member", memberIds };
export const viewer: Editor = { userId: viewerId, role: "viewer", memberIds };

export const read = (doc: Y.Doc) => readWorkspace(doc, workspaceId, memberIds);

export const createDocument = () => {
  const doc = createWorkspaceDocument(workspaceId);
  return { doc, projectId: read(doc).projects[0]!.id };
};

/** 別の端末が持つ、同じ内容の文書。 */
export const replicaOf = (doc: Y.Doc) => {
  const replica = new Y.Doc();
  Y.applyUpdate(replica, Y.encodeStateAsUpdate(doc));
  return replica;
};

/** 双方の変更を交換し、同じ内容にする。 */
export const exchange = (a: Y.Doc, b: Y.Doc) => {
  const fromA = Y.encodeStateAsUpdate(a);
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, fromA);
};

/** 操作を拒否した理由。拒否したときに文書が変わっていないことも確かめる。 */
export const rejection = (doc: Y.Doc, edit: () => unknown) => {
  const before = Y.encodeStateAsUpdate(doc);
  let result: unknown = "accepted";
  try {
    edit();
  } catch (error) {
    const { code, details } = error as { code?: string; details?: { path: string }[] };
    if (!code) throw error;
    result = details?.length ? details.map(({ path }) => path) : code;
  }
  if (result !== "accepted" && before.toString() !== Y.encodeStateAsUpdate(doc).toString()) {
    throw new Error("拒否した操作が文書を変えている");
  }
  return result;
};
