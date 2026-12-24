import { Link, useRouteContext, useRouter, useRouterState } from "@tanstack/react-router";
import {
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LayoutList,
  ListChecks,
  LogOut,
  Settings,
  Building2,
  Users,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useState, type ReactNode } from "react";
import { signOut as signOutSession } from "@/api/auth-client";
import { clearUserCache } from "@/api/cache";
import { useListNotifications } from "@/api/generated/endpoints/notifications/notifications";
import { useListRoadmaps } from "@/api/generated/endpoints/roadmaps/roadmaps";
import { useListWorkspaces } from "@/api/generated/endpoints/workspaces/workspaces";
import { useListProjects } from "@/api/generated/endpoints/projects/projects";
import { endAgentSession } from "@/webmcp/screen-state";
import { Avatar } from "@roadmapper/ui/task/Avatar";
import { Button } from "@roadmapper/ui/components/ui/button";
import type { View } from "@roadmapper/domain/breadcrumb";
import { cn } from "@roadmapper/ui/lib/utils";
import { Brand } from "./Brand";

type Named = { id: string; name: string; archivedAt?: string | null };

const navItem =
  "header-nav-link flex items-center gap-2 whitespace-nowrap text-[13px] text-muted-foreground transition-colors hover:text-indigo [&_svg]:size-4 [&_svg]:shrink-0";
const navActive = "is-active font-semibold text-indigo";

// ナビゲーションと現在の場所をヘッダーにまとめた共通の枠。
// パンくずの最後の要素を現在の画面として扱う。
export function AppShell({
  workspace,
  project,
  roadmap,
  trail,
  children,
}: {
  workspace: Named;
  project: Named;
  roadmap?: Named;
  view?: View;
  trail: ReactNode[];
  children: ReactNode;
}) {
  return (
    <div className="app-shell flex h-dvh flex-col">
      <AppHeader trail={trail} workspace={workspace} project={project} roadmap={roadmap} />
      <div className="app-content flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
        {children}
      </div>
    </div>
  );
}

// 上部バー（ロゴ・パンくず・マイタスクへの導線・ログイン中の利用者）。
export function AppHeader({
  trail,
  workspace,
  project,
  roadmap,
}: {
  trail: ReactNode[];
  workspace?: Named;
  project?: Named;
  roadmap?: Named;
}) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const workspaces = useListWorkspaces();
  const selectedWorkspace = workspace ?? workspaces.data?.data[0];
  const projects = useListProjects(selectedWorkspace?.id ?? "", {
    query: { enabled: !!selectedWorkspace },
  });
  // 表示中のプロジェクトがアーカイブ済みなら、移動先と切り替えは最初のアクティブなプロジェクトにする。
  const current = projects.data?.data.find((item) => item.id === project?.id) ?? project;
  const selectedProject =
    current && !current.archivedAt ? current : projects.data?.data.find((item) => !item.archivedAt);
  const workspacePage = pathname === "/" || pathname === "/workspaces";

  return (
    <header className="shrink-0 border-b bg-surface">
      <div className="header-main">
        <Link to="/" className="header-brand flex shrink-0 items-center">
          <Brand />
        </Link>
        <nav aria-label="メインナビゲーション" className="header-navigation">
          <Link
            to="/workspaces"
            className={cn(navItem, workspacePage && navActive)}
            aria-current={workspacePage ? "page" : undefined}
          >
            <Building2 aria-hidden />
            ワークスペース
          </Link>
          {selectedWorkspace && selectedProject ? (
            <Link
              to="/w/$workspaceId/p/$projectId"
              params={{ workspaceId: selectedWorkspace.id, projectId: selectedProject.id }}
              className={navItem}
              activeProps={{ className: navActive }}
            >
              <LayoutList aria-hidden />
              ロードマップ
            </Link>
          ) : (
            <span
              aria-disabled="true"
              className={cn(navItem, "opacity-50")}
              title="利用中のワークスペースとプロジェクトがありません"
            >
              <LayoutList aria-hidden />
              ロードマップ
            </span>
          )}
          <Link
            to="/my-tasks"
            search={{
              workspaceId: workspace?.id,
              projectId: project ? selectedProject?.id : undefined,
            }}
            className={navItem}
            activeProps={{ className: navActive }}
          >
            <ListChecks aria-hidden />
            マイタスク
          </Link>
          {selectedWorkspace ? (
            <Link
              to="/w/$workspaceId/members"
              params={{ workspaceId: selectedWorkspace.id }}
              search={{ projectId: selectedProject?.id }}
              className={navItem}
              activeProps={{ className: navActive }}
            >
              <Users aria-hidden />
              メンバー
            </Link>
          ) : (
            <span
              aria-disabled="true"
              className={cn(navItem, "opacity-50")}
              title="ワークスペースを作成してください"
            >
              <Users aria-hidden />
              メンバー
            </span>
          )}
        </nav>
        <div className="header-account flex items-center gap-2">
          <NotificationBell />
          <UserMenu workspace={selectedWorkspace} project={selectedProject} />
        </div>
      </div>
      <div className="header-context">
        <nav aria-label="パンくず" className="min-w-0 flex-1 overflow-hidden">
          <ol className="flex items-center gap-1.5 text-[13px] text-subtle-foreground">
            {trail.map((item, index) => {
              const current = index === trail.length - 1;
              // 狭い画面では1つだけ出す。ロードマップの中では名前と表示がすぐ下に見えるため、
              // 一覧へ戻るリンク（プロジェクト）を、ほかの画面では現在地を出す。
              const shownOnMobile = index === (trail.length > 2 ? 1 : trail.length - 1);
              return (
                <Fragment key={index}>
                  {index > 0 && (
                    <ChevronRight aria-hidden className="size-3 shrink-0 max-sm:hidden" />
                  )}
                  {shownOnMobile && !current && (
                    <ChevronLeft aria-hidden className="size-4 shrink-0 sm:hidden" />
                  )}
                  <li
                    aria-current={current ? "page" : undefined}
                    className={cn(
                      "truncate pointer-coarse:[&>a]:inline-block pointer-coarse:[&>a]:py-3",
                      current && "font-semibold text-foreground",
                      !shownOnMobile && "max-sm:hidden",
                    )}
                  >
                    {item}
                  </li>
                </Fragment>
              );
            })}
          </ol>
        </nav>
        <RoadmapSwitcher
          workspace={selectedWorkspace}
          project={selectedProject}
          roadmap={roadmap}
        />
      </div>
    </header>
  );
}

// 通知一覧への導線と未読数。画面を移るたびに、古くなっていれば取り直す。
function NotificationBell() {
  const unread = useListNotifications().data?.data.unreadCount ?? 0;
  return (
    <Link
      to="/notifications"
      className="relative flex size-10 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-indigo pointer-coarse:size-11"
      activeProps={{ className: "text-indigo" }}
      aria-label={unread ? `通知（未読${unread}件）` : "通知"}
      title="通知"
    >
      <Bell aria-hidden className="size-4" />
      {unread > 0 && (
        <span
          aria-hidden
          className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-danger px-1 text-center text-[11px] leading-4 font-semibold text-white"
        >
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </Link>
  );
}

// ログイン中の利用者とログアウト。ログアウト後は利用者のキャッシュを破棄してログイン画面へ戻る。
function UserMenu({ workspace, project }: { workspace?: Named; project?: Named }) {
  const { user } = useRouteContext({ from: "__root__" });
  const queryClient = useQueryClient();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!user) return null;

  const signOut = async () => {
    setPending(true);
    setFailed(false);
    const resumeAgentTools = endAgentSession();
    try {
      await signOutSession();
      clearUserCache(queryClient);
      await router.navigate({ to: "/login", replace: true });
    } catch {
      setFailed(true);
    } finally {
      resumeAgentTools();
      setPending(false);
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-2">
      {failed && (
        <span role="alert" className="text-xs text-danger">
          ログアウトできませんでした
        </span>
      )}
      {workspace ? (
        // 狭い画面のナビゲーションは4項目で埋まるため、設定は利用者の表示から開く。
        <Link
          to="/w/$workspaceId/settings"
          params={{ workspaceId: workspace.id }}
          search={{ projectId: project?.id }}
          className="flex min-h-10 items-center gap-2 rounded-sm text-muted-foreground transition-colors hover:text-indigo pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          activeProps={{ className: "text-indigo" }}
          aria-label={`設定（${user.name}）`}
          title="設定"
        >
          <Avatar user={user} />
          <span className="hidden max-w-32 truncate text-[13px] text-foreground lg:inline">
            {user.name}
          </span>
          <Settings aria-hidden className="size-4 shrink-0" />
        </Link>
      ) : (
        <>
          <Avatar user={user} />
          <span className="hidden max-w-32 truncate text-[13px] lg:inline">{user.name}</span>
        </>
      )}
      <Button
        variant="ghost"
        size="sm"
        disabled={pending}
        onClick={signOut}
        aria-label="ログアウト"
      >
        <LogOut aria-hidden />
        <span className="hidden sm:inline">ログアウト</span>
      </Button>
    </div>
  );
}

function RoadmapSwitcher({
  workspace,
  project,
  roadmap,
}: {
  workspace?: Named;
  project?: Named;
  roadmap?: Named;
}) {
  const router = useRouter();
  const params = { workspaceId: workspace?.id ?? "", projectId: project?.id ?? "" };
  const enabled = !!workspace && !!project;
  const roadmaps = useListRoadmaps(params.workspaceId, params.projectId, { query: { enabled } });
  const items =
    roadmaps.data?.status === 200 ? roadmaps.data.data.filter((r) => !r.archivedAt) : [];

  return (
    <div className="relative min-w-0 shrink-0">
      <label className="sr-only" htmlFor="header-roadmap">
        ロードマップを切り替え
      </label>
      <select
        id="header-roadmap"
        className="header-roadmap-select h-9 appearance-none rounded-sm border border-border-strong bg-surface pr-8 pl-3 text-[13px] text-muted-foreground"
        // アーカイブ済みを表示中は選択肢にないため、未選択にする。
        value={items.find((item) => item.id === roadmap?.id)?.id ?? ""}
        disabled={!enabled || roadmaps.isPending || roadmaps.isError || items.length === 0}
        onChange={(event) => {
          const roadmapId = event.target.value;
          if (roadmapId)
            void router.navigate({
              to: "/w/$workspaceId/p/$projectId/r/$roadmapId/map",
              params: { ...params, roadmapId },
            });
        }}
      >
        <option value="" disabled>
          {!workspace
            ? "ワークスペースを選択"
            : !project
              ? "プロジェクトを選択"
              : roadmaps.isPending
                ? "読み込み中…"
                : roadmaps.isError
                  ? "取得できませんでした"
                  : items.length === 0
                    ? "ロードマップがありません"
                    : "ロードマップを選択"}
        </option>
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

// 一覧や設定の画面の見出し。画面の名前と、必要なら1文の説明を置く。
export function PageHeader({ title, description }: { title: string; description?: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-[22px] font-bold">{title}</h1>
      {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
    </div>
  );
}

// ロードマップの各表示の操作行。表示名はタブで見えているため、見出しは読み上げだけに使う。
export function ViewToolbar({
  title,
  children,
  actions,
}: {
  title: string;
  children?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-3 px-(--gutter) py-3">
      <h2 className="sr-only">{title}</h2>
      {children}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2 max-sm:w-full">
        {actions}
      </div>
    </div>
  );
}
