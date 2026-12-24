import { useQueryClient } from "@tanstack/react-query";
import { Check, CircleAlert, Copy, Mail, RefreshCw, UserPlus, X } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { apiErrorMessage } from "@/api/error-message";
import {
  getListInvitationsQueryKey,
  useCreateInvitation,
  useListInvitations,
  useResendInvitation,
  useRevokeInvitation,
} from "@/api/generated/endpoints/invitations/invitations";
import { useListWorkspaceMembers } from "@/api/generated/endpoints/workspaces/workspaces";
import type { Invitation, InvitationIssued, InvitationRole } from "@roadmapper/api-contract/models";
import { ApiError } from "@/api/http";
import { AppHeader, PageHeader } from "@/components/layout/AppShell";
import { EmptyState, ErrorState, LoadingState, Notice } from "@/components/state/StateViews";
import { Avatar } from "@roadmapper/ui/task/Avatar";
import { Button } from "@roadmapper/ui/components/ui/button";
import {
  INVITATION_ROLES,
  INVITATION_STATUS_LABEL,
  INVITATION_STATUS_TONE,
  ROLE_LABEL,
  absoluteInviteUrl,
  canManageInvitations,
  validateInviteEmail,
} from "@roadmapper/domain/invitation";
import { fieldClass } from "@roadmapper/ui/lib/field";
import { cn } from "@roadmapper/ui/lib/utils";

// 招待に失敗した理由は、検証エラーならサーバーが返した理由（招待済みなど）を出し、それ以外はcodeで決めた文言を出す。
const failureMessage = (error: unknown) =>
  error instanceof ApiError && error.isValidationFailed
    ? (error.details[0]?.message ?? apiErrorMessage(error))
    : apiErrorMessage(error);

export function MembersPage({
  workspace,
  project,
  currentUserId,
}: {
  workspace: { id: string; name: string };
  project?: { id: string; name: string };
  currentUserId: string;
}) {
  const members = useListWorkspaceMembers(workspace.id);
  const list = members.data?.status === 200 ? members.data.data : undefined;
  const myRole = list?.find((member) => member.user.id === currentUserId)?.role;
  const manager = canManageInvitations(myRole);
  const [issued, setIssued] = useState<InvitationIssued>();

  return (
    <div className="app-shell flex h-dvh flex-col">
      <AppHeader trail={[workspace.name, "メンバー"]} workspace={workspace} project={project} />
      <main className="safe-inline flex min-h-0 flex-1 flex-col overflow-auto">
        <div className="page-column">
          <PageHeader
            title="メンバー"
            description="メンバーは、このワークスペースのロードマップとタスクを共有して閲覧・更新できます。"
          />
          <div className={cn(manager && "page-split")}>
            <div className="space-y-8">
              <section aria-labelledby="members-heading" className="flex flex-col gap-3">
                <h2 id="members-heading" className="text-base font-bold">
                  参加中のメンバー
                </h2>
                {members.isPending ? (
                  <LoadingState label="メンバーを読み込み中…" />
                ) : !list ? (
                  <ErrorState error={members.error} onRetry={() => void members.refetch()} />
                ) : (
                  <ul className="divide-y rounded-lg border bg-surface">
                    {list.map(({ user, role }) => (
                      <li key={user.id} className="flex items-center gap-3 px-4 py-3">
                        <Avatar user={user} className="size-8 text-xs" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold">{user.name}</p>
                          <p className="truncate text-[13px] text-muted-foreground">{user.email}</p>
                        </div>
                        <span className="shrink-0 text-[13px] text-muted-foreground">
                          {ROLE_LABEL[role]}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {manager && <InvitationList workspaceId={workspace.id} onIssued={setIssued} />}
            </div>
            {manager && (
              <section
                aria-labelledby="invite-heading"
                className="flex flex-col gap-3 rounded-lg border bg-surface p-5"
              >
                <h2 id="invite-heading" className="text-base font-bold">
                  メンバーを招待
                </h2>
                <InviteForm workspaceId={workspace.id} onIssued={setIssued} />
                {issued && <IssuedNotice issued={issued} />}
              </section>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

function InviteForm({
  workspaceId,
  onIssued,
}: {
  workspaceId: string;
  onIssued: (issued: InvitationIssued) => void;
}) {
  const queryClient = useQueryClient();
  const create = useCreateInvitation();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InvitationRole>("member");
  const [invalid, setInvalid] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const rejected =
    create.error instanceof ApiError && create.error.isValidationFailed
      ? create.error.details.find((detail) => detail.path === "/email")?.message
      : undefined;
  const emailError = invalid ?? rejected;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    const message = validateInviteEmail(email);
    setInvalid(message);
    if (message) {
      create.reset();
      emailRef.current?.focus();
      return;
    }
    create.mutate(
      { workspaceId, data: { email: email.trim(), role } },
      {
        onError: (error) => {
          if (error instanceof ApiError && error.isValidationFailed) emailRef.current?.focus();
        },
        onSuccess: async (response) => {
          if (response.status !== 201) return;
          setEmail("");
          onIssued(response.data);
          await queryClient.invalidateQueries({
            queryKey: getListInvitationsQueryKey(workspaceId),
          });
        },
      },
    );
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[13px] font-semibold">
          メールアドレス
        </label>
        <input
          id={id}
          ref={emailRef}
          type="email"
          required
          value={email}
          placeholder="name@example.com"
          aria-invalid={emailError ? true : undefined}
          aria-describedby={emailError ? `${id}-error` : undefined}
          className={fieldClass}
          onChange={(event) => {
            setEmail(event.target.value);
            setInvalid(null);
            if (create.isError) create.reset();
          }}
        />
        {emailError && (
          <p
            id={`${id}-error`}
            role="alert"
            className="flex items-start gap-1 text-[13px] text-danger"
          >
            <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            {emailError}
          </p>
        )}
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] font-semibold">役割</span>
        <select
          value={role}
          className={fieldClass}
          onChange={(event) => setRole(event.target.value as InvitationRole)}
        >
          {INVITATION_ROLES.map((value) => (
            <option key={value} value={value}>
              {ROLE_LABEL[value]}
            </option>
          ))}
        </select>
      </label>
      {/* 送信後もフォーカスを失わないように、disabledにはしない。 */}
      <Button
        type="submit"
        size="lg"
        className="aria-disabled:opacity-50"
        aria-disabled={create.isPending || !email.trim()}
      >
        <UserPlus aria-hidden />
        {create.isPending ? "招待中…" : "招待する"}
      </Button>
      {create.isError && !rejected && (
        <div className="w-full">
          <Notice tone="error" role="alert">
            {failureMessage(create.error)}
          </Notice>
        </div>
      )}
    </form>
  );
}

// 招待の作成・再送の結果。メール送信に失敗していても、URLを共有すれば受諾できる。
function IssuedNotice({ issued }: { issued: InvitationIssued }) {
  const [copied, setCopied] = useState(false);
  const url = absoluteInviteUrl(issued.inviteUrl, window.location.origin);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 border-t pt-4">
      <Notice tone={issued.emailSent ? "info" : "error"} role="status">
        {issued.emailSent
          ? `${issued.invitation.email} 宛に招待メールを送りました。`
          : `${issued.invitation.email} 宛のメールを送信できませんでした。下のURLを直接共有してください。`}
      </Notice>
      <div className="flex flex-wrap items-center gap-2">
        <input
          readOnly
          aria-label="招待URL"
          value={url}
          className={cn(fieldClass, "flex-1 basis-40")}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button variant="outline" size="lg" onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "コピーしました" : "コピー"}
        </Button>
      </div>
      <p className="text-[13px] text-muted-foreground">
        このURLはいまだけ表示されます。招待先のメールアドレスでログインした人だけが参加できます。
      </p>
    </div>
  );
}

function InvitationList({
  workspaceId,
  onIssued,
}: {
  workspaceId: string;
  onIssued: (issued: InvitationIssued) => void;
}) {
  const queryClient = useQueryClient();
  const query = useListInvitations(workspaceId);
  const resend = useResendInvitation();
  const revoke = useRevokeInvitation();
  const items = query.data?.status === 200 ? query.data.data : undefined;
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: getListInvitationsQueryKey(workspaceId) });
  const failure = resend.error ?? revoke.error;

  const act = (invitation: Invitation, action: "resend" | "revoke") => {
    const variables = { workspaceId, invitationId: invitation.id };
    if (action === "resend") {
      resend.mutate(variables, {
        onSuccess: async (response) => {
          if (response.status === 200) onIssued(response.data);
          await refresh();
        },
      });
    } else {
      revoke.mutate(variables, { onSuccess: refresh });
    }
  };

  return (
    <section aria-labelledby="invitations-heading" className="flex flex-col gap-3">
      <h2 id="invitations-heading" className="text-base font-bold">
        招待の状況
      </h2>
      {failure && (
        <Notice tone="error" role="alert">
          {failureMessage(failure)}
        </Notice>
      )}
      {query.isPending ? (
        <LoadingState label="招待を読み込み中…" />
      ) : !items ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Mail />}
          title="招待はまだありません"
          description="メールアドレスを入力して、メンバーを招待してください。"
        />
      ) : (
        <ul className="divide-y rounded-lg border bg-surface">
          {items.map((invitation) => (
            <li
              key={invitation.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3"
            >
              <div className="min-w-0 flex-1 max-sm:basis-full">
                <p className="text-sm font-semibold break-all">{invitation.email}</p>
                <p className="text-[13px] text-muted-foreground">
                  {ROLE_LABEL[invitation.role]} ・ 有効期限{" "}
                  {new Date(invitation.expiresAt).toLocaleDateString("ja-JP")}
                </p>
              </div>
              <span
                className={cn(
                  "rounded-[5px] px-1.5 py-0.5 text-[11px] leading-4 font-semibold max-sm:mr-auto",
                  INVITATION_STATUS_TONE[invitation.status],
                )}
              >
                {INVITATION_STATUS_LABEL[invitation.status]}
              </span>
              {(invitation.status === "pending" || invitation.status === "expired") && (
                <Button
                  variant="outline"
                  size="sm"
                  className="aria-disabled:opacity-50"
                  aria-disabled={resend.isPending}
                  onClick={() => {
                    if (!resend.isPending) act(invitation, "resend");
                  }}
                >
                  <RefreshCw aria-hidden />
                  再送
                </Button>
              )}
              {invitation.status === "pending" && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={revoke.isPending}
                  onClick={() => act(invitation, "revoke")}
                >
                  <X aria-hidden />
                  取消
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
