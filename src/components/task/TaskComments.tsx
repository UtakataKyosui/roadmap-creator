import { useQueryClient } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { Send, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { Comment } from "@roadmapper/api-contract/models";
import { formatCommentTime, validateComment } from "@roadmapper/domain/comment";
import { Button } from "@roadmapper/ui/components/ui/button";
import { fieldClass } from "@roadmapper/ui/lib/field";
import { cn } from "@roadmapper/ui/lib/utils";
import { invalidateComments } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import {
  useCreateComment,
  useDeleteComment,
  useListComments,
} from "@/api/generated/endpoints/comments/comments";
import { Notice, RefetchNotice } from "@/components/state/StateViews";
import { useReadOnly } from "@/hooks/use-my-role";
import { useWorkspaceOptions } from "@/hooks/use-workspace-options";

type TaskPath = { workspaceId: string; roadmapId: string; taskId: string };

// タスクの保存とは独立して、すぐに投稿・削除する。下書きは、閉じる前の確認に使うため親が持つ。
export function TaskComments({
  path,
  draft,
  onDraft,
}: {
  path: TaskPath;
  draft: string;
  onDraft: (value: string) => void;
}) {
  const { workspaceId, roadmapId, taskId } = path;
  const client = useQueryClient();
  const comments = useListComments(workspaceId, roadmapId, taskId);
  const { memberById } = useWorkspaceOptions(workspaceId);
  const { user } = useRouteContext({ from: "__root__" });
  const readOnly = useReadOnly(workspaceId);
  const [invalid, setInvalid] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const refresh = () => invalidateComments(client, workspaceId, roadmapId, taskId);
  const create = useCreateComment({ mutation: { onSuccess: refresh } });
  const items = comments.data?.status === 200 ? comments.data.data : [];
  const message = invalid ?? (create.error ? apiErrorMessage(create.error) : null);

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="space-y-3 border-t bg-surface-sunken px-6 py-5"
    >
      <div>
        <h3
          id={`${id}-title`}
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-bold outline-none"
        >
          学習メモ
          {comments.data && (
            <span className="ml-2 text-[13px] font-normal text-muted-foreground tabular-nums">
              {items.length}
            </span>
          )}
        </h3>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {readOnly
            ? "メンバーが残した学習メモです。"
            : "学んだことを残しましょう。メンバー全員が読めます。"}
        </p>
      </div>
      {comments.isPending && (
        <Notice tone="progress" role="status">
          学習メモを読み込み中…
        </Notice>
      )}
      {comments.error && (
        <RefetchNotice error={comments.error} onRetry={() => void comments.refetch()} />
      )}
      {comments.data && items.length === 0 && (
        <p className="text-[13px] text-muted-foreground">まだメモがありません。</p>
      )}
      {items.length > 0 && (
        <ul className="divide-y rounded-sm border bg-surface">
          {items.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              path={path}
              author={memberById.get(comment.authorId)?.name ?? "不明なメンバー"}
              mine={!readOnly && comment.authorId === user?.id}
              onDeleted={async () => {
                // 消えたボタンの代わりに、見出しへフォーカスを移す。
                headingRef.current?.focus();
                await refresh();
              }}
            />
          ))}
        </ul>
      )}
      {!readOnly && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (create.isPending) return;
            const result = validateComment(draft);
            setInvalid(result.ok ? null : result.message);
            if (!result.ok) {
              inputRef.current?.focus();
              return;
            }
            create.mutate(
              { ...path, data: { body: result.body } },
              {
                onSuccess: () => {
                  onDraft("");
                  inputRef.current?.focus();
                },
              },
            );
          }}
        >
          <label htmlFor={`${id}-body`} className="mb-1.5 block text-[13px] font-semibold">
            メモを追加
          </label>
          <textarea
            id={`${id}-body`}
            ref={inputRef}
            rows={3}
            className={cn(fieldClass, "h-auto w-full py-2.5 leading-normal read-only:opacity-60")}
            placeholder="例：第1章を読み終えた。用語が難しいので、明日もう一度見直す"
            value={draft}
            readOnly={create.isPending}
            aria-invalid={message ? true : undefined}
            aria-describedby={message ? `${id}-error` : undefined}
            onChange={(event) => {
              setInvalid(null);
              onDraft(event.target.value);
            }}
          />
          {message && (
            <p id={`${id}-error`} role="alert" className="mt-1.5 text-[13px] text-danger">
              {message}
            </p>
          )}
          <div className="mt-2 flex justify-end">
            <Button type="submit" variant="outline" disabled={create.isPending}>
              <Send aria-hidden />
              {create.isPending ? "投稿中…" : "メモを投稿"}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

function CommentItem({
  comment,
  path,
  author,
  mine,
  onDeleted,
}: {
  comment: Comment;
  path: TaskPath;
  author: string;
  mine: boolean;
  onDeleted: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const askRef = useRef<HTMLButtonElement>(null);
  const remove = useDeleteComment({ mutation: { onSuccess: onDeleted } });
  const time = formatCommentTime(comment.createdAt);
  return (
    <li className="space-y-1.5 px-3 py-2.5">
      <div className="flex min-h-7 items-center gap-2 text-xs">
        <span className="min-w-0 truncate font-semibold">{author}</span>
        <time dateTime={comment.createdAt} className="shrink-0 text-subtle-foreground">
          {time}
        </time>
        {mine && (
          <Button
            ref={askRef}
            disabled={remove.isPending}
            aria-expanded={asking}
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label={`${time}のメモを削除`}
            onClick={() => setAsking(true)}
          >
            <Trash2 aria-hidden />
          </Button>
        )}
      </div>
      <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{comment.body}</p>
      {asking && (
        <div
          role="group"
          aria-label="メモの削除の確認"
          className="flex flex-wrap items-center justify-end gap-2"
        >
          <p role="alert" className="min-w-0 flex-1 basis-40 text-[13px] text-danger">
            {remove.error ? apiErrorMessage(remove.error) : "削除すると元に戻せません。"}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            autoFocus
            disabled={remove.isPending}
            onClick={() => {
              remove.reset();
              setAsking(false);
              askRef.current?.focus();
            }}
          >
            やめる
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ ...path, commentId: comment.id })}
          >
            {remove.isPending ? "削除中…" : "削除する"}
          </Button>
        </div>
      )}
    </li>
  );
}
