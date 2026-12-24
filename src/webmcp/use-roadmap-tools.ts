import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { isWebMcpSupported, registerTools } from "./model-context";
import { roadmapTools, type RoadmapToolScope } from "./roadmap-tools";
import { getSelectedTaskId, getSessionSignal, subscribeSession } from "./screen-state";

// ロードマップ画面を開いている間だけ、ツールを登録する。effectはSSRでは動かない。
export const useRoadmapTools = ({ workspaceId, projectId, roadmapId }: RoadmapToolScope) => {
  const client = useQueryClient();
  const session = useSyncExternalStore(subscribeSession, getSessionSignal, () => null);
  useEffect(() => {
    if (!session || !isWebMcpSupported()) return;
    // 画面の切り替え・アンマウント（StrictModeの付け直しを含む）で解除する。
    const controller = new AbortController();
    const lifecycle = AbortSignal.any([controller.signal, session]);
    registerTools(
      roadmapTools({
        client,
        scope: { workspaceId, projectId, roadmapId },
        selectedTaskId: getSelectedTaskId,
        lifecycle,
      }),
      lifecycle,
    );
    return () => controller.abort();
  }, [client, session, workspaceId, projectId, roadmapId]);
};
