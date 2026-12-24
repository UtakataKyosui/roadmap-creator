import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Pencil, Users } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { cacheProfile, cacheWorkspaceName } from "@/api/cache";
import { useGetMe, useUpdateMe } from "@/api/generated/endpoints/me/me";
import {
  getListWorkspacesQueryKey,
  useListWorkspaceMembers,
  useListWorkspaces,
  useUpdateWorkspace,
} from "@/api/generated/endpoints/workspaces/workspaces";
import type { Workspace } from "@roadmapper/api-contract/models";
import { can } from "@roadmapper/domain/permissions";
import { AppHeader, PageHeader } from "@/components/layout/AppShell";
import { ErrorState, LoadingState, RefetchNotice } from "@/components/state/StateViews";
import { NameEditor } from "@/components/workspaces/NameEditor";
import { keepFocus, keepFocusAfterSave } from "@/lib/keep-focus";
import { Avatar } from "@roadmapper/ui/task/Avatar";
import { cn } from "@roadmapper/ui/lib/utils";
import { Button, buttonVariants } from "@roadmapper/ui/components/ui/button";

type Project = { id: string; name: string };

export function SettingsPage({
  workspace: initialWorkspace,
  project,
  currentUserId,
}: {
  workspace: Workspace;
  project?: Project;
  currentUserId: string;
}) {
  const workspaces = useListWorkspaces();
  const workspace =
    workspaces.data?.data.find((item) => item.id === initialWorkspace.id) ?? initialWorkspace;
  const members = useListWorkspaceMembers(workspace.id);
  const list = members.data?.data;
  const role = list?.find((member) => member.user.id === currentUserId)?.role;
  const membersLink = {
    to: "/w/$workspaceId/members",
    params: { workspaceId: workspace.id },
    search: { projectId: project?.id },
    // cnで重なる指定（枠の色）をまとめる。
    className: cn(buttonVariants({ variant: "outline", size: "lg" })),
  } as const;

  return (
    <div className="app-shell flex h-dvh flex-col">
      <AppHeader trail={[workspace.name, "設定"]} workspace={workspace} project={project} />
      <main className="safe-inline flex min-h-0 flex-1 flex-col overflow-auto">
        <div className="page-column">
          <PageHeader
            title="設定"
            description="プロフィールと、このワークスペースの基本情報を確認・編集します。"
          />
          <div className="max-w-3xl space-y-4">
            <ProfileSection />
            <WorkspaceSection
              workspace={workspace}
              canEdit={can(role, "manage")}
              roleKnown={!!role}
            />
            <Section title="メンバー">
              {members.isPending ? (
                <LoadingState label="メンバーを読み込み中…" />
              ) : !list ? (
                <ErrorState error={members.error} onRetry={() => void members.refetch()} />
              ) : (
                <Row>
                  <p className="text-sm">参加中のメンバー：{list.length}人</p>
                  <Link {...membersLink}>
                    <Users aria-hidden />
                    メンバーを管理
                  </Link>
                </Row>
              )}
            </Section>
            <Section title="共有範囲と権限">
              <Row>
                <div className="min-w-0 flex-1 basis-60">
                  <p className="text-sm font-semibold">チームのみ</p>
                  <p className="text-[13px] text-muted-foreground">
                    このワークスペースのメンバーだけが閲覧できます。更新できる範囲は役割で決まります。公開して共有する機能はありません。
                  </p>
                </div>
                <Link {...membersLink}>権限を管理</Link>
              </Row>
            </Section>
          </div>
        </div>
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-lg border bg-surface p-5">
      <h2 id={id} className="mb-3 text-base font-bold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-between gap-3">{children}</div>;
}

// 表示名などの編集を開閉する状態。閉じたら「編集」ボタンへフォーカスを戻す。
function useEditor() {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  return {
    editing,
    saved,
    editRef,
    open: () => {
      setSaved(false);
      setEditing(true);
    },
    cancel: () => {
      keepFocus(() => editRef.current);
      setEditing(false);
    },
    done: () => {
      keepFocusAfterSave(() => editRef.current);
      setSaved(true);
      setEditing(false);
    },
  };
}

function Saved({ show, message }: { show: boolean; message: string }) {
  return (
    <p role="status" className="mt-2 text-[13px] text-indigo empty:hidden">
      {show ? message : ""}
    </p>
  );
}

function ProfileSection() {
  const me = useGetMe();
  const update = useUpdateMe();
  const queryClient = useQueryClient();
  const router = useRouter();
  const editor = useEditor();
  const user = me.data?.data;

  return (
    <Section title="プロフィール">
      {me.isError && user && <RefetchNotice error={me.error} onRetry={() => void me.refetch()} />}
      {me.isPending ? (
        <LoadingState label="プロフィールを読み込み中…" />
      ) : !user ? (
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
      ) : editor.editing ? (
        <NameEditor
          // 表示名には版がない。自分だけが変更し、後から保存した内容が残る。
          initial={{ name: user.name, version: 1 }}
          label="表示名"
          onCancel={editor.cancel}
          onRefresh={() => me.refetch()}
          onSave={async ({ name }) => {
            const result = await update.mutateAsync({ data: { name } });
            await cacheProfile(queryClient, result.data);
            editor.done();
            void router.invalidate();
          }}
        />
      ) : (
        <Row>
          <div className="flex min-w-0 flex-1 basis-60 items-center gap-3">
            <Avatar user={user} className="size-10 text-sm" />
            <div className="min-w-0">
              <p className="text-sm font-semibold break-words">{user.name}</p>
              <p className="text-[13px] break-all text-muted-foreground">{user.email}</p>
            </div>
          </div>
          <Button ref={editor.editRef} variant="outline" size="lg" onClick={editor.open}>
            <Pencil aria-hidden />
            プロフィールを編集
          </Button>
        </Row>
      )}
      <Saved show={editor.saved} message="表示名を保存しました。" />
    </Section>
  );
}

function WorkspaceSection({
  workspace,
  canEdit,
  roleKnown,
}: {
  workspace: Workspace;
  canEdit: boolean;
  roleKnown: boolean;
}) {
  const update = useUpdateWorkspace();
  const queryClient = useQueryClient();
  const router = useRouter();
  const editor = useEditor();

  return (
    <Section title="ワークスペース">
      {editor.editing && canEdit ? (
        <NameEditor
          initial={workspace}
          label="ワークスペース名"
          onCancel={editor.cancel}
          onRefresh={() => queryClient.invalidateQueries({ queryKey: getListWorkspacesQueryKey() })}
          onSave={async (data) => {
            const result = await update.mutateAsync({ workspaceId: workspace.id, data });
            await cacheWorkspaceName(queryClient, result.data);
            editor.done();
            void router.invalidate();
          }}
        />
      ) : (
        <Row>
          <div className="min-w-0 flex-1 basis-60">
            <p className="text-sm font-semibold break-words">{workspace.name}</p>
            {roleKnown && !canEdit && (
              <p className="text-[13px] text-muted-foreground">
                名称を変更できるのはオーナーと管理者だけです。
              </p>
            )}
          </div>
          {canEdit && (
            <Button ref={editor.editRef} variant="outline" size="lg" onClick={editor.open}>
              <Pencil aria-hidden />
              ワークスペースを編集
            </Button>
          )}
        </Row>
      )}
      <Saved show={editor.saved} message="ワークスペース名を保存しました。" />
    </Section>
  );
}
