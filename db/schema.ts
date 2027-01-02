import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "void/schema-d1";

// IDはサーバーが採番するUUID v7、日時はUTCのRFC 3339文字列で保存する。
const id = () => text("id").primaryKey();
const timestamps = {
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
};

export const users = sqliteTable(
  "users",
  {
    id: id(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    avatarUrl: text("avatar_url"),
    ...timestamps,
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
);

export const workspaces = sqliteTable("workspaces", {
  id: id(),
  name: text("name").notNull(),
  ...timestamps,
  version: integer("version").notNull().default(1),
});

export const memberships = sqliteTable(
  "memberships",
  {
    id: id(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["owner", "admin", "member", "viewer"] }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("memberships_workspace_user_unique").on(t.workspaceId, t.userId),
    // ワークスペース一覧は user_id だけで絞る。
    index("memberships_user_idx").on(t.userId),
  ],
);

export const invitations = sqliteTable(
  "invitations",
  {
    id: id(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    // 小文字に正規化して保存する。
    email: text("email").notNull(),
    role: text("role", { enum: ["admin", "member", "viewer"] }).notNull(),
    // 招待URLのトークンはSHA-256のハッシュだけを保存する。
    tokenHash: text("token_hash").notNull(),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => users.id),
    expiresAt: text("expires_at").notNull(),
    acceptedAt: text("accepted_at"),
    acceptedBy: text("accepted_by").references(() => users.id),
    revokedAt: text("revoked_at"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("invitations_token_hash_unique").on(t.tokenHash),
    index("invitations_workspace_idx").on(t.workspaceId),
    // 同じメールアドレスへの招待中（未受諾・未取消）は、Workspaceごとに1件に限る。
    uniqueIndex("invitations_pending_unique")
      .on(t.workspaceId, t.email)
      .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
  ],
);

// 招待メールの送信記録。送信数の上限を数えるためだけに使い、24時間を過ぎた行は、誰かの次の送信で消す。
// ワークスペースを削除しても数え直しにならないよう、招待とは別に持つ。
export const invitationMails = sqliteTable(
  "invitation_mails",
  {
    id: id(),
    senderId: text("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    sentAt: text("sent_at").notNull(),
  },
  (t) => [
    index("invitation_mails_sender_idx").on(t.senderId, t.sentAt),
    index("invitation_mails_sent_at_idx").on(t.sentAt),
  ],
);

export const projects = sqliteTable(
  "projects",
  {
    id: id(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    archivedAt: text("archived_at"),
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    index("projects_workspace_idx").on(t.workspaceId),
    // 子テーブルが (id, workspace_id) の組で参照し、親と同じWorkspaceに限定する。
    uniqueIndex("projects_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

export const roadmaps = sqliteTable(
  "roadmaps",
  {
    id: id(),
    projectId: text("project_id").notNull(),
    // 権限判定を1回の検索で済ませるため、所属Workspaceを非正規化して持つ。
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    startDate: text("start_date"),
    dueDate: text("due_date"),
    archivedAt: text("archived_at"),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    index("roadmaps_project_idx").on(t.projectId),
    index("roadmaps_workspace_idx").on(t.workspaceId),
    uniqueIndex("roadmaps_id_workspace_unique").on(t.id, t.workspaceId),
    foreignKey({
      columns: [t.projectId, t.workspaceId],
      foreignColumns: [projects.id, projects.workspaceId],
    }).onDelete("cascade"),
  ],
);

export const labels = sqliteTable(
  "labels",
  {
    id: id(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("labels_workspace_name_unique").on(t.workspaceId, t.name),
    uniqueIndex("labels_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: id(),
    roadmapId: text("roadmap_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status", { enum: ["todo", "in_progress", "review", "done"] })
      .notNull()
      .default("todo"),
    priority: text("priority", { enum: ["low", "medium", "high", "urgent"] })
      .notNull()
      .default("medium"),
    assigneeId: text("assignee_id"),
    startDate: text("start_date"),
    dueDate: text("due_date"),
    sortOrder: text("sort_order").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    ...timestamps,
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("tasks_roadmap_status_order_unique").on(t.roadmapId, t.status, t.sortOrder),
    index("tasks_assignee_idx").on(t.assigneeId),
    uniqueIndex("tasks_id_workspace_unique").on(t.id, t.workspaceId),
    foreignKey({
      columns: [t.roadmapId, t.workspaceId],
      foreignColumns: [roadmaps.id, roadmaps.workspaceId],
    }).onDelete("cascade"),
    // 担当者は同じWorkspaceのメンバーに限る。assignee_idがNULLのときは検査されない。
    foreignKey({
      columns: [t.workspaceId, t.assigneeId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
  ],
);

export const taskLabels = sqliteTable(
  "task_labels",
  {
    taskId: text("task_id").notNull(),
    labelId: text("label_id").notNull(),
    // タスクとラベルが同じWorkspaceに属することを外部キーで保証する。
    workspaceId: text("workspace_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.labelId] }),
    foreignKey({
      columns: [t.taskId, t.workspaceId],
      foreignColumns: [tasks.id, tasks.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.labelId, t.workspaceId],
      foreignColumns: [labels.id, labels.workspaceId],
    }).onDelete("cascade"),
  ],
);

export const comments = sqliteTable(
  "comments",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id),
    body: text("body").notNull(),
    ...timestamps,
  },
  (t) => [index("comments_task_idx").on(t.taskId)],
);

// アプリ内通知。出来事を起こした操作と同じbatchで作る（src/server/notifications.ts）。
export const notifications = sqliteTable(
  "notifications",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["task_assigned", "task_commented"] }).notNull(),
    workspaceId: text("workspace_id").notNull(),
    taskId: text("task_id").notNull(),
    actorId: text("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // 出来事を識別するキー。同じ出来事を同じ利用者に重ねて通知しない。
    eventKey: text("event_key").notNull(),
    readAt: text("read_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("notifications_user_event_unique").on(t.userId, t.eventKey),
    // 一覧は新しい順（id はUUID v7）。未読数は未読の行だけを数える。
    index("notifications_user_idx").on(t.userId, t.id),
    index("notifications_unread_idx")
      .on(t.userId, t.workspaceId)
      .where(sql`${t.readAt} is null`),
    index("notifications_task_idx").on(t.taskId),
    index("notifications_actor_idx").on(t.actorId),
    // タスク（とその親）の削除で通知も消える。
    foreignKey({
      columns: [t.taskId, t.workspaceId],
      foreignColumns: [tasks.id, tasks.workspaceId],
    }).onDelete("cascade"),
  ],
);

// 利用者ごとの通知の受け取り。全ワークスペース共通で、行がなければすべて有効。
export const notificationSettings = sqliteTable("notification_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  taskAssigned: integer("task_assigned", { mode: "boolean" }).notNull().default(true),
  taskCommented: integer("task_commented", { mode: "boolean" }).notNull().default(true),
  updatedAt: text("updated_at").notNull(),
});

// 以下はBetter Authが管理する認証テーブル。アプリのusersとは別に持ち、日時はBetter Authが扱うDate（ミリ秒）で保存する。
// アプリのusersには、同じIDでプロフィールを作る（src/server/auth.ts）。
const authTimestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
};

export const authUsers = sqliteTable(
  "auth_users",
  {
    id: id(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
    image: text("image"),
    ...authTimestamps,
  },
  (t) => [uniqueIndex("auth_users_email_unique").on(t.email)],
);

export const authSessions = sqliteTable(
  "auth_sessions",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    ...authTimestamps,
  },
  (t) => [
    uniqueIndex("auth_sessions_token_unique").on(t.token),
    index("auth_sessions_user_idx").on(t.userId),
  ],
);

export const authAccounts = sqliteTable(
  "auth_accounts",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    accountId: text("account_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    ...authTimestamps,
  },
  (t) => [
    // 同じGoogle主体の並行ログインでも、認証ユーザーを重複して作らない。
    uniqueIndex("auth_accounts_provider_account_unique").on(t.providerId, t.accountId),
    index("auth_accounts_user_idx").on(t.userId),
  ],
);

export const authVerifications = sqliteTable(
  "auth_verifications",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    ...authTimestamps,
  },
  (t) => [index("auth_verifications_identifier_idx").on(t.identifier)],
);

// Google Driveの連携。行がなければ未連携。ログイン用のアカウントのトークンとは別に持つ。
export const driveConnections = sqliteTable("drive_connections", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  // BETTER_AUTH_SECRETで暗号化した更新トークン。Googleに拒否されたらnullにし、再連携を求める。
  refreshToken: text("refresh_token"),
  ...timestamps,
});

// 以下は、外したリモートMCPがログインを提供するためのOAuthのテーブル。今は使わない。
// 内容のテーブルと一緒に消す（openspec/changes/sync-workspaces-with-google-drive/tasks.md の7.4）。
// 列の名前はプラグインのスキーマに合わせる。配列とJSONは、Better Authが文字列にして保存する。
const authDate = (name: string) => integer(name, { mode: "timestamp_ms" });

// アクセストークンの署名鍵。秘密鍵はBETTER_AUTH_SECRETで暗号化して保存される。
export const authJwks = sqliteTable("auth_jwks", {
  id: id(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: authDate("created_at").notNull(),
  expiresAt: authDate("expires_at"),
  alg: text("alg"),
  crv: text("crv"),
});

export const oauthClients = sqliteTable(
  "oauth_clients",
  {
    id: id(),
    clientId: text("client_id").notNull(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: integer("disabled", { mode: "boolean" }).default(false),
    skipConsent: integer("skip_consent", { mode: "boolean" }),
    enableEndSession: integer("enable_end_session", { mode: "boolean" }),
    subjectType: text("subject_type"),
    scopes: text("scopes"),
    clientCredentialsScopes: text("client_credentials_scopes"),
    userId: text("user_id").references(() => authUsers.id, { onDelete: "cascade" }),
    createdAt: authDate("created_at"),
    updatedAt: authDate("updated_at"),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts"),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris"),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: integer("backchannel_logout_session_required", {
      mode: "boolean",
    }),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types"),
    responseTypes: text("response_types"),
    requirePKCE: integer("require_pkce", { mode: "boolean" }),
    dpopBoundAccessTokens: integer("dpop_bound_access_tokens", { mode: "boolean" }).default(false),
    referenceId: text("reference_id"),
    metadata: text("metadata"),
  },
  (t) => [
    uniqueIndex("oauth_clients_client_id_unique").on(t.clientId),
    index("oauth_clients_user_idx").on(t.userId),
  ],
);

export const oauthResources = sqliteTable(
  "oauth_resources",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    name: text("name").notNull(),
    accessTokenTtl: integer("access_token_ttl"),
    refreshTokenTtl: integer("refresh_token_ttl"),
    signingAlgorithm: text("signing_algorithm"),
    signingKeyId: text("signing_key_id"),
    allowedScopes: text("allowed_scopes"),
    customClaims: text("custom_claims"),
    dpopBoundAccessTokensRequired: integer("dpop_bound_access_tokens_required", {
      mode: "boolean",
    }).default(false),
    disabled: integer("disabled", { mode: "boolean" }).default(false),
    createdAt: authDate("created_at"),
    updatedAt: authDate("updated_at"),
    policyVersion: integer("policy_version").default(1),
    metadata: text("metadata"),
  },
  (t) => [uniqueIndex("oauth_resources_identifier_unique").on(t.identifier)],
);

export const oauthClientResources = sqliteTable(
  "oauth_client_resources",
  {
    id: id(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResources.identifier, { onDelete: "cascade" }),
    metadata: text("metadata"),
    createdAt: authDate("created_at"),
  },
  (t) => [
    uniqueIndex("oauth_client_resources_pair_unique").on(t.clientId, t.resourceId),
    index("oauth_client_resources_resource_idx").on(t.resourceId),
  ],
);

export const oauthRefreshTokens = sqliteTable(
  "oauth_refresh_tokens",
  {
    id: id(),
    token: text("token").notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => authSessions.id, { onDelete: "set null" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    expiresAt: authDate("expires_at"),
    createdAt: authDate("created_at"),
    revoked: authDate("revoked"),
    rotatedAt: authDate("rotated_at"),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: authDate("rotation_replay_expires_at"),
    authTime: authDate("auth_time"),
    confirmation: text("confirmation"),
    scopes: text("scopes").notNull(),
  },
  (t) => [
    uniqueIndex("oauth_refresh_tokens_token_unique").on(t.token),
    index("oauth_refresh_tokens_client_idx").on(t.clientId),
    index("oauth_refresh_tokens_session_idx").on(t.sessionId),
    index("oauth_refresh_tokens_user_idx").on(t.userId),
    index("oauth_refresh_tokens_code_idx").on(t.authorizationCodeId),
  ],
);

// 対象（resource）を指定しない要求にだけ使う、不透明なアクセストークン。MCPのトークンはJWTで、ここには残らない。
export const oauthAccessTokens = sqliteTable(
  "oauth_access_tokens",
  {
    id: id(),
    token: text("token"),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => authSessions.id, { onDelete: "set null" }),
    userId: text("user_id").references(() => authUsers.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    refreshId: text("refresh_id").references(() => oauthRefreshTokens.id, { onDelete: "cascade" }),
    expiresAt: authDate("expires_at"),
    createdAt: authDate("created_at"),
    revoked: authDate("revoked"),
    confirmation: text("confirmation"),
    scopes: text("scopes").notNull(),
  },
  (t) => [
    uniqueIndex("oauth_access_tokens_token_unique").on(t.token),
    index("oauth_access_tokens_client_idx").on(t.clientId),
    index("oauth_access_tokens_session_idx").on(t.sessionId),
    index("oauth_access_tokens_user_idx").on(t.userId),
    index("oauth_access_tokens_code_idx").on(t.authorizationCodeId),
    index("oauth_access_tokens_refresh_idx").on(t.refreshId),
  ],
);

export const oauthConsents = sqliteTable(
  "oauth_consents",
  {
    id: id(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    userId: text("user_id").references(() => authUsers.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    scopes: text("scopes").notNull(),
    createdAt: authDate("created_at"),
    updatedAt: authDate("updated_at"),
  },
  (t) => [
    index("oauth_consents_client_idx").on(t.clientId),
    index("oauth_consents_user_idx").on(t.userId),
  ],
);

export const oauthClientAssertions = sqliteTable("oauth_client_assertions", {
  id: id(),
  expiresAt: authDate("expires_at").notNull(),
});
