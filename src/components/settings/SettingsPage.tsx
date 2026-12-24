import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Bell, Pencil, Users } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { cacheProfile, cacheWorkspaceName } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import {
  getGetNotificationSettingsQueryKey,
  useGetNotificationSettings,
  useUpdateNotificationSettings,
} from "@/api/generated/endpoints/notifications/notifications";
import { useGetMe, useUpdateMe } from "@/api/generated/endpoints/me/me";
import {
  getListWorkspacesQueryKey,
  useListWorkspaceMembers,
  useListWorkspaces,
  useUpdateWorkspace,
} from "@/api/generated/endpoints/workspaces/workspaces";
import type { NotificationSettings, Workspace } from "@roadmapper/api-contract/models";
import { notificationSummary } from "@roadmapper/domain/notification";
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
            <NotificationSection />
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
    // 保存ボタンを無効にしないフォームは、閉じると消える要素として form を渡す。
    done: (form: HTMLElement | null = null) => {
      keepFocusAfterSave(() => editRef.current, form);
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

const NOTIFICATION_OPTIONS = [
  { key: "taskAssigned", label: "タスクの担当者に設定されたとき" },
  { key: "taskCommented", label: "担当するタスクに学習メモが投稿されたとき" },
] as const;

function NotificationSection() {
  const settings = useGetNotificationSettings();
  const editor = useEditor();
  const current = settings.data?.data;

  return (
    <Section title="通知">
      {settings.isError && current && (
        <RefetchNotice error={settings.error} onRetry={() => void settings.refetch()} />
      )}
      {settings.isPending ? (
        <LoadingState label="通知設定を読み込み中…" />
      ) : !current ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : editor.editing ? (
        <NotificationForm initial={current} onCancel={editor.cancel} onSaved={editor.done} />
      ) : (
        <Row>
          <div className="min-w-0 flex-1 basis-60">
            <p className="text-sm font-semibold">{notificationSummary(current)}</p>
            <p className="text-[13px] text-muted-foreground">
              アプリ内の通知です。メールは送りません。設定はすべてのワークスペースに共通です。
            </p>
          </div>
          <Button ref={editor.editRef} variant="outline" size="lg" onClick={editor.open}>
            <Bell aria-hidden />
            通知設定を管理
          </Button>
        </Row>
      )}
      <Saved show={editor.saved} message="通知設定を保存しました。" />
    </Section>
  );
}

function NotificationForm({
  initial,
  onCancel,
  onSaved,
}: {
  initial: NotificationSettings;
  onCancel: () => void;
  onSaved: (form: HTMLElement | null) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [value, setValue] = useState(initial);
  const update = useUpdateNotificationSettings();
  const queryClient = useQueryClient();
  return (
    <form
      ref={formRef}
      className="space-y-3"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !update.isPending) onCancel();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (update.isPending) return;
        update.mutate(
          { data: value },
          {
            onSuccess: async (response) => {
              const key = getGetNotificationSettingsQueryKey();
              await queryClient.cancelQueries({ queryKey: key });
              queryClient.setQueryData(key, response);
              onSaved(formRef.current);
            },
          },
        );
      }}
    >
      <fieldset>
        <legend className="mb-1 text-[13px] font-semibold">受け取る通知</legend>
        {NOTIFICATION_OPTIONS.map(({ key, label }, index) => (
          <label
            key={key}
            className="flex min-h-10 items-center gap-2 text-sm pointer-coarse:min-h-11"
          >
            <input
              type="checkbox"
              autoFocus={index === 0}
              checked={value[key]}
              // 送信中の変更は保存されないため、受け付けない。
              aria-disabled={update.isPending}
              onChange={(event) => {
                if (!update.isPending) setValue({ ...value, [key]: event.target.checked });
              }}
              className="size-4 shrink-0 accent-indigo aria-disabled:opacity-50"
            />
            {label}
          </label>
        ))}
      </fieldset>
      <p className="text-[13px] text-muted-foreground">
        次の出来事から反映します。届いた通知は残ります。
      </p>
      {update.error && (
        <p role="alert" className="text-[13px] text-danger">
          保存できませんでした。{apiErrorMessage(update.error)}「保存」でもう一度試せます。
        </p>
      )}
      {/* 送信中もフォーカスを失わないように、disabledにはしない。 */}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="lg" aria-disabled={update.isPending}>
          {update.isPending ? "保存中…" : "保存"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="lg"
          aria-disabled={update.isPending}
          onClick={() => {
            if (!update.isPending) onCancel();
          }}
        >
          キャンセル
        </Button>
      </div>
    </form>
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
