import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouteContext, useRouter } from "@tanstack/react-router";
import { Archive, Building2, ChevronRight, Pencil, Plus, Trash2, Users } from "lucide-react";
import { useId, useRef, useState } from "react";
import { apiErrorMessage } from "@/api/error-message";
import {
  getListProjectsQueryKey,
  useCreateProject,
  useListProjects,
  useUpdateProject,
  type listProjectsResponseSuccess,
} from "@/api/generated/endpoints/projects/projects";
import {
  getListWorkspacesQueryKey,
  useCreateWorkspace,
  useListWorkspaces,
  useListWorkspaceMembers,
  useDeleteWorkspace,
  useUpdateWorkspace,
  type listWorkspacesResponseSuccess,
} from "@/api/generated/endpoints/workspaces/workspaces";
import type { Workspace, Project } from "@roadmapper/api-contract/models";
import { AppHeader, PageHeader } from "@/components/layout/AppShell";
import { ArchivedList, ArchiveResult } from "@/components/state/Archive";
import { EmptyState, ErrorState, LoadingState, RefetchNotice } from "@/components/state/StateViews";
import { useArchiveProject } from "@/hooks/use-archive";
import { Button, buttonVariants } from "@roadmapper/ui/components/ui/button";
import { fieldClass } from "@roadmapper/ui/lib/field";
import { cn } from "@roadmapper/ui/lib/utils";
import { cacheProjectName, cacheWorkspaceName, removeWorkspaceCache } from "@/api/cache";
import { keepFocus, keepFocusAfterSave } from "@/lib/keep-focus";
import { NameEditor } from "./NameEditor";

export function WorkspacesPage() {
  const queryClient = useQueryClient();
  const workspaces = useListWorkspaces();
  const create = useCreateWorkspace();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [createdName, setCreatedName] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    if (create.isPending) return;
    const trimmed = name.trim();
    setCreatedName(null);
    if (!trimmed || name.length > 100) {
      setError(
        !trimmed
          ? "ワークスペース名を入力してください。"
          : "ワークスペース名は100文字以内で入力してください。",
      );
      inputRef.current?.focus();
      return;
    }
    setError(null);
    try {
      const result = await create.mutateAsync({ data: { name: trimmed } });
      setName("");
      setCreatedName(result.data.name);
      // 保存後の一覧取得が失敗しても、作成済みのワークスペースへの導線を残す。
      await queryClient.cancelQueries({ queryKey: getListWorkspacesQueryKey() });
      queryClient.setQueryData<listWorkspacesResponseSuccess>(
        getListWorkspacesQueryKey(),
        (current) => ({
          ...result,
          status: 200,
          data: [
            ...(current?.data.filter((workspace) => workspace.id !== result.data.id) ?? []),
            result.data,
          ].sort((a, b) => a.name.localeCompare(b.name)),
        }),
      );
      void queryClient.invalidateQueries({ queryKey: getListWorkspacesQueryKey() });
    } catch (cause) {
      setError(apiErrorMessage(cause));
    }
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <AppHeader trail={["ワークスペース"]} />
      <main className="page-column flex-1">
        <PageHeader
          title="ワークスペース"
          description="作業するワークスペースを選ぶか、新しく作成します。"
        />
        <div className="page-split">
          <section aria-labelledby="workspace-list-title">
            <h2 id="workspace-list-title" className="mb-3 text-base font-bold">
              参加しているワークスペース
            </h2>
            {workspaces.isPending ? (
              <LoadingState />
            ) : workspaces.isError && !workspaces.data ? (
              <ErrorState error={workspaces.error} onRetry={() => void workspaces.refetch()} />
            ) : workspaces.data?.data.length ? (
              <div className="space-y-3">
                {workspaces.data.data.map((workspace) => (
                  <WorkspaceCard
                    key={workspace.id}
                    workspace={workspace}
                    onDeleted={() => setCreatedName(null)}
                  />
                ))}
              </div>
            ) : (
              <div className="rounded-lg border bg-surface">
                <EmptyState
                  icon={<Building2 />}
                  title="ワークスペースがありません"
                  description="「新しいワークスペース」で名前を決めると、ロードマップを作り始められます。"
                />
              </div>
            )}
          </section>
          <section
            className="rounded-lg border bg-surface p-5"
            aria-labelledby="workspace-create-title"
          >
            <h2 id="workspace-create-title" className="mb-3 text-base font-bold">
              新しいワークスペース
            </h2>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <label htmlFor={inputId} className="mb-1.5 block text-[13px] font-semibold">
                ワークスペース名
              </label>
              <div className="flex flex-wrap items-start gap-3">
                <input
                  id={inputId}
                  ref={inputRef}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={create.isPending}
                  required
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${hintId} ${errorId}` : hintId}
                  placeholder="例：学習チーム"
                  className={cn(fieldClass, "flex-1 basis-60")}
                />
                <Button type="submit" size="lg" className="flex-1" disabled={create.isPending}>
                  <Plus aria-hidden />
                  {create.isPending ? "作成中…" : "作成する"}
                </Button>
              </div>
              <p id={hintId} className="mt-2 text-[13px] text-muted-foreground">
                100文字以内。初期プロジェクト「マイプロジェクト」も作成されます。
              </p>
              {error && (
                <p id={errorId} role="alert" className="mt-2 text-[13px] text-danger">
                  {error}
                </p>
              )}
              {createdName && (
                <p role="status" className="mt-3 text-[13px] text-indigo">
                  「{createdName}
                  」を作成しました。一覧のプロジェクトからロードマップを作成できます。
                </p>
              )}
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}

function WorkspaceCard({ workspace, onDeleted }: { workspace: Workspace; onDeleted: () => void }) {
  const projects = useListProjects(workspace.id);
  const { user } = useRouteContext({ from: "__root__" });
  const members = useListWorkspaceMembers(workspace.id);
  const owner = members.data?.data.some(
    (member) => member.user.id === user?.id && member.role === "owner",
  );
  const manager = members.data?.data.some(
    (member) => member.user.id === user?.id && member.role !== "member",
  );
  const [editing, setEditing] = useState(false);
  const update = useUpdateWorkspace();
  const router = useRouter();
  const queryClient = useQueryClient();
  const remove = useDeleteWorkspace();
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const confirmationId = useId();
  const editRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const closeEditor = () => {
    keepFocus(() => editRef.current);
    setEditing(false);
  };
  const activeProjects = projects.data?.data.filter((project) => !project.archivedAt) ?? [];
  const archivedProjects = projects.data?.data.filter((project) => project.archivedAt) ?? [];
  const archive = useArchiveProject(workspace.id);
  const setArchived = (project: Project, archived: boolean) =>
    archive.mutate({
      workspaceId: workspace.id,
      projectId: project.id,
      data: { version: project.version, archived },
    });
  return (
    <article className="rounded-lg border bg-surface px-5 pt-4 pb-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {editing ? (
          <NameEditor
            initial={workspace}
            label="ワークスペース名"
            onCancel={closeEditor}
            onRefresh={() =>
              queryClient.invalidateQueries({ queryKey: getListWorkspacesQueryKey() })
            }
            onSave={async (data) => {
              const result = await update.mutateAsync({ workspaceId: workspace.id, data });
              await cacheWorkspaceName(queryClient, result.data);
              keepFocusAfterSave(() => editRef.current);
              setEditing(false);
              void router.invalidate();
            }}
          />
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="min-w-0 text-base font-bold break-words">{workspace.name}</h3>
            {manager && (
              <Button
                ref={editRef}
                variant="ghost"
                size="icon-sm"
                aria-label={`ワークスペース「${workspace.name}」の名称を編集`}
                disabled={confirming}
                onClick={() => setEditing(true)}
              >
                <Pencil aria-hidden />
              </Button>
            )}
          </div>
        )}
        <div className="-mx-2.5 flex items-center gap-1">
          <Link
            to="/w/$workspaceId/members"
            params={{ workspaceId: workspace.id }}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <Users aria-hidden />
            メンバー
          </Link>
          {owner && (
            <Button
              ref={deleteRef}
              variant="ghost"
              size="sm"
              className="text-danger"
              onClick={() => {
                setEditing(false);
                setConfirming(true);
                remove.reset();
              }}
              aria-label={`「${workspace.name}」を削除`}
            >
              <Trash2 aria-hidden />
              削除
            </Button>
          )}
        </div>
      </div>
      {projects.isError && projects.data && (
        <div className="mt-3">
          <RefetchNotice error={projects.error} onRetry={() => void projects.refetch()} />
        </div>
      )}
      {projects.isPending ? (
        <LoadingState label="プロジェクトを読み込み中…" />
      ) : !projects.data ? (
        <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
      ) : activeProjects.length ? (
        <ul className="mt-3 divide-y border-t">
          {activeProjects.map((project) => (
            <ProjectName
              key={project.id}
              project={project}
              canEdit={!!manager && !confirming}
              archiving={archive.isPending}
              onArchive={() => setArchived(project, true)}
            />
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[13px] text-muted-foreground">
          アクティブなプロジェクトがありません。
        </p>
      )}
      <div className="mt-2 empty:hidden">
        <ArchiveResult done={archive.data?.data} error={archive.error} />
      </div>
      <div className="mb-2 empty:hidden">
        <ArchivedList
          title="アーカイブ済みのプロジェクト"
          items={archivedProjects}
          pending={archive.isPending}
          restore={manager && !confirming ? (project) => setArchived(project, false) : undefined}
          renderItem={(project) => (
            <Link
              to="/w/$workspaceId/p/$projectId"
              params={{ workspaceId: workspace.id, projectId: project.id }}
              className="block py-1 font-semibold hover:text-indigo hover:underline"
            >
              {project.name}
            </Link>
          )}
        />
      </div>
      {manager && !confirming && <ProjectCreator workspaceId={workspace.id} />}
      {confirming && (
        <section
          aria-label="ワークスペースの削除確認"
          className="mt-3 mb-2 space-y-3 rounded-sm border border-danger/40 bg-danger-tint p-4"
        >
          <h4 className="text-sm font-bold break-words">「{workspace.name}」を削除しますか？</h4>
          <p className="text-[13px]">
            配下のプロジェクト、ロードマップ、タスク、コメント、招待もすべて削除されます。この操作は取り消せません。
          </p>
          <label htmlFor={confirmationId} className="block text-[13px]">
            確認のため、ワークスペース名を入力してください。
          </label>
          <input
            id={confirmationId}
            value={confirmation}
            disabled={remove.isPending}
            onChange={(event) => setConfirmation(event.target.value)}
            autoComplete="off"
            className={cn(fieldClass, "w-full")}
          />
          {remove.error && (
            <p role="alert" className="text-[13px] text-danger">
              {apiErrorMessage(remove.error)}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              variant="destructive"
              className="bg-danger text-white hover:bg-danger/90"
              disabled={confirmation !== workspace.name || remove.isPending}
              onClick={() =>
                remove.mutate(
                  { workspaceId: workspace.id },
                  {
                    onSuccess: async () => {
                      await removeWorkspaceCache(queryClient, workspace.id);
                      onDeleted();
                    },
                  },
                )
              }
            >
              {remove.isPending ? "削除中…" : "完全に削除する"}
            </Button>
            <Button
              variant="outline"
              disabled={remove.isPending}
              onClick={() => {
                keepFocus(() => deleteRef.current);
                setConfirming(false);
                setConfirmation("");
              }}
            >
              キャンセル
            </Button>
          </div>
        </section>
      )}
    </article>
  );
}

function ProjectCreator({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [createdName, setCreatedName] = useState<string | null>(null);
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const create = useCreateProject();
  const queryClient = useQueryClient();
  const openRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    keepFocus(() => openRef.current);
    setOpen(false);
  };
  return (
    <div className="border-t pt-3">
      {open ? (
        <form
          noValidate
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (create.isPending) return;
            const trimmed = name.trim();
            if (!trimmed || name.length > 100) {
              setError(
                !trimmed
                  ? "プロジェクト名を入力してください。"
                  : "プロジェクト名は100文字以内で入力してください。",
              );
              inputRef.current?.focus();
              return;
            }
            setError(null);
            try {
              const result = await create.mutateAsync({ workspaceId, data: { name: trimmed } });
              const key = getListProjectsQueryKey(workspaceId);
              await queryClient.cancelQueries({ queryKey: key });
              queryClient.setQueryData<listProjectsResponseSuccess>(key, (current) => ({
                ...result,
                status: 200,
                data: [
                  ...(current?.data.filter((item) => item.id !== result.data.id) ?? []),
                  result.data,
                ],
              }));
              void queryClient.invalidateQueries({ queryKey: key });
              setName("");
              setCreatedName(result.data.name);
              keepFocusAfterSave(() => openRef.current);
              setOpen(false);
            } catch (cause) {
              setError(apiErrorMessage(cause));
            }
          }}
        >
          <label htmlFor={id} className="block text-[13px] font-semibold">
            プロジェクト名
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={id}
              ref={inputRef}
              autoFocus
              value={name}
              disabled={create.isPending}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              className={cn(fieldClass, "flex-1 basis-48")}
            />
            <Button type="submit" size="lg" disabled={create.isPending}>
              {create.isPending ? "作成中…" : "作成する"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="lg"
              disabled={create.isPending}
              onClick={close}
            >
              キャンセル
            </Button>
          </div>
          {error && (
            <p id={`${id}-error`} role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          )}
        </form>
      ) : (
        <Button
          ref={openRef}
          variant="ghost"
          size="sm"
          className="-ml-2.5 text-muted-foreground"
          onClick={() => {
            setOpen(true);
            setError(null);
            setCreatedName(null);
          }}
        >
          <Plus aria-hidden />
          プロジェクトを作成
        </Button>
      )}
      {createdName && (
        <p role="status" className="mt-2 text-[13px] text-indigo">
          「{createdName}」を作成しました。上のリンクからロードマップを作成できます。
        </p>
      )}
    </div>
  );
}

function ProjectName({
  project,
  canEdit,
  archiving,
  onArchive,
}: {
  project: Project;
  canEdit: boolean;
  archiving: boolean;
  onArchive: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const update = useUpdateProject();
  const queryClient = useQueryClient();
  const router = useRouter();
  const projects = useListProjects(project.workspaceId);
  const editRef = useRef<HTMLButtonElement>(null);
  const closeEditor = () => {
    keepFocus(() => editRef.current);
    setEditing(false);
  };
  return (
    <li className={editing ? "py-3" : "relative flex items-center gap-1 py-1"}>
      {editing && canEdit ? (
        <NameEditor
          initial={project}
          label="プロジェクト名"
          onCancel={closeEditor}
          onRefresh={() => projects.refetch()}
          onSave={async (data) => {
            const result = await update.mutateAsync({
              workspaceId: project.workspaceId,
              projectId: project.id,
              data,
            });
            await cacheProjectName(queryClient, result.data);
            keepFocusAfterSave(() => editRef.current);
            setEditing(false);
            void router.invalidate();
          }}
        />
      ) : (
        <>
          <Link
            to="/w/$workspaceId/p/$projectId"
            params={{ workspaceId: project.workspaceId, projectId: project.id }}
            className="flex min-h-10 min-w-0 flex-1 items-center gap-1.5 rounded-sm text-sm font-semibold text-indigo hover:underline pointer-coarse:min-h-11"
          >
            <span className="min-w-0 break-words">{project.name}</span>
            <ChevronRight aria-hidden className="size-4 shrink-0" />
          </Link>
          {canEdit && (
            <Button
              ref={editRef}
              variant="ghost"
              size="icon-sm"
              aria-label={`プロジェクト「${project.name}」の名称を編集`}
              onClick={() => setEditing(true)}
            >
              <Pencil aria-hidden />
            </Button>
          )}
          {canEdit && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`プロジェクト「${project.name}」をアーカイブ`}
              disabled={archiving}
              onClick={onArchive}
            >
              <Archive aria-hidden />
            </Button>
          )}
        </>
      )}
    </li>
  );
}
