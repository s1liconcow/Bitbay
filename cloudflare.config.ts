import { bindings, defineConfig } from "cf/config";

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
      BITBAY_USERS: bindings.secret(),
    },
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true, headSamplingRate: 0.01 },
    },
  },
});
