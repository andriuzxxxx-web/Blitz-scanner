import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import packageJson from "./package.json" with { type: "json" };

declare const process: { env: Record<string, string | undefined> };

const revision = process.env.GITHUB_SHA?.slice(0, 8) ?? "local";

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(`${packageJson.version}+${revision}`) },
  worker: { format: "iife" },
  build: { target: "es2022" },
});
