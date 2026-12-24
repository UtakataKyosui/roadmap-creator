import type { Project, Roadmap } from "@roadmapper/api-contract/models";
import { useListProjects } from "@/api/generated/endpoints/projects/projects";
import { useGetRoadmap } from "@/api/generated/endpoints/roadmaps/roadmaps";
import { ArchivedNotice, ArchiveResult } from "@/components/state/Archive";
import { useArchiveProject, useArchiveRoadmap, useCanArchiveProject } from "@/hooks/use-archive";
import { useReadOnly } from "@/hooks/use-my-role";

const HIDDEN = "一覧・ヘッダーの切り替え・マイタスクには表示されません。";

export function ArchivedProjectNotice({ project: initial }: { project: Project }) {
  const projects = useListProjects(initial.workspaceId);
  const project = projects.data?.data.find((item) => item.id === initial.id) ?? initial;
  const canRestore = useCanArchiveProject(project.workspaceId);
  const update = useArchiveProject(project.workspaceId);
  if (!project.archivedAt) {
    // ここでの復元の結果を知らせる。先に別の人が復元していたら、競合を伝える。
    // 成功の後に別の場所で変わっていたら、古い結果は出さない。
    const restored = update.data?.data;
    return (
      <ArchiveResult
        done={restored?.version === project.version ? restored : undefined}
        error={update.error}
      />
    );
  }
  return (
    <ArchivedNotice
      message={`このプロジェクトはアーカイブ済みです。${HIDDEN}`}
      pending={update.isPending}
      error={update.error}
      restore={
        canRestore
          ? () =>
              update.mutate({
                workspaceId: project.workspaceId,
                projectId: project.id,
                data: { version: project.version, archived: false },
              })
          : undefined
      }
    />
  );
}

export function ArchivedRoadmapNotice({ roadmap: initial }: { roadmap: Roadmap }) {
  const roadmap = useGetRoadmap(initial.workspaceId, initial.id).data?.data ?? initial;
  const update = useArchiveRoadmap(roadmap.workspaceId, roadmap.projectId);
  const readOnly = useReadOnly(roadmap.workspaceId);
  if (!roadmap.archivedAt) {
    // ここでの復元の結果を知らせる。先に別の人が復元していたら、競合を伝える。
    // 成功の後に別の場所で変わっていたら、古い結果は出さない。
    const restored = update.data?.data;
    return (
      <ArchiveResult
        done={restored?.version === roadmap.version ? restored : undefined}
        error={update.error}
      />
    );
  }
  return (
    <ArchivedNotice
      message={`このロードマップはアーカイブ済みです。${HIDDEN}`}
      pending={update.isPending}
      error={update.error}
      restore={
        readOnly
          ? undefined
          : () =>
              update.mutate({
                workspaceId: roadmap.workspaceId,
                roadmapId: roadmap.id,
                data: { version: roadmap.version, archived: false },
              })
      }
    />
  );
}
