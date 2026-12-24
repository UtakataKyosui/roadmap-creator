import { createFileRoute } from "@tanstack/react-router";
import { NotificationsPage } from "@/components/notifications/NotificationsPage";

// 自分宛てのアプリ内通知の一覧。
export const Route = createFileRoute("/notifications")({
  head: () => ({ meta: [{ title: "通知 | Roadmap Studio" }] }),
  component: NotificationsPage,
});
