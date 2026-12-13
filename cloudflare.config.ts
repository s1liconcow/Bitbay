import { bindings, defineConfig, exports, triggers } from "cf/config";
const workerName = process.env.BITBAY_WORKER || "bitbay";
const origin =
  process.env.BITBAY_ORIGIN || "https://bitbay.dchalloner.workers.dev";
const bucket = process.env.BITBAY_BUCKET || "bitbay-production";
const queue = process.env.BITBAY_QUEUE || workerName + "-channel-work";
const sender =
  process.env.BITBAY_EMAIL_FROM || "access@notify.bitbay.challoner.dev";
const mailSender = process.env.BITBAY_MAIL_SENDER ||
  (workerName === "bitbay" && !process.env.BITBAY_EMAIL_FROM
    ? "workspace@notify.bitbay.challoner.dev" : "");
export default defineConfig({
  worker: {
    name: workerName,
    entrypoint: "./server/cloud-worker.js",
    compatibilityDate: "2026-12-07",
    // OAuth exchanges must reject redirects before forwarding credentials.
    compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    workersDev: true,
    previewUrls: false,
    assets: { htmlHandling: "none", runWorkerFirst: true },
    exports: { WorkspaceLive: exports.durableObject({ storage: "sqlite" }) },
    triggers: [
      triggers.queue({
        name: queue,
        maxBatchSize: 1,
        maxBatchTimeout: 1,
        maxRetries: 20,
        retryDelay: 3,
      }),
    ],
    env: {
      AI: bindings.ai(),
      BROWSER: bindings.browser(),
      WORK: bindings.queue({ name: queue }),
      LIVE: bindings.durableObject({
        worker: workerName,
        exportName: "WorkspaceLive",
      }),
      CHIEF_LIMIT: bindings.rateLimit({
        namespace: "2488791",
        simple: { limit: 12, period: 60 },
      }),
      ASSETS: bindings.assets(),
      GIT: bindings.r2({ name: bucket }),
      ORIGIN: bindings.text(origin),
      SENDER: bindings.text(sender),
      ...(mailSender ? {
        MAIL_SENDER: bindings.text(mailSender),
        ...(process.env.BITBAY_MAILBOXES
          ? { MAILBOXES: bindings.text(process.env.BITBAY_MAILBOXES) }
          : {}),
      } : {}),
      ...(process.env.BITBAY_ALIAS_ORIGIN
        ? { ALIAS_ORIGIN: bindings.text(process.env.BITBAY_ALIAS_ORIGIN) }
        : {}),
      ...(workerName === "relaydeck"
        ? { AUTH_SECRET: bindings.secret() }
        : { BITBAY_AUTH_SECRET: bindings.secret() }),
      ...(process.env.GITHUB_CLIENT_ID
        ? {
            GITHUB_CLIENT_ID: bindings.text(process.env.GITHUB_CLIENT_ID),
            GITHUB_CLIENT_SECRET: bindings.secret(),
          }
        : {}),
      ...(process.env.BITBAY_OBJGIT_URL
        ? {
            OBJGIT_URL: bindings.text(process.env.BITBAY_OBJGIT_URL),
            OBJGIT_TOKEN: bindings.secret(),
            ...(process.env.BITBAY_OBJGIT_WORKSPACE
              ? { OBJGIT_WORKSPACE: bindings.text(process.env.BITBAY_OBJGIT_WORKSPACE) }
              : {}),
          }
        : {}),
      ...(process.env.BITBAY_TRACE_URL
        ? {
            TRACE_URL: bindings.text(process.env.BITBAY_TRACE_URL),
            TRACE_TOKEN: bindings.secret(),
            ...(process.env.BITBAY_TRACE_WORKSPACE
              ? {
                  TRACE_WORKSPACE: bindings.text(
                    process.env.BITBAY_TRACE_WORKSPACE,
                  ),
                }
              : {}),
          }
        : {}),
      EMAIL: bindings.sendEmail({ allowedSenderAddresses: mailSender ? [sender, mailSender] : [sender] }),
    },
    observability: {
      enabled: true,
      headSamplingRate: 0.01,
      redactQueryString: true,
      logs: { enabled: true, headSamplingRate: 0.01, invocationLogs: false },
      traces: { enabled: true, headSamplingRate: 0.01 },
    },
  },
});
