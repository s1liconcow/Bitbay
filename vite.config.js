import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  appType: "custom",
  plugins: [cloudflare()],
  publicDir: "public",
});
