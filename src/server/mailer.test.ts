import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { createEmailTestHarness } from "void/email/testing";
import { emailMailer, type InvitationMail } from "./mailer";

vi.mock("void/env", () => ({ env: { API_ORIGIN: "https://app.example.com" } }));

// cloudflare:emailはworkerdにしかない。voidはNodeがそのまま読み込むため、vi.mockではなくNodeの解決を差し替える。
const emailModule =
  "data:text/javascript,export class EmailMessage { constructor(from, to) { this.from = from; this.to = to } }";
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "cloudflare:email"
      ? { url: emailModule, shortCircuit: true }
      : nextResolve(specifier, context),
});

const mail: InvitationMail = {
  to: "other@example.com",
  workspaceName: "開発用",
  invitedByName: "開発ユーザー",
  invitePath: "/invitations/secret-token",
  expiryDays: 7,
};
const url = "https://app.example.com/invitations/secret-token";

let logs: ReturnType<typeof vi.spyOn>[];
const logged = () => JSON.stringify(logs.flatMap((spy) => spy.mock.calls));

beforeEach(() => {
  logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const capture = async (overrides: Partial<InvitationMail> = {}) => {
  const inbox = createEmailTestHarness();
  try {
    expect(await emailMailer.sendInvitation({ ...mail, ...overrides })).toBeUndefined();
    return inbox.messages[0]!;
  } finally {
    inbox.dispose();
  }
};

describe("招待メールの内容", () => {
  test("宛先・件名と、text・htmlの両方の本文", async () => {
    const message = await capture();
    expect(message.to).toEqual([{ email: mail.to }]);
    expect(message.subject).toBe("開発ユーザーさんから「開発用」への招待");
    for (const body of [message.text, message.html]) {
      expect(body).toContain(url);
      expect(body).toContain("開発ユーザーさんが");
      expect(body).toContain("「開発用」");
      expect(body).toContain("有効期限は7日間");
      expect(body).toContain(`宛先（${mail.to}）のGoogleアカウントでログイン`);
      expect(body).toContain("心当たりがない場合は、このメールを無視");
    }
    expect(message.html).toContain(`href="${url}"`);
    expect(logged()).not.toContain("secret-token");
  });

  test("利用者が入力した名前は、HTMLではエスケープする", async () => {
    const message = await capture({
      workspaceName: `<img src=x onerror="a()">`,
      invitedByName: "A & 'B'",
    });
    expect(message.html).not.toContain("<img");
    expect(message.html).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;");
    expect(message.html).toContain("A &amp; &#39;B&#39;");
  });

  test("改行や制御文字を含む名前でも送れて、行を偽装できない", async () => {
    const message = await capture({
      workspaceName: "a\r\nBcc: x@example.com\u0000\u2028b",
      invitedByName: "\n",
    });
    expect(message.subject).toBe("メンバーさんから「a Bcc: x@example.com b」への招待");
    expect(message.text).not.toContain("\nBcc:");
  });
});

describe("Cloudflareのバインディング", () => {
  // Workerのenvの代わり。voidはglobalThis.__env__も読む。
  const bind = (send: (message: unknown) => Promise<unknown>) => {
    vi.stubEnv("DEV", false);
    vi.stubGlobal("__env__", {
      SEND_EMAIL: { send },
      __VOID_EMAIL_FROM: "Roadmap <no-reply@mail.example.com>",
    });
  };

  test("本番はemail.fromを差出人にして送る", async () => {
    const send = vi.fn(async () => ({ messageId: "id" }));
    bind(send);
    expect(await emailMailer.sendInvitation(mail)).toBeUndefined();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ from: "no-reply@mail.example.com", to: mail.to }),
    );
  });

  test("拒否されたら未送信を返し、codeとmessage以外をログに出さない", async () => {
    bind(async () => {
      throw Object.assign(new Error(`rejected ${mail.to} ${url}`), {
        code: "E_SENDER_NOT_VERIFIED",
      });
    });
    expect(await emailMailer.sendInvitation(mail)).toBe(false);
    expect(logged()).toContain("INVALID_FROM");
    expect(logged()).toContain("rejected");
    expect(logged()).not.toContain("secret-token");
    expect(logged()).not.toContain(mail.to);
  });

  test("バインディングも差出人もなければ、例外にせず未送信を返す", async () => {
    vi.stubEnv("DEV", false);
    expect(await emailMailer.sendInvitation(mail)).toBe(false);
    expect(logged()).toContain("BINDING_MISSING");
    expect(logged()).not.toContain("secret-token");
    expect(logged()).not.toContain(mail.to);
  });
});
