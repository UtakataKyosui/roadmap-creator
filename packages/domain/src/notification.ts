import type { Notification, NotificationSettings } from "@roadmapper/api-contract/models";

// 通知一覧の文。
export const notificationMessage = ({ type, actorName, taskTitle }: Notification) =>
  type === "task_assigned"
    ? `${actorName}さんが、あなたを「${taskTitle}」の担当者にしました`
    : `${actorName}さんが、担当中の「${taskTitle}」に学習メモを投稿しました`;

// 設定画面の概要。
export const notificationSummary = ({ taskAssigned, taskCommented }: NotificationSettings) => {
  if (taskAssigned && taskCommented) return "2種類とも受け取る";
  if (taskAssigned) return "担当者になったときだけ受け取る";
  if (taskCommented) return "学習メモの投稿だけ受け取る";
  return "どちらも受け取らない";
};
