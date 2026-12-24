type Archivable = { archivedAt?: string | null };

// アーカイブしていないプロジェクトを順に調べ、最初に見つかったロードマップを返す。
export const findFirstRoadmap = async <P extends Archivable, R extends Archivable>(
  projects: readonly P[],
  roadmapsOf: (project: P) => Promise<readonly R[]>,
): Promise<{ project: P; roadmap: R } | undefined> => {
  for (const project of projects) {
    if (project.archivedAt) continue;
    const roadmap = (await roadmapsOf(project)).find((item) => !item.archivedAt);
    if (roadmap) return { project, roadmap };
  }
};
