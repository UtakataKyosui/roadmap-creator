import { beforeEach, expect, test, vi } from "vite-plus/test";
import { devFixtures } from "../../db/dev-fixtures";
import {
  MAILS_PER_RECIPIENT,
  MAILS_PER_SENDER,
  reserveInvitationMail,
} from "./invitation-mail-limit";
import { acceptInvitation, createInvitation, resendInvitation } from "./invitations";
import { createTestDb, otherUserId, seedTestDb } from "./testing/test-db";
import { createWorkspace, deleteWorkspace } from "./workspaces";

const { userId, workspaceId } = devFixtures;
const now = new Date("2026-06-10T00:00:00.000Z");
const nextDay = new Date("2026-06-11T00:00:00.000Z");

let db: ReturnType<typeof createTestDb>["db"];
let sqlite: ReturnType<typeof createTestDb>["sqlite"];

beforeEach(() => {
  ({ db, sqlite } = createTestDb());
  seedTestDb(sqlite);
});

const reserveMany = (count: number, email: (index: number) => string) =>
  Promise.all(
    Array.from({ length: count }, (_, index) =>
      reserveInvitationMail(db, userId, email(index), now),
    ),
  );

const accepted = (results: boolean[]) => results.filter(Boolean).length;

test("同じ宛先へは上限まで送れ、別の宛先と別の送信者には影響しない", async () => {
  const results = await reserveMany(MAILS_PER_RECIPIENT + 3, () => "a@example.com");
  expect(accepted(results)).toBe(MAILS_PER_RECIPIENT);
  expect(await reserveInvitationMail(db, userId, "b@example.com", now)).toBe(true);
  expect(await reserveInvitationMail(db, otherUserId, "a@example.com", now)).toBe(true);
});

test("Gmailの別名は同じ宛先として数え、ほかの事業者では別の宛先として数える", async () => {
  const gmail = ["ab@gmail.com", "a.b@gmail.com", "ab+1@gmail.com", "A.B+2@googlemail.com"];
  for (const email of [...gmail, "ab@gmail.com"])
    expect(await reserveInvitationMail(db, userId, email, now)).toBe(true);
  expect(await reserveInvitationMail(db, userId, "a.b+3@gmail.com", now)).toBe(false);

  await reserveMany(MAILS_PER_RECIPIENT, () => "ab@example.com");
  expect(await reserveInvitationMail(db, userId, "ab+1@example.com", now)).toBe(true);
});

test("宛先を変えても、1人が送れる総数を超えない", async () => {
  const results = await reserveMany(MAILS_PER_SENDER + 5, (index) => `u${index}@example.com`);
  expect(accepted(results)).toBe(MAILS_PER_SENDER);
});

test("24時間を過ぎた分は数えず、記録も残さない", async () => {
  await reserveMany(MAILS_PER_SENDER, (index) => `u${index}@example.com`);
  expect(await reserveInvitationMail(db, userId, "a@example.com", nextDay)).toBe(true);
  expect(sqlite.prepare("SELECT count(*) AS n FROM invitation_mails").get()).toEqual({ n: 1 });
});

test("ほかの人の送信でも、24時間を過ぎた宛先の記録を消す", async () => {
  await reserveInvitationMail(db, userId, "old@example.com", now);
  await reserveInvitationMail(db, otherUserId, "new@example.com", nextDay);
  expect(sqlite.prepare("SELECT email FROM invitation_mails").all()).toEqual([
    { email: "new@example.com" },
  ]);
});

test("再送が上限に達しても招待は有効なまま、メールだけを送らない", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const sendInvitation = vi.fn(async () => {});
  const deps = { mailer: { sendInvitation }, now };
  const email = "other@example.com";
  const { invitation } = await createInvitation(db, userId, workspaceId, { email }, deps);
  const sent: boolean[] = [];
  let inviteUrl = "";
  for (let i = 0; i < MAILS_PER_RECIPIENT; i++) {
    const resent = await resendInvitation(db, userId, workspaceId, invitation.id, deps);
    expect(resent.invitation.status).toBe("pending");
    sent.push(resent.emailSent);
    inviteUrl = resent.inviteUrl;
  }
  expect(sent).toEqual([...Array(MAILS_PER_RECIPIENT - 1).fill(true), false]);
  expect(sendInvitation).toHaveBeenCalledTimes(MAILS_PER_RECIPIENT);
  expect(JSON.stringify(warn.mock.calls)).not.toContain(email);
  // メールを送らなかった最後の再送のURLでも参加できる。
  const token = inviteUrl.split("/").at(-1)!;
  expect(await acceptInvitation(db, otherUserId, token, { now })).toMatchObject({ workspaceId });
  warn.mockRestore();
});

test("ワークスペースを作り直しても、送った数は戻らない", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const sendInvitation = vi.fn(async () => {});
  for (let i = 0; i < MAILS_PER_RECIPIENT + 2; i++) {
    const workspace = await createWorkspace(db, userId, { name: "使い捨て" });
    await createInvitation(
      db,
      userId,
      workspace.id,
      { email: "victim@example.com" },
      { mailer: { sendInvitation }, now },
    );
    await deleteWorkspace(db, userId, workspace.id);
  }
  expect(sendInvitation).toHaveBeenCalledTimes(MAILS_PER_RECIPIENT);
  warn.mockRestore();
});
