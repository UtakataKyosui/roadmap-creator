import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CircleAlert,
  Copy,
  LogOut,
  Mail,
  RefreshCw,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { invalidateMembers, removeWorkspaceCache } from "@/api/cache";
import { apiErrorMessage } from "@/api/error-message";
import {
  getListInvitationsQueryKey,
  useCreateInvitation,
  useListInvitations,
  useResendInvitation,
  useRevokeInvitation,
} from "@/api/generated/endpoints/invitations/invitations";
import {
  useListWorkspaceMembers,
  useRemoveWorkspaceMember,
  useUpdateWorkspaceMember,
} from "@/api/generated/endpoints/workspaces/workspaces";
import type {
  Invitation,
  InvitationIssued,
  InvitationRole,
  Member,
  MembershipRole,
} from "@roadmapper/api-contract/models";
import { ApiError } from "@/api/http";
import { AppHeader, PageHeader } from "@/components/layout/AppShell";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Notice,
  RefetchNotice,
} from "@/components/state/StateViews";
import { keepFocus, keepFocusAfterSave } from "@/lib/keep-focus";
import { Avatar } from "@roadmapper/ui/task/Avatar";
import { Button } from "@roadmapper/ui/components/ui/button";
import {
  INVITATION_ROLES,
  INVITATION_STATUS_LABEL,
  INVITATION_STATUS_TONE,
  ROLE_DESCRIPTION,
  ROLE_LABEL,
  absoluteInviteUrl,
  canManageInvitations,
  validateInviteEmail,
} from "@roadmapper/domain/invitation";
import { MEMBERSHIP_ROLES, assignableRoles, canRemoveMember } from "@roadmapper/domain/permissions";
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
  const invitations = useListInvitations(workspace.id, { query: { enabled: manager } });
  const pendingCount =
    manager && invitations.data?.status === 200
      ? invitations.data.data.filter((invitation) => invitation.status === "pending").length
      : undefined;
  const ownerCount = list?.filter((member) => member.role === "owner").length ?? 0;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [issued, setIssued] = useState<InvitationIssued>();

  return (
    <div className="app-shell flex h-dvh flex-col">
      <AppHeader trail={[workspace.name, "メンバー"]} workspace={workspace} project={project} />
      <main className="safe-inline flex min-h-0 flex-1 flex-col overflow-auto">
        <div className="page-column">
          <PageHeader
            title="メンバー"
            description="共有範囲は「チームのみ」です。招待されて参加したメンバーだけが、このワークスペースを開けます。"
          />
          <div className="page-split">
            <div className="space-y-8">
              <section aria-labelledby="members-heading" className="flex flex-col gap-3">
                <h2
                  id="members-heading"
                  ref={headingRef}
                  tabIndex={-1}
                  className="flex items-baseline gap-2 text-base font-bold outline-none"
                >
                  参加中のメンバー
                  {list && (
                    <span className="text-[13px] font-normal text-muted-foreground tabular-nums">
                      {list.length}人
                    </span>
                  )}
                </h2>
                {members.error && list && (
                  <RefetchNotice error={members.error} onRetry={() => void members.refetch()} />
                )}
                {members.isPending ? (
                  <LoadingState label="メンバーを読み込み中…" />
                ) : !list ? (
                  <ErrorState error={members.error} onRetry={() => void members.refetch()} />
                ) : (
                  <ul className="divide-y rounded-lg border bg-surface">
                    {list.map((member) => (
                      <MemberRow
                        key={member.user.id}
                        workspaceId={workspace.id}
                        member={member}
                        actorRole={myRole}
                        isSelf={member.user.id === currentUserId}
                        lastOwner={member.role === "owner" && ownerCount === 1}
                        focusFallback={() => headingRef.current}
                      />
                    ))}
                  </ul>
                )}
              </section>
              {manager && (
                <InvitationList
                  workspaceId={workspace.id}
                  pendingCount={pendingCount}
                  onIssued={setIssued}
                />
              )}
            </div>
            <div className="space-y-6">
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
              <section
                aria-labelledby="roles-heading"
                className="flex flex-col gap-3 rounded-lg border bg-surface p-5"
              >
                <h2 id="roles-heading" className="text-base font-bold">
                  役割ごとにできること
                </h2>
                <dl className="space-y-2 text-[13px]">
                  {MEMBERSHIP_ROLES.map((role) => (
                    <div key={role}>
                      <dt className="font-semibold">{ROLE_LABEL[role]}</dt>
                      <dd className="text-muted-foreground">{ROLE_DESCRIPTION[role]}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

// 役割の変更と削除（自分なら退会）。できる人にだけ操作を出し、どちらも確認してから実行する。
function MemberRow({
  workspaceId,
  member: { user, role },
  actorRole,
  isSelf,
  lastOwner,
  focusFallback,
}: {
  workspaceId: string;
  member: Member;
  actorRole: MembershipRole | undefined;
  isSelf: boolean;
  lastOwner: boolean;
  focusFallback: () => HTMLElement | null;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const update = useUpdateWorkspaceMember();
  const remove = useRemoveWorkspaceMember();
  // 確認中の操作。役割の変更は、選んだ時点の役割を条件にする。
  const [asked, setAsked] = useState<
    { role: MembershipRole; currentRole: MembershipRole } | "remove" | null
  >(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const rowRef = useRef<HTMLLIElement>(null);
  const roles = lastOwner ? [] : assignableRoles(actorRole, role, isSelf);
  const removable = !lastOwner && canRemoveMember(actorRole, role, isSelf);
  const pending = update.isPending || remove.isPending;
  const error = update.error ?? remove.error;

  const cancel = () => {
    keepFocus(
      () => (asked === "remove" ? removeRef.current : selectRef.current) as HTMLElement | null,
    );
    update.reset();
    remove.reset();
    setAsked(null);
  };

  const confirm = async () => {
    if (pending || !asked) return;
    try {
      if (asked !== "remove") {
        await update.mutateAsync({ workspaceId, userId: user.id, data: asked });
        await invalidateMembers(queryClient, workspaceId);
        // 自分を降格すると選択欄がなくなるため、そのときは見出しへ移す。
        keepFocusAfterSave(
          () => (selectRef.current as HTMLElement | null) ?? focusFallback(),
          rowRef.current,
        );
        setAsked(null);
      } else {
        await remove.mutateAsync({ workspaceId, userId: user.id });
        if (isSelf) {
          await navigate({ to: "/workspaces" });
          await removeWorkspaceCache(queryClient, workspaceId);
        } else {
          keepFocus(focusFallback);
          await invalidateMembers(queryClient, workspaceId);
        }
      }
    } catch {
      // 理由はerrorで表示する。先に変わっていた場合に備えて、最新の一覧にする。
      await invalidateMembers(queryClient, workspaceId);
    }
  };

  return (
    <li ref={rowRef} className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Avatar user={user} className="size-8 text-xs" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {user.name}
            {isSelf && <span className="font-normal text-muted-foreground">（あなた）</span>}
          </p>
          <p className="truncate text-[13px] text-muted-foreground">{user.email}</p>
        </div>
        <div
          className={cn(
            "flex items-center gap-2",
            // 操作があるときだけ、狭い画面で次の行に送る。
            (roles.length > 0 || removable) && "max-sm:basis-full max-sm:justify-end",
          )}
        >
          {roles.length > 0 ? (
            <select
              ref={selectRef}
              aria-label={`${user.name}の役割`}
              value={asked && asked !== "remove" ? asked.role : role}
              disabled={pending}
              className={cn(fieldClass, "w-auto")}
              onChange={(event) => {
                update.reset();
                remove.reset();
                const next = event.target.value as MembershipRole;
                setAsked(next === role ? null : { role: next, currentRole: role });
              }}
            >
              {roles.map((value) => (
                <option key={value} value={value}>
                  {ROLE_LABEL[value]}
                </option>
              ))}
            </select>
          ) : (
            <span className="shrink-0 text-[13px] text-muted-foreground">{ROLE_LABEL[role]}</span>
          )}
          {removable && (
            <Button
              ref={removeRef}
              variant="ghost"
              size="sm"
              className="text-danger"
              aria-label={isSelf ? "このワークスペースから退会" : `${user.name}を削除`}
              aria-expanded={asked === "remove"}
              onClick={() => {
                update.reset();
                remove.reset();
                setAsked("remove");
              }}
            >
              {isSelf ? <LogOut aria-hidden /> : <Trash2 aria-hidden />}
              {isSelf ? "退会" : "削除"}
            </Button>
          )}
        </div>
      </div>
      {isSelf && lastOwner && (
        <p className="text-[13px] text-muted-foreground">
          最後のオーナーは、役割の変更と退会ができません。先に別のメンバーをオーナーにしてください。
        </p>
      )}
      {asked && (
        <MemberConfirm
          key={asked === "remove" ? "remove" : asked.role}
          danger={asked === "remove"}
          message={
            asked !== "remove"
              ? `${user.name}さんの役割を「${ROLE_LABEL[asked.role]}」に変更しますか？${
                  isSelf ? "自分の権限が下がり、元に戻すには他のオーナーの操作が必要です。" : ""
                }`
              : isSelf
                ? "このワークスペースから退会しますか？すぐに開けなくなり、担当しているタスクは未担当になります。学習メモは残ります。"
                : `${user.name}さんをこのワークスペースから削除しますか？すぐに開けなくなり、担当しているタスクは未担当になります。学習メモは残ります。`
          }
          confirmLabel={asked !== "remove" ? "変更する" : isSelf ? "退会する" : "削除する"}
          pending={pending}
          error={error ? failureMessage(error) : undefined}
          onConfirm={() => void confirm()}
          onCancel={cancel}
        />
      )}
    </li>
  );
}

function MemberConfirm({
  danger,
  message,
  confirmLabel,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  danger: boolean;
  message: string;
  confirmLabel: string;
  pending: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const messageId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  // 役割の選択欄で選んでいる間はフォーカスを奪わない（矢印キーで選び直せるようにする）。
  useEffect(() => {
    if (danger) cancelRef.current?.focus();
  }, [danger]);
  return (
    <div
      role="alertdialog"
      aria-label={danger ? "削除の確認" : "役割の変更の確認"}
      aria-describedby={messageId}
      className={cn(
        "flex flex-wrap items-center justify-end gap-2 rounded-sm border px-3 py-2.5 text-[13px]",
        danger ? "border-danger/40 bg-danger-tint" : "border-amber/30 bg-amber-tint",
      )}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !pending) onCancel();
      }}
    >
      <div className="min-w-0 flex-1 basis-56 space-y-1 break-words">
        <p id={messageId}>{message}</p>
        {error && (
          <p role="alert" className="font-semibold text-danger">
            {error}
          </p>
        )}
      </div>
      {/* 実行中もフォーカスを残すため、disabledにはしない。 */}
      <Button
        ref={cancelRef}
        type="button"
        variant="outline"
        size="sm"
        className="aria-disabled:opacity-50"
        aria-disabled={pending}
        onClick={() => {
          if (!pending) onCancel();
        }}
      >
        やめる
      </Button>
      <Button
        type="button"
        variant={danger ? "destructive" : "default"}
        size="sm"
        className="aria-disabled:opacity-50"
        aria-disabled={pending}
        onClick={onConfirm}
      >
        {pending ? "実行中…" : confirmLabel}
      </Button>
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
          : `${issued.invitation.email} 宛のメール送信を確認できませんでした。下のURLを直接共有してください。`}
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
  pendingCount,
  onIssued,
}: {
  workspaceId: string;
  pendingCount?: number;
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
      <h2 id="invitations-heading" className="flex items-baseline gap-2 text-base font-bold">
        招待の状況
        {pendingCount !== undefined && (
          <span className="text-[13px] font-normal text-muted-foreground tabular-nums">
            招待中 {pendingCount}人
          </span>
        )}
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
