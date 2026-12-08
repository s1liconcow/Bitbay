import { appServer } from "./server.mjs";
import { environment } from "./bindings.mjs";
import { chromium } from "playwright-core";
const cfg = process.env,
  env = environment(cfg);
if (cfg.PROCESS_ROLE === "work")
  env.BROWSER = {
    name: "Chromium",
    async quickAction(action, opts) {
      if (action !== "screenshot") throw Error("Unsupported browser action");
      const browser = await chromium.launch({
        executablePath: "/usr/bin/chromium",
        args: [
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--disable-background-networking",
        ],
      });
      try {
        const page = await browser.newPage({
          viewport: {
            width: opts.viewport.width,
            height: opts.viewport.height,
          },
          javaScriptEnabled: false,
          serviceWorkers: "block",
        });
        await page.route("**/*", (route) =>
          route.request().url().startsWith("data:")
            ? route.continue()
            : route.abort(),
        );
        await page.setContent(opts.html, { timeout: 15000 });
        const png = await page.screenshot({ type: "png", timeout: 15000 });
        return new Response(png, { headers: { "Content-Type": "image/png" } });
      } finally {
        await browser.close();
      }
    },
  };
appServer({ role: cfg.PROCESS_ROLE, env, liveURL: cfg.LIVE_URL }).listen(
  Number(cfg.PORT || 8080),
  "0.0.0.0",
);
