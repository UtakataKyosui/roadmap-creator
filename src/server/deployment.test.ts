import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vite-plus/test";
import { relayConfig } from "../../scripts/deployment-config.mjs";

// env.tsで宣言したサーバー値（VITE_以外）。Voidの配備はこれらがWorkerのvarsにあると中止する。
const serverKeys = [
  ...readFileSync(new URL("../../env.ts", import.meta.url), "utf8").matchAll(/^ {2}([A-Z_]+):/gm),
].map((match) => match[1]!);

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

// 設定とlockの片方だけを変えると、配備の前の確認で止まるか、中継のないWorkerができる。
test.each(["", "deploy/prod/"])("%s の設定とlockに、中継の設定が揃っている", async (directory) => {
  const config = (await import(new URL(`${directory}void.config.ts`, root).href)).default;
  const lock = JSON.parse(read(`${directory}void.lock.json`));
  for (const each of [config.cloudflare, lock.source, lock.resolved, JSON.parse(lock.text)]) {
    expect(each).toMatchObject(relayConfig);
  }
  expect(read(relayConfig.main)).toContain("export class WorkspaceRelay extends DurableObject");
});

const script = fileURLToPath(new URL("../../scripts/prepare-deployment.mjs", import.meta.url));

describe("CDの配備前確認", () => {
  const run = (
    overrides: Record<string, string>,
    prodWorker = "prod",
    prodDb = "prod-db",
    otherEnvironment = false,
    reviewedExtra: {
      email?: { from: string };
      vars?: object;
      workerVars?: object;
      config?: object;
    } = {},
    lockExtra: object = {},
  ) => {
    const cwd = mkdtempSync(join(tmpdir(), "roadmap-deploy-"));
    try {
      mkdirSync(join(cwd, "deploy/prod"), { recursive: true });
      writeFileSync(join(cwd, "void.config.ts"), "original");
      writeFileSync(
        join(cwd, "void.lock.json"),
        JSON.stringify({
          resolved: {
            name: "legacy",
            account_id: "account",
            d1_databases: [{ database_id: "legacy-db", database_name: "legacy-db" }],
          },
        }),
      );
      const config = {
        name: prodWorker,
        account_id: "account",
        preview_urls: false,
        workers_dev: true,
        routes: [],
        ...reviewedExtra.config,
        d1_databases: [
          {
            binding: "DB",
            database_id: prodDb,
            database_name: prodDb,
            migrations_dir: "./db/migrations",
          },
        ],
      };
      writeFileSync(
        join(cwd, "deploy/prod/void.config.ts"),
        `export default ${JSON.stringify({
          cloudflare: { ...config, vars: reviewedExtra.vars },
          worker: { vars: reviewedExtra.workerVars },
          email: reviewedExtra.email,
        })}`,
      );
      writeFileSync(
        join(cwd, "deploy/prod/void.lock.json"),
        JSON.stringify({ resolved: { ...config, ...lockExtra } }),
      );
      if (otherEnvironment) {
        mkdirSync(join(cwd, "deploy/previews/pr-1"), { recursive: true });
        writeFileSync(
          join(cwd, "deploy/previews/pr-1/void.lock.json"),
          JSON.stringify({ resolved: { ...config, name: "other-worker" } }),
        );
      }
      execFileSync(process.execPath, [script], {
        cwd,
        stdio: "pipe",
        env: {
          ...process.env,
          DEPLOY_ENVIRONMENT: "prod",
          DEPLOYMENT_READY: "true",
          ACCESS_READY: "true",
          AUTH_READY: "true",
          APP_URL: `https://${prodWorker}.team.workers.dev`,
          CLOUDFLARE_WORKERS_SUBDOMAIN: "team",
          CLOUDFLARE_ACCOUNT_ID: "account",
          ...overrides,
        },
      });
      return readFileSync(join(cwd, "void.config.ts"), "utf8");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };

  test("Accessと環境設定が揃った専用Workerの設定だけを適用する", () => {
    expect(run({})).toContain('"name":"prod"');
  });
  test("Access未設定、認証未完了の本番、不正origin、共有Workerは配備を止める", () => {
    expect(() => run({ DEPLOY_ENVIRONMENT: "staging" })).toThrow();
    expect(() => run({ DEPLOY_ENVIRONMENT: "production" })).toThrow();
    expect(() => run({ ACCESS_READY: "false" })).toThrow();
    expect(() => run({ DEPLOYMENT_READY: "false" })).toThrow();
    expect(() => run({ AUTH_READY: "false" })).toThrow();
    expect(() => run({ APP_URL: "http://example.com" })).toThrow();
    expect(() => run({ APP_URL: "https://example.com/path" })).toThrow();
    expect(() => run({}, "legacy")).toThrow("separate Workers");
    expect(() => run({}, "prod", "legacy-db")).toThrow("separate D1");
    expect(() => run({}, "prod", "prod-db", true)).toThrow("separate D1");
    expect(() => run({ CLOUDFLARE_ACCOUNT_ID: "other" })).toThrow("Account does not match");
    expect(() => run({ APP_URL: "https://wrong.example.com" })).toThrow("APP_URL does not match");
  });

  test("APP_URLはレビュー済みWorkerのworkers.dev URLだけを認める", () => {
    expect(() => run({ CLOUDFLARE_WORKERS_SUBDOMAIN: "other" })).toThrow("APP_URL does not match");
    expect(() => run({ APP_URL: "https://other.team.workers.dev" })).toThrow(
      "APP_URL does not match",
    );
    for (const subdomain of ["", "team.evil", "Team"]) {
      expect(() => run({ CLOUDFLARE_WORKERS_SUBDOMAIN: subdomain })).toThrow(
        "Configure CLOUDFLARE_WORKERS_SUBDOMAIN",
      );
    }
    for (const config of [
      { workers_dev: false },
      { routes: ["app.example.com/*"] },
      { route: "app.example.com/*" },
    ]) {
      expect(() => run({}, "prod", "prod-db", false, { config }, config)).toThrow(
        "only from workers.dev",
      );
    }
  });

  test("env.tsのサーバー値はWorkerのvarsに置けない", () => {
    expect(serverKeys).toContain("API_ORIGIN");
    for (const key of serverKeys) {
      const vars = { [key]: "https://prod.team.workers.dev" };
      const message = `Remove ${key} from Worker vars`;
      expect(() => run({}, "prod", "prod-db", false, { vars }, { vars })).toThrow(message);
      expect(() => run({}, "prod", "prod-db", false, {}, { vars })).toThrow(message);
      expect(() => run({}, "prod", "prod-db", false, { workerVars: vars })).toThrow(message);
    }
  });

  test("email.fromとlockの差出人・send_emailが一致するときだけ配備する", () => {
    const from = "Roadmap <no-reply@mail.example.com>";
    const email = { from };
    const setup = { vars: { __VOID_EMAIL_FROM: from }, send_email: [{ name: "SEND_EMAIL" }] };
    const check = (reviewed: object, lock: object) => () =>
      run({}, "prod", "prod-db", false, reviewed, lock);

    expect(check({ email }, setup)).not.toThrow();
    // setup後のlockを記録していない、差出人が違う、email.fromを消した。
    expect(check({ email }, {})).toThrow();
    expect(check({ email: { from: "other@mail.example.com" } }, setup)).toThrow();
    expect(check({}, setup)).toThrow();
    expect(check({ email }, { ...setup, send_email: [{ name: "OTHER" }] })).toThrow();
    expect(check({ email }, { vars: setup.vars })).toThrow();
    // cloudflare.varsは配備時にlockより優先されるため、email.fromと違う値は拒否する。
    expect(
      check({ email, vars: { __VOID_EMAIL_FROM: "other@mail.example.com" } }, setup),
    ).toThrow();
  });
});
