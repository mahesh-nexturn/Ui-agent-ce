// npm run doctor: checks this computer is ready, for each AI provider. Changes nothing.
import { loadEnv } from "./env.ts";
import { RUNNERS } from "./runners/index.ts";
import { tryRun } from "./runners/util.ts";
import { browserChoice } from "./runners/types.ts";

loadEnv();
let problems = 0;
const line = (ok: boolean, label: string, fix: string, required = true) => {
  console.log(`${ok ? "✔" : required ? "✖" : "!"} ${label}`);
  if (!ok) console.log(`    → ${fix}`);
  if (!ok && required) problems++;
};

console.log("== Basics ==");
const [major, minor] = process.versions.node.split(".").map(Number);
line(major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19),
  `Node.js ${process.versions.node}`, "Install Node.js LTS (20.19+ or 22.12+) from https://nodejs.org");
line(tryRun("npm -v") !== null, "npm",
  "Reinstall Node.js. On Windows, if scripts are blocked: Set-ExecutionPolicy -Scope CurrentUser RemoteSigned");
const gitV = tryRun("git --version");
line(gitV !== null, gitV ?? "Git", "Install Git from https://git-scm.com");
line(!!tryRun("git config --global user.name") && !!tryRun("git config --global user.email"), "Git name and email set",
  'git config --global user.name "Your Name"  and  git config --global user.email "you@company.com"');
const browser = browserChoice();
line(browser === "chromium" || !!process.env.UI_AGENT_BROWSER,
  `Browser for website capture and checks: ${browser === "chromium" ? "Chromium (downloaded)" : browser}`,
  `Using your installed ${browser === "msedge" ? "Microsoft Edge" : "Google Chrome"}; fine for most cases. ` +
    "To download Chromium instead: npm run setup-browser", false);

console.log("\n== AI providers (you need at least one ready) ==");
let readyCount = 0;
for (const r of RUNNERS) {
  const a = await r.availability();
  if (!r.implemented) { console.log(`- ${r.label}: ${a.detail}`); continue; }
  console.log(`${a.ready ? "✔" : "✖"} ${r.label}: ${a.detail}`);
  if (a.ready) readyCount++;
  for (const c of await r.checks()) if (!c.ok) console.log(`    ${c.required ? "→" : "(optional) →"} ${c.label}: ${c.fix}`);
}
if (!readyCount) { console.log("✖ No AI provider is ready. Set up at least one (README step 2)."); problems++; }

console.log(problems ? `\n${problems} problem(s) to fix before running.`
  : '\nReady. Run: npm run agent -- "<design source>" "<project folder>"');
process.exit(problems ? 1 : 0);
