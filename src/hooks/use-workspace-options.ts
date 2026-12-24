import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { getListLabelsQueryOptions, useListLabels } from "@/api/generated/endpoints/labels/labels";
import { useListWorkspaceMembers } from "@/api/generated/endpoints/workspaces/workspaces";

// 担当者とラベルの選択肢。ボード・フォーム・詳細編集で共通に使う。
export const useWorkspaceOptions = (workspaceId: string) => {
  const client = useQueryClient();
  const membersQuery = useListWorkspaceMembers(workspaceId);
  const labelsQuery = useListLabels(workspaceId);

  const members = useMemo(
    () => (membersQuery.data?.status === 200 ? membersQuery.data.data : []),
    [membersQuery.data],
  );
  const labels = useMemo(
    () => (labelsQuery.data?.status === 200 ? labelsQuery.data.data : []),
    [labelsQuery.data],
  );
  const memberById = useMemo(() => new Map(members.map((m) => [m.user.id, m.user])), [members]);
  const labelById = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);

  // 保存の直前に取り直して、削除されたラベルを送らないようにする。
  // 取り直せなければ undefined。古い一覧で判断すると、作ったばかりのラベルを外してしまう。
  const refetchLabels = async () => {
    // オフラインで一時停止すると保存も閉じる操作もできないため、この取得は待たずに失敗させる。
    const options = getListLabelsQueryOptions(workspaceId, {
      query: { networkMode: "always", retry: false, staleTime: 0 },
    });
    try {
      // 一時停止した取得が残っていると、それを待ってしまう。
      await client.cancelQueries({ queryKey: options.queryKey });
      const response = await client.fetchQuery(options);
      return response.status === 200 ? new Set(response.data.map((label) => label.id)) : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    refetchLabels,
    members,
    labels,
    memberById,
    labelById,
    isPending: membersQuery.isPending || labelsQuery.isPending,
    // 取得済みの選択肢があれば、裏の再取得の失敗では選択と保存を止めない。
    error:
      (membersQuery.data ? null : membersQuery.error) ??
      (labelsQuery.data ? null : labelsQuery.error),
  };
};
