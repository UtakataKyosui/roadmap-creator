import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { symmetricEncrypt } from "better-auth/crypto";
import { testUtils } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  authSessions,
  authUsers,
  comments,
  driveConnections,
  invitations,
  labels,
  memberships,
  notificationSettings,
  notifications,
  projects,
  roadmaps,
  tasks,
  users,
  workspaces,
} from "../../db/schema";
import { devFixtures } from "../../db/dev-fixtures";
import { parseResponse } from "@roadmapper/domain/validation";
import {
  CreateCommentResponse,
  ListCommentsResponse,
} from "@roadmapper/api-contract/zod/comments/comments.zod";
import {
  AcceptInvitationResponse,
  CreateInvitationResponse,
  GetInvitationPreviewResponse,
  ListInvitationsResponse,
  ResendInvitationResponse,
} from "@roadmapper/api-contract/zod/invitations/invitations.zod";
import {
  CreateDriveAccessTokenResponse,
  GetDriveConnectionResponse,
} from "@roadmapper/api-contract/zod/drive/drive.zod";
import {
  CreateLabelResponse,
  ListLabelsResponse,
  UpdateLabelResponse,
} from "@roadmapper/api-contract/zod/labels/labels.zod";
import {
  GetNotificationSettingsResponse,
  ListNotificationsResponse,
  UpdateNotificationSettingsResponse,
} from "@roadmapper/api-contract/zod/notifications/notifications.zod";
import { GetMeResponse, UpdateMeResponse } from "@roadmapper/api-contract/zod/me/me.zod";
import { ListMyTasksResponse } from "@roadmapper/api-contract/zod/my-tasks/my-tasks.zod";
import {
  CreateProjectResponse,
  ListProjectsResponse,
  UpdateProjectResponse,
} from "@roadmapper/api-contract/zod/projects/projects.zod";
import {
  CreateRoadmapResponse,
  DuplicateRoadmapResponse,
  GetRoadmapResponse,
  ListRoadmapsResponse,
  UpdateRoadmapResponse,
} from "@roadmapper/api-contract/zod/roadmaps/roadmaps.zod";
import {
  CreateTaskResponse,
  GetTaskResponse,
  ListTasksResponse,
  UpdateTaskResponse,
} from "@roadmapper/api-contract/zod/tasks/tasks.zod";
import {
  CreateWorkspaceResponse,
  ListWorkspaceMembersResponse,
  ListWorkspacesResponse,
  UpdateWorkspaceMemberResponse,
  UpdateWorkspaceResponse,
} from "@roadmapper/api-contract/zod/workspaces/workspaces.zod";
import { createAuth, type AuthConfig } from "./better-auth";
import { createComment } from "./comments";
import { uuidv7 } from "./ids";
import { createInvitation } from "./invitations";
import { createTask } from "./tasks";
import { createTestDb, otherUserId, otherWorkspaceId, seedTestDb } from "./testing/test-db";

// APIルートの契約テスト。src/routes/apiの各ルートのhandlerをRequestで呼び、
// 引数の受け渡し、HTTPメソッド、認証を確かめる。業務ルールの検証はサーバー関数のテストで行う。

const env = vi.hoisted(() => ({
  API_ORIGIN: "http://localhost:3000",
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
  GOOGLE_CLIENT_ID: "id",
  GOOGLE_CLIENT_SECRET: "secret",
}));
const holder = vi.hoisted(() => ({ db: {} as object, headers: new Headers() }));

// 認証の設定を与え、開発用ユーザーへの置き換えではなく実際のセッション検証を通す。
vi.mock("void/env", () => ({ env }));
// 役割や所属の変更を、中継（Durable Object）に知らせる先。
const recheck = vi.hoisted(() => vi.fn<(workspaceId: string) => Promise<void>>());
vi.mock("cloudflare:workers", () => ({
  env: { WORKSPACE_RELAY: { getByName: (name: string) => ({ recheck: () => recheck(name) }) } },
}));
// 認証が読むリクエストのヘッダー。TanStack Startの文脈は、サーバー全体を起動しないと作れない。
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeaders: () => holder.headers }));
// void/dbをテストDBに置き換える。DBはテストごとに作り直すため、参照はその都度引き直す。
vi.mock("void/db", () => ({
  db: new Proxy(
    {},
    {
      get: (_, key) => {
        const value: unknown = Reflect.get(holder.db, key);
        return typeof value === "function" ? (value.bind(holder.db) as unknown) : value;
      },
    },
  ),
}));

const { userId, workspaceId, projectId, roadmapId, labelId } = devFixtures;
const path = { workspaceId, roadmapId };

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];
let cookie: string;

beforeEach(async () => {
  recheck.mockReset().mockResolvedValue();
  ({ db, sqlite } = createTestDb());
  seedTestDb(sqlite);
  holder.db = db;
  // 招待の送信は行わないため、開発ビルドのログだけを抑える。
  vi.spyOn(console, "info").mockImplementation(() => {});

  const now = new Date();
  await db.insert(authUsers).values({
    id: userId,
    name: "開発ユーザー",
    email: "dev@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  const config: AuthConfig = {
    baseURL: env.API_ORIGIN,
    secret: env.BETTER_AUTH_SECRET,
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
  };
  const { test: authTest } = (await createAuth(db, config, [testUtils()]).$context) as unknown as {
    test: { login: (o: { userId: string }) => Promise<{ headers: Headers }> };
  };
  cookie = (await authTest.login({ userId })).headers.get("cookie")!;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type Scenario = {
  params?: Record<string, string>;
  query?: string;
  body?: unknown;
  status: number;
  // 正常系の応答（本文がなければundefined）と、DBへの反映を確かめる。
  verify: (json: unknown) => unknown;
};

const newTask = (title = "対象のタスク", extra: Record<string, unknown> = {}) =>
  createTask(db, userId, workspaceId, roadmapId, {
    title,
    status: "todo",
    priority: "medium",
    ...extra,
  });

const taskWithComment = async () => {
  const task = await newTask();
  const taskPath = { ...path, taskId: task.id };
  const comment = await createComment(db, userId, taskPath, { body: "最初のメモ" });
  return { taskPath, comment };
};

const invite = async (email = "new@example.com") => {
  const { invitation, inviteUrl } = await createInvitation(db, userId, workspaceId, { email });
  return { invitation, token: inviteUrl.split("/").at(-1)! };
};

// 別のワークスペースの所有者から、ログイン中のユーザーへの招待。
const invited = async () => {
  const { inviteUrl } = await createInvitation(db, otherUserId, otherWorkspaceId, {
    email: "dev@example.com",
  });
  return inviteUrl.split("/").at(-1)!;
};

const invitationRow = async (id: string) =>
  (await db.select().from(invitations).where(eq(invitations.id, id)))[0];

// 別の利用者の操作で、ログイン中のユーザーに通知を1件作る。
const notifyMe = async () => {
  const task = await newTask();
  await db.insert(notifications).values({
    id: "0190a000-0000-7000-8000-0000000000aa",
    userId,
    type: "task_assigned",
    workspaceId,
    taskId: task.id,
    actorId: otherUserId,
    eventKey: "assigned",
    createdAt: new Date().toISOString(),
  });
  return "0190a000-0000-7000-8000-0000000000aa";
};

// ログイン中のユーザーをDriveと連携済みにする。
const connectDrive = async () => {
  const now = new Date().toISOString();
  await db.insert(driveConnections).values({
    userId,
    refreshToken: await symmetricEncrypt({ key: env.BETTER_AUTH_SECRET, data: "long-lived-token" }),
    createdAt: now,
    updatedAt: now,
  });
};

const addMember = (role: "owner" | "admin" | "member" | "viewer") =>
  db.insert(memberships).values({
    id: uuidv7(),
    workspaceId,
    userId: otherUserId,
    role,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

const roleOf = async (memberId: string) =>
  (
    await db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, memberId)))
  )[0]?.role;

// キーは「メソッド ルート」。ルートやメソッドを追加したら、ここにも追加する（下のテストが失敗する）。
const cases: Record<string, () => Scenario | Promise<Scenario>> = {
  "GET /api/auth/$": () => ({
    params: { _splat: "list-sessions" },
    status: 200,
    verify: (json) => expect(json).toMatchObject([{ userId }]),
  }),
  "POST /api/auth/$": () => ({
    params: { _splat: "revoke-sessions" },
    body: {},
    status: 200,
    verify: async () => expect(await db.select().from(authSessions)).toHaveLength(0),
  }),

  "GET /api/invitations/$token": async () => ({
    params: { token: await invited() },
    status: 200,
    verify: (json) =>
      expect(parseResponse(GetInvitationPreviewResponse, json)).toMatchObject({
        workspaceName: "別のワークスペース",
        status: "pending",
        emailMatches: true,
      }),
  }),
  "POST /api/invitations/$token/accept": async () => ({
    params: { token: await invited() },
    status: 200,
    verify: async (json) => {
      expect(parseResponse(AcceptInvitationResponse, json)).toEqual({
        workspaceId: otherWorkspaceId,
        alreadyMember: false,
      });
      const joined = await db.select().from(memberships).where(eq(memberships.userId, userId));
      expect(joined.map((row) => row.workspaceId)).toContain(otherWorkspaceId);
    },
  }),

  "GET /api/me/drive-connection": async () => {
    await connectDrive();
    return {
      status: 200,
      verify: (json) =>
        expect(parseResponse(GetDriveConnectionResponse, json)).toEqual({ status: "connected" }),
    };
  },
  "DELETE /api/me/drive-connection": async () => {
    await connectDrive();
    return {
      status: 204,
      verify: async () => expect(await db.select().from(driveConnections)).toEqual([]),
    };
  },
  "POST /api/me/drive-connection/access-token": async () => {
    await connectDrive();
    vi.stubGlobal("fetch", async () =>
      Response.json({ access_token: "short", expires_in: 3599, refresh_token: "rotated" }),
    );
    return {
      status: 200,
      verify: (json) => {
        expect(json).toEqual({ userId, accessToken: "short", expiresIn: 3599 });
        parseResponse(CreateDriveAccessTokenResponse, json);
      },
    };
  },

  "GET /api/me": () => ({
    status: 200,
    verify: (json) =>
      expect(parseResponse(GetMeResponse, json)).toMatchObject({
        id: userId,
        name: "開発ユーザー",
      }),
  }),
  "PATCH /api/me": () => ({
    body: { name: "  新しい表示名  " },
    status: 200,
    verify: async (json) => {
      expect(parseResponse(UpdateMeResponse, json)).toMatchObject({ name: "新しい表示名" });
      expect(await db.select().from(users).where(eq(users.id, userId))).toMatchObject([
        { name: "新しい表示名" },
      ]);
    },
  }),
  "GET /api/me/notifications": async () => {
    const id = await notifyMe();
    return {
      query: "limit=1",
      status: 200,
      verify: (json) =>
        expect(parseResponse(ListNotificationsResponse, json)).toMatchObject({
          unreadCount: 1,
          items: [{ id, type: "task_assigned" }],
        }),
    };
  },
  "POST /api/me/notifications/$notificationId/read": async () => {
    const id = await notifyMe();
    return {
      params: { notificationId: id },
      status: 204,
      verify: async () => expect((await db.select().from(notifications))[0].readAt).not.toBeNull(),
    };
  },
  "GET /api/me/notification-settings": () => ({
    status: 200,
    verify: (json) =>
      expect(parseResponse(GetNotificationSettingsResponse, json)).toEqual({
        taskAssigned: true,
        taskCommented: true,
      }),
  }),
  "PUT /api/me/notification-settings": () => ({
    body: { taskAssigned: false, taskCommented: true },
    status: 200,
    verify: async (json) => {
      expect(parseResponse(UpdateNotificationSettingsResponse, json)).toMatchObject({
        taskAssigned: false,
      });
      expect(await db.select().from(notificationSettings)).toMatchObject([
        { userId, taskAssigned: false, taskCommented: true },
      ]);
    },
  }),
  "GET /api/me/tasks": async () => {
    const mine = await newTask("担当の調査", { assigneeId: userId });
    await newTask("担当の設計", { assigneeId: userId });
    return {
      query: `today=2026-01-10&q=${encodeURIComponent("調査")}`,
      status: 200,
      verify: (json) =>
        expect(parseResponse(ListMyTasksResponse, json).items.map((item) => item.task.id)).toEqual([
          mine.id,
        ]),
    };
  },

  "GET /api/workspaces": () => ({
    status: 200,
    verify: (json) =>
      expect(parseResponse(ListWorkspacesResponse, json).map((w) => w.id)).toEqual([workspaceId]),
  }),
  "POST /api/workspaces": () => ({
    body: { name: "追加のワークスペース" },
    status: 201,
    verify: async (json) => {
      const created = parseResponse(CreateWorkspaceResponse, json);
      expect(created.name).toBe("追加のワークスペース");
      const owners = await db
        .select()
        .from(memberships)
        .where(eq(memberships.workspaceId, created.id));
      expect(owners).toMatchObject([{ userId, role: "owner" }]);
    },
  }),
  "PATCH /api/workspaces/$workspaceId": () => ({
    params: { workspaceId },
    body: { name: "改名後", version: 1 },
    status: 200,
    verify: (json) =>
      expect(parseResponse(UpdateWorkspaceResponse, json)).toMatchObject({
        id: workspaceId,
        name: "改名後",
        version: 2,
      }),
  }),
  "DELETE /api/workspaces/$workspaceId": () => ({
    params: { workspaceId },
    status: 204,
    verify: async () =>
      expect((await db.select().from(workspaces)).map((w) => w.id)).toEqual([otherWorkspaceId]),
  }),

  "GET /api/workspaces/$workspaceId/labels": () => ({
    params: { workspaceId },
    status: 200,
    verify: (json) =>
      expect(parseResponse(ListLabelsResponse, json).map((label) => label.id)).toEqual([labelId]),
  }),
  "POST /api/workspaces/$workspaceId/labels": () => ({
    params: { workspaceId },
    body: { name: "追加のラベル", color: "#112233" },
    status: 201,
    verify: async (json) => {
      const created = parseResponse(CreateLabelResponse, json);
      expect(await db.select().from(labels).where(eq(labels.id, created.id))).toMatchObject([
        { workspaceId, name: "追加のラベル", color: "#112233" },
      ]);
    },
  }),
  "PATCH /api/workspaces/$workspaceId/labels/$labelId": () => ({
    params: { workspaceId, labelId },
    body: { name: "変更後のラベル", color: "#445566" },
    status: 200,
    verify: async (json) => {
      const changed = { id: labelId, name: "変更後のラベル", color: "#445566" };
      expect(parseResponse(UpdateLabelResponse, json)).toMatchObject(changed);
      expect(await db.select().from(labels)).toMatchObject([changed]);
    },
  }),
  "DELETE /api/workspaces/$workspaceId/labels/$labelId": () => ({
    params: { workspaceId, labelId },
    status: 204,
    verify: async () => expect(await db.select().from(labels)).toHaveLength(0),
  }),
  "PATCH /api/workspaces/$workspaceId/members/$userId": async () => {
    await addMember("member");
    return {
      params: { workspaceId, userId: otherUserId },
      body: { role: "viewer", currentRole: "member" },
      status: 200,
      verify: async (json) => {
        expect(parseResponse(UpdateWorkspaceMemberResponse, json)).toMatchObject({
          user: { id: otherUserId },
          role: "viewer",
        });
        expect(await roleOf(otherUserId)).toBe("viewer");
      },
    };
  },
  "DELETE /api/workspaces/$workspaceId/members/$userId": async () => {
    await addMember("member");
    return {
      params: { workspaceId, userId: otherUserId },
      status: 204,
      verify: async () => expect(await roleOf(otherUserId)).toBeUndefined(),
    };
  },
  "GET /api/workspaces/$workspaceId/members": () => ({
    params: { workspaceId },
    status: 200,
    verify: (json) =>
      expect(parseResponse(ListWorkspaceMembersResponse, json)).toMatchObject([
        { user: { id: userId }, role: "owner" },
      ]),
  }),

  "GET /api/workspaces/$workspaceId/invitations": async () => {
    const { invitation } = await invite();
    return {
      params: { workspaceId },
      status: 200,
      verify: (json) =>
        expect(parseResponse(ListInvitationsResponse, json).map((i) => i.id)).toEqual([
          invitation.id,
        ]),
    };
  },
  "POST /api/workspaces/$workspaceId/invitations": () => ({
    params: { workspaceId },
    body: { email: "new@example.com", role: "admin" },
    status: 201,
    verify: async (json) => {
      const { invitation } = parseResponse(CreateInvitationResponse, json);
      expect(await invitationRow(invitation.id)).toMatchObject({
        workspaceId,
        email: "new@example.com",
        role: "admin",
        invitedBy: userId,
      });
    },
  }),
  "DELETE /api/workspaces/$workspaceId/invitations/$invitationId": async () => {
    const { invitation } = await invite();
    return {
      params: { workspaceId, invitationId: invitation.id },
      status: 204,
      verify: async () =>
        expect((await invitationRow(invitation.id)).revokedAt).toEqual(expect.any(String)),
    };
  },
  "POST /api/workspaces/$workspaceId/invitations/$invitationId/resend": async () => {
    const { invitation, token } = await invite();
    const { tokenHash } = await invitationRow(invitation.id);
    return {
      params: { workspaceId, invitationId: invitation.id },
      status: 200,
      verify: async (json) => {
        const result = parseResponse(ResendInvitationResponse, json);
        expect(result.invitation.id).toBe(invitation.id);
        expect(result.inviteUrl).not.toContain(token);
        expect((await invitationRow(invitation.id)).tokenHash).not.toBe(tokenHash);
      },
    };
  },

  "GET /api/workspaces/$workspaceId/projects": () => ({
    params: { workspaceId },
    status: 200,
    verify: (json) =>
      expect(parseResponse(ListProjectsResponse, json).map((p) => p.id)).toEqual([projectId]),
  }),
  "POST /api/workspaces/$workspaceId/projects": () => ({
    params: { workspaceId },
    body: { name: "追加のプロジェクト" },
    status: 201,
    verify: async (json) => {
      const created = parseResponse(CreateProjectResponse, json);
      const [row] = await db.select().from(projects).where(eq(projects.id, created.id));
      expect(row).toMatchObject({ workspaceId, name: "追加のプロジェクト" });
    },
  }),
  "PATCH /api/workspaces/$workspaceId/projects/$projectId": () => ({
    params: { workspaceId, projectId },
    body: { name: "改名後", version: 1 },
    status: 200,
    verify: (json) =>
      expect(parseResponse(UpdateProjectResponse, json)).toMatchObject({
        id: projectId,
        name: "改名後",
        version: 2,
      }),
  }),
  "GET /api/workspaces/$workspaceId/projects/$projectId/roadmaps": () => ({
    params: { workspaceId, projectId },
    status: 200,
    verify: (json) =>
      expect(parseResponse(ListRoadmapsResponse, json).map((r) => r.id)).toEqual([roadmapId]),
  }),
  "POST /api/workspaces/$workspaceId/projects/$projectId/roadmaps": () => ({
    params: { workspaceId, projectId },
    body: { name: "追加のロードマップ" },
    status: 201,
    verify: async (json) => {
      const created = parseResponse(CreateRoadmapResponse, json);
      const [row] = await db.select().from(roadmaps).where(eq(roadmaps.id, created.id));
      expect(row).toMatchObject({ workspaceId, projectId, createdBy: userId });
    },
  }),

  "GET /api/workspaces/$workspaceId/roadmaps/$roadmapId": () => ({
    params: path,
    status: 200,
    verify: (json) => expect(parseResponse(GetRoadmapResponse, json).id).toBe(roadmapId),
  }),
  "PATCH /api/workspaces/$workspaceId/roadmaps/$roadmapId": () => ({
    params: path,
    body: { name: "改名後", version: 1 },
    status: 200,
    verify: (json) =>
      expect(parseResponse(UpdateRoadmapResponse, json)).toMatchObject({
        id: roadmapId,
        name: "改名後",
        version: 2,
      }),
  }),
  "POST /api/workspaces/$workspaceId/roadmaps/$roadmapId/duplicate": async () => {
    await newTask("複製されるタスク");
    return {
      params: path,
      body: { name: "複製" },
      status: 201,
      verify: async (json) => {
        const created = parseResponse(DuplicateRoadmapResponse, json);
        expect(created).toMatchObject({ name: "複製", projectId });
        const copied = await db.select().from(tasks).where(eq(tasks.roadmapId, created.id));
        expect(copied).toMatchObject([{ title: "複製されるタスク", createdBy: userId }]);
      },
    };
  },

  "GET /api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks": async () => {
    const target = await newTask("一覧の対象");
    await newTask("別の作業");
    return {
      params: path,
      query: `q=${encodeURIComponent("対象")}`,
      status: 200,
      verify: (json) =>
        expect(parseResponse(ListTasksResponse, json).items.map((t) => t.id)).toEqual([target.id]),
    };
  },
  "POST /api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks": () => ({
    params: path,
    body: { title: "追加のタスク", status: "todo", priority: "high" },
    status: 201,
    verify: async (json) => {
      const created = parseResponse(CreateTaskResponse, json);
      const [row] = await db.select().from(tasks).where(eq(tasks.id, created.id));
      expect(row).toMatchObject({
        workspaceId,
        roadmapId,
        title: "追加のタスク",
        priority: "high",
        createdBy: userId,
      });
    },
  }),
  "GET /api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks/$taskId": async () => {
    const task = await newTask();
    return {
      params: { ...path, taskId: task.id },
      status: 200,
      verify: (json) => expect(parseResponse(GetTaskResponse, json).id).toBe(task.id),
    };
  },
  "PATCH /api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks/$taskId": async () => {
    const task = await newTask();
    return {
      params: { ...path, taskId: task.id },
      body: { title: "更新後", version: 1 },
      status: 200,
      verify: (json) =>
        expect(parseResponse(UpdateTaskResponse, json)).toMatchObject({
          id: task.id,
          title: "更新後",
          version: 2,
        }),
    };
  },
  "DELETE /api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks/$taskId": async () => {
    const task = await newTask();
    const kept = await newTask("残るタスク");
    return {
      params: { ...path, taskId: task.id },
      status: 204,
      verify: async () =>
        expect((await db.select().from(tasks)).map((row) => row.id)).toEqual([kept.id]),
    };
  },

  "GET /api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks/$taskId/comments": async () => {
    const { taskPath, comment } = await taskWithComment();
    return {
      params: taskPath,
      status: 200,
      verify: (json) =>
        expect(parseResponse(ListCommentsResponse, json).map((c) => c.id)).toEqual([comment.id]),
    };
  },
  "POST /api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks/$taskId/comments": async () => {
    const task = await newTask();
    return {
      params: { ...path, taskId: task.id },
      body: { body: "追加のメモ" },
      status: 201,
      verify: async (json) => {
        const created = parseResponse(CreateCommentResponse, json);
        const [row] = await db.select().from(comments).where(eq(comments.id, created.id));
        expect(row).toMatchObject({ taskId: task.id, authorId: userId, body: "追加のメモ" });
      },
    };
  },
  "DELETE /api/workspaces/$workspaceId/roadmaps/$roadmapId/tasks/$taskId/comments/$commentId":
    async () => {
      const { taskPath, comment } = await taskWithComment();
      return {
        params: { ...taskPath, commentId: comment.id },
        status: 204,
        verify: async () => expect(await db.select().from(comments)).toHaveLength(0),
      };
    },
};

type Handler = (context: { request: Request; params: Record<string, string> }) => Promise<Response>;

// ルートのファイルは実行時に数える。import.meta.globは、変換結果のキャッシュが残ると追加を見落とす。
const routesDir = fileURLToPath(new URL("../routes/", import.meta.url));
// ファイル名からルートのパスを作る（TanStack Routerのフラットな命名）。"-"で始まるものは対象外。
const routes = await Promise.all(
  readdirSync(`${routesDir}api`, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/(^|\/)-/.test(file))
    .map(async (file) => {
      const { Route } = (await import(/* @vite-ignore */ `${routesDir}api/${file}`)) as {
        Route: { options: { server?: { handlers?: unknown } } };
      };
      return {
        path: `/api/${file.replace(/\.tsx?$/, "").replaceAll(".", "/")}`,
        handlers: Route.options.server?.handlers,
      };
    }),
);

// ルーターと同じく、ルートのパスにある名前だけをparamsに渡してhandlerを呼ぶ。
const call = async (key: string, scenario: Scenario, headers: Record<string, string>) => {
  const [method, pattern] = key.split(" ");
  const handlers = routes.find((route) => route.path === pattern)?.handlers;
  const handler = (handlers as Record<string, Handler> | undefined)?.[method];
  if (!handler) throw new Error(`handlerがありません: ${key}`);

  const params: Record<string, string> = {};
  const pathname = pattern.replace(/\$(\w*)/g, (_, name: string) => {
    const param = name || "_splat";
    const value = scenario.params?.[param];
    if (!value) throw new Error(`パスの値がありません: ${param}`);
    params[param] = value;
    return value;
  });
  const request = new Request(
    `${env.API_ORIGIN}${pathname}${scenario.query ? `?${scenario.query}` : ""}`,
    {
      method,
      headers: { origin: env.API_ORIGIN, "content-type": "application/json", ...headers },
      body: scenario.body === undefined ? undefined : JSON.stringify(scenario.body),
    },
  );
  holder.headers = request.headers;
  return await handler({ request, params });
};

// 未認証の要求が何も変えていないことを確かめるための、全テーブルの内容。
const snapshot = () =>
  sqlite
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all()
    .map(({ name }) => [name, sqlite.prepare(`SELECT * FROM "${name as string}"`).all()]);

test("src/routes/apiのすべてのルートとメソッドに、契約テストがある", () => {
  const declared = routes.flatMap(({ path: route, handlers }) => {
    // handlersを関数で書くとメソッドを数えられないため、オブジェクトに限る。
    expect(handlers, route).toBeTypeOf("object");
    return Object.keys(handlers as object).map((method) => `${method} ${route}`);
  });
  expect(Object.keys(cases).sort()).toEqual(declared.sort());
});

describe.each(Object.keys(cases))("%s", (key) => {
  test("正常系", async () => {
    const scenario = await cases[key]();
    const response = await call(key, scenario, { cookie });
    const text = await response.text();
    expect(response.status, text).toBe(scenario.status);
    await scenario.verify(text ? JSON.parse(text) : undefined);
  });

  test("未認証は401で、何も変更しない", async () => {
    const scenario = await cases[key]();
    const before = snapshot();
    const response = await call(key, scenario, {});
    expect(response.status).toBe(401);
    // /api/auth/はBetter Authが応答するため、本文はアプリのエラー形式ではない。
    if (!key.endsWith("/api/auth/$")) {
      expect(await response.json()).toMatchObject({ code: "unauthorized" });
    }
    expect(snapshot()).toEqual(before);
  });
});

// viewerは閲覧だけ。書き込みのルートを追加すると自動でここに含まれ、403にしなければ失敗する。
// ワークスペースの中身を変えないルートだけを、理由を添えて除く。
const NOT_WORKSPACE_WRITES = [
  "POST /api/auth/$", // 認証（Better Auth）
  "POST /api/workspaces", // 自分がownerになる新しいワークスペースの作成
  "POST /api/invitations/$token/accept", // 招待先本人の参加
  "DELETE /api/me/drive-connection", // 自分のDriveの連携の解除
  "POST /api/me/drive-connection/access-token", // 自分のDriveの短期のトークンの取得
  "PATCH /api/me", // 自分の表示名の変更
  "POST /api/me/notifications/$notificationId/read", // 自分宛ての通知の既読
  "PUT /api/me/notification-settings", // 自分の通知の受け取り設定
];

describe.each(
  Object.keys(cases).filter(
    (key) => !key.startsWith("GET ") && !NOT_WORKSPACE_WRITES.includes(key),
  ),
)("viewerの%s", (key) => {
  test("403で、何も変更しない", async () => {
    const scenario = await cases[key]();
    await db
      .update(memberships)
      .set({ role: "viewer" })
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)));
    const before = snapshot();
    const response = await call(key, scenario, { cookie });
    expect(response.status, await response.clone().text()).toBe(403);
    expect(await response.json()).toMatchObject({ code: "forbidden" });
    expect(snapshot()).toEqual(before);
  });
});

describe("中継への知らせ", () => {
  const keys = [
    "PATCH /api/workspaces/$workspaceId/members/$userId",
    "DELETE /api/workspaces/$workspaceId/members/$userId",
    "DELETE /api/workspaces/$workspaceId",
  ];
  test.each(keys)("%sの後に、役割を確かめ直させる。届かなくても成功のまま", async (key) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    recheck.mockRejectedValueOnce(new Error("中継の障害"));
    const scenario = await cases[key]!();
    const response = await call(key, scenario, { cookie });
    expect(response.status).toBe(scenario.status);
    expect(recheck.mock.calls).toEqual([[workspaceId]]);
    expect(errors).toHaveBeenCalledOnce();
  });
});

test("短期のトークンの応答は、キャッシュさせない", async () => {
  const key = "POST /api/me/drive-connection/access-token";
  const response = await call(key, await cases[key]!(), { cookie });
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("viewerでも閲覧のルートは使え、招待の一覧だけは403", async () => {
  const { taskPath } = await taskWithComment();
  await db
    .update(memberships)
    .set({ role: "viewer" })
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)));
  const params = { ...taskPath, projectId };
  const read = (key: string) =>
    call(key, { params, status: 200, verify: () => {} }, { cookie }).then((r) => r.status);
  const reads = Object.keys(cases).filter((key) => key.startsWith("GET /api/workspaces/"));
  for (const key of reads) {
    expect(await read(key), key).toBe(key.endsWith("/invitations") ? 403 : 200);
  }
});
