import { bindings, defineConfig } from "cf/config";

const sender = "access@notify.bitbay.challoner.dev";

export default defineConfig({
  worker: {
    name: "bitbay",
    entrypoint: "./src/worker.js",
    compatibilityDate: "2026-11-30",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    previewUrls: false,
    assets: { htmlHandling: "none", runWorkerFirst: true },
    env: {
      ASSETS: bindings.assets(),
      BITBAY_BUCKET: bindings.r2({ name: "bitbay-production" }),
      BITBAY_ORIGIN: bindings.text("https://bitbay.dchalloner.workers.dev"),
      BITBAY_OWNER: bindings.secret(),
      BITBAY_AUTH_SECRET: bindings.secret(),
      BITBAY_EMAIL_FROM: bindings.text(sender),
      EMAIL: bindings.sendEmail({ allowedSenderAddresses: [sender] }),
    },
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true, headSamplingRate: 0.01 },
    },
  },
});
