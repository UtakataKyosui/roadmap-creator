import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bell, Check } from "lucide-react";
import { useRef } from "react";
import { apiErrorMessage } from "@/api/error-message";
import {
  getListNotificationsQueryKey,
  listNotifications,
  useMarkNotificationRead,
} from "@/api/generated/endpoints/notifications/notifications";
import type { Notification } from "@roadmapper/api-contract/models";
import { AppHeader, PageHeader } from "@/components/layout/AppShell";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Notice,
  RefetchNotice,
} from "@/components/state/StateViews";
import { keepFocus } from "@/lib/keep-focus";
import { notificationMessage } from "@roadmapper/domain/notification";
import { Button } from "@roadmapper/ui/components/ui/button";
import { cn } from "@roadmapper/ui/lib/utils";

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    // 先頭の要素はヘッダーの未読数のキーと同じなので、まとめて取り直せる。
    queryKey: [...getListNotificationsQueryKey(), "pages"],
    queryFn: ({ pageParam, signal }) =>
      listNotifications(pageParam ? { cursor: pageParam } : undefined, { signal }),
    initialPageParam: "",
    getNextPageParam: (page) => page.data.nextCursor,
  });
  const markRead = useMarkNotificationRead({
    mutation: {
      onSuccess: () => queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() }),
    },
  });
  const items = query.data?.pages.flatMap((page) => page.data.items);

  return (
    <div className="app-shell flex h-dvh flex-col">
      <AppHeader trail={["通知"]} />
      <main className="safe-inline flex min-h-0 flex-1 flex-col overflow-auto">
        <div className="page-column">
          <PageHeader
            title="通知"
            description="担当になったタスクと、担当中のタスクへの学習メモをお知らせします。"
          />
          <div className="max-w-3xl space-y-3">
            {markRead.error && (
              <Notice tone="error" role="alert">
                既読にできませんでした。{apiErrorMessage(markRead.error)}
              </Notice>
            )}
            {query.isError && items && (
              <RefetchNotice error={query.error} onRetry={() => void query.refetch()} />
            )}
            {query.isPending ? (
              <LoadingState label="通知を読み込み中…" />
            ) : !items ? (
              <ErrorState error={query.error} onRetry={() => void query.refetch()} />
            ) : items.length === 0 ? (
              <div className="rounded-lg border bg-surface">
                <EmptyState
                  icon={<Bell />}
                  title="通知はありません"
                  description="他のメンバーがあなたを担当者にしたり、担当タスクにメモを残したりすると、ここに表示します。"
                />
              </div>
            ) : (
              <ul className="divide-y rounded-lg border bg-surface">
                {items.map((item) => (
                  <NotificationRow
                    key={item.id}
                    item={item}
                    onRead={() => markRead.mutate({ notificationId: item.id })}
                  />
                ))}
              </ul>
            )}
            {query.hasNextPage && (
              <Button
                variant="outline"
                size="lg"
                className="aria-disabled:opacity-50"
                aria-disabled={query.isFetchingNextPage}
                onClick={() => {
                  if (!query.isFetchingNextPage) void query.fetchNextPage();
                }}
              >
                {query.isFetchingNextPage ? "読み込み中…" : "さらに読み込む"}
              </Button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

function NotificationRow({ item, onRead }: { item: Notification; onRead: () => void }) {
  const unread = !item.readAt;
  const linkRef = useRef<HTMLAnchorElement>(null);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <Link
          ref={linkRef}
          to="/w/$workspaceId/p/$projectId/r/$roadmapId/board"
          params={item}
          search={{ task: item.taskId }}
          onClick={() => {
            if (unread) onRead();
          }}
          className={cn(
            "block rounded-sm py-1 text-sm break-words hover:text-indigo hover:underline",
            unread && "font-semibold",
          )}
        >
          {unread && (
            <span className="mr-1.5 rounded-[5px] bg-indigo-tint px-1.5 py-0.5 text-[11px] leading-4 text-indigo">
              未読
            </span>
          )}
          {notificationMessage(item)}
        </Link>
        <p className="text-xs break-words text-muted-foreground">
          {item.workspaceName} ・ {item.roadmapName} ・{" "}
          {new Date(item.createdAt).toLocaleString("ja-JP", {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </p>
      </div>
      {unread && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            // 既読にするとボタンが消えるため、同じ通知のリンクへ移す。
            keepFocus(() => linkRef.current);
            onRead();
          }}
        >
          <Check aria-hidden />
          既読にする
        </Button>
      )}
    </li>
  );
}
