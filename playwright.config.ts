import { defineConfig } from "@playwright/test";

const production = process.env.PLAYWRIGHT_PRODUCTION === "1";
const baseURL = production ? "http://127.0.0.1:5187/Blitz-scanner/" : "http://127.0.0.1:5187/";

export default defineConfig({
  testDir: "./tests",
  timeout: 45_000,
  use: {
    baseURL,
    browserName: "chromium",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {},
    viewport: { width: 390, height: 844 },
  },
  webServer: {
    command: production
      ? "npm run preview -- --host 127.0.0.1 --port 5187 --strictPort --bypass-lock --base=/Blitz-scanner/"
      : "npm run dev -- --host 127.0.0.1 --port 5187 --strictPort --bypass-lock",
    url: production ? baseURL : "http://127.0.0.1:5187/",
    reuseExistingServer: false,
  },
});
