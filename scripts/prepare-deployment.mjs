import { copyFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  checkIsolation,
  httpsOrigin,
  identity,
  rejectPlaintextVars,
  withEmail,
} from "./deployment-config.mjs";

const target = process.env.DEPLOY_ENVIRONMENT;
if (target !== "prod") throw new Error("Unknown deployment environment");
if (process.env.DEPLOYMENT_READY !== "true" || process.env.ACCESS_READY !== "true") {
  throw new Error(
    "Configure isolated resources and Access before enabling deployment (docs/deployment.md)",
  );
}
if (process.env.AUTH_READY !== "true") {
  throw new Error("Production requires completed authentication and an approved release");
}
const origin = httpsOrigin(process.env.APP_URL ?? "");
// 環境ごとのレビュー済み設定・lockがない場合は配備せず終了する。
// リソースの初回作成や既存Workerの移行はCIの外で明示的に行う。
const root = `deploy/${target}`;
const lock = JSON.parse(await readFile(`${root}/void.lock.json`, "utf8"));
const config = identity(lock);
const { default: reviewed } = await import(pathToFileURL(resolve(root, "void.config.ts")).href);
rejectPlaintextVars(config.vars, reviewed.cloudflare?.vars, reviewed.worker?.vars);
const declared = identity({ resolved: withEmail(reviewed) });
if (!isDeepStrictEqual(declared, config)) {
  throw new Error("Reviewed config must match the lock");
}
if (config.account_id !== process.env.CLOUDFLARE_ACCOUNT_ID)
  throw new Error("Account does not match the reviewed lock");
// API_ORIGINはシークレットで読めないため、レビュー済みのWorker名からAPP_URLを照合する。
// シークレットの値そのものは配備後にcheck-deployment.mjsで確認する。
const subdomain = process.env.CLOUDFLARE_WORKERS_SUBDOMAIN;
if (!/^[a-z0-9-]+$/.test(subdomain ?? ""))
  throw new Error("Configure CLOUDFLARE_WORKERS_SUBDOMAIN (the workers.dev subdomain)");
if (config.workers_dev !== true || config.routes?.length !== 0 || config.route)
  throw new Error("Production is served only from workers.dev (workers_dev: true, routes: [])");
if (origin !== `https://${config.name}.${subdomain}.workers.dev`)
  throw new Error("APP_URL does not match the reviewed Worker on workers.dev");
await checkIsolation(config, root);
await copyFile(`${root}/void.config.ts`, "void.config.ts");
await copyFile(`${root}/void.lock.json`, "void.lock.json");
