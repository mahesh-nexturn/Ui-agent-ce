// Runs after `npm install` (and via `npm run setup-browser`): downloads the Chromium browser that the
// agents use to capture websites and check the apps they build. Never fails the install: if the download
// is blocked (offline, company proxy), ui-agent uses the installed Edge (Windows) or Chrome instead.
// Skip with:  set UI_AGENT_SKIP_BROWSER_DOWNLOAD=1
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const marker = path.join(root, ".browser-ready");
const cli = path.join(root, "node_modules", "playwright", "cli.js");

if (process.env.UI_AGENT_SKIP_BROWSER_DOWNLOAD) {
  console.log("ui-agent: skipping the browser download (UI_AGENT_SKIP_BROWSER_DOWNLOAD is set).");
  process.exit(0);
}
if (!fs.existsSync(cli)) {
  console.log("ui-agent: Playwright isn't installed yet; skipping the browser download.");
  process.exit(0);
}

console.log("ui-agent: downloading Chromium for website capture and checks (one time, about 150 MB)…");
const r = spawnSync(process.execPath, [cli, "install", "chromium"], { stdio: "inherit" });
if (r.status === 0) {
  fs.writeFileSync(marker, new Date().toISOString() + "\n");
  console.log("✔ ui-agent: Chromium is ready.");
} else {
  console.warn(
    "! ui-agent: couldn't download Chromium (offline, or blocked by a company proxy).\n" +
      "  That's OK: ui-agent will use your installed " + (process.platform === "win32" ? "Microsoft Edge" : "Google Chrome") + " instead.\n" +
      "  To try again later: npm run setup-browser",
  );
}
process.exit(0); // never fail npm install
