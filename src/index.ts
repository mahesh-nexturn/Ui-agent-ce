// ui-agent v2: design source in, verified React app out, using the AI you choose.
// Usage: npm run agent -- "<figma link | website URL | screenshots folder>" "<project folder>"
//        [--provider claude|codex|copilot|gemini] [--budget 50] [--max-turns 150] [--manual-git | --auto-git] [--retry-blocked] [--choose-models]
import fs from "node:fs";
import path from "node:path";
import { loadEnv, toolRoot } from "./env.ts";
import { closePrompts, detectSource, loadOrCreateConfig, prepareGit, resolveEfforts, resolveModels, scaffoldIfEmpty } from "./preflight.ts";
import { runPipeline } from "./pipeline.ts";

loadEnv(); // optional ui-agent/.env; setx values take priority

const args = process.argv.slice(2);
const value = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const VALUE_FLAGS = ["--provider", "--budget", "--max-turns"]; // flags followed by a value
const positional = args.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const [input, projectArg, strayNumber] = positional;
// npm swallows an unknown `--max-turns N` and passes only N, so also accept UI_AGENT_MAX_TURNS or a bare number
const maxTurns = () => {
  const n = Number(value("max-turns") ?? process.env.UI_AGENT_MAX_TURNS ?? strayNumber ?? 150);
  return Number.isFinite(n) && n > 0 ? n : 150;
};
if (!input || !projectArg) {
  console.log(
    'Usage: npm run agent -- "<figma link | website URL | screenshots folder>" "<project folder>" ' +
      "[--provider claude|codex|copilot|gemini] [--budget 50] [--max-turns 150] [--manual-git | --auto-git] [--retry-blocked] [--choose-models]\nCheck your setup first: npm run doctor",
  );
  process.exit(1);
}

// ---- Preflight: every question is asked here, once ----
const projectDir = path.resolve(projectArg);
fs.mkdirSync(projectDir, { recursive: true });
const source = await detectSource(input, projectDir);
scaffoldIfEmpty(projectDir);
const { config, runner } = await loadOrCreateConfig(
  projectDir, Number(value("budget") ?? 50), value("provider"), args.includes("--choose-models"),
);
if (value("budget")) config.budgetUsd = Number(value("budget"));
const gitFlag = args.includes("--manual-git") ? "manual" : args.includes("--auto-git") ? "auto" : undefined;
if (gitFlag && gitFlag !== config.gitMode) {
  config.gitMode = gitFlag; // remember the choice for this project
  const cfgFile = path.join(projectDir, "ui-agent.config.json");
  fs.writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgFile, "utf8")), gitMode: gitFlag }, null, 2) + "\n");
}
config.gitMode ??= "auto"; // configs from before this option
const branch = prepareGit(projectDir, config.gitMode);
closePrompts(); // all questions done; the agents run unattended from here
const models = resolveModels(config, runner);
const efforts = resolveEfforts(config, runner);

const logFile = path.join(toolRoot, "runs", `${path.basename(projectDir)}-${Date.now()}.log`);
fs.mkdirSync(path.dirname(logFile), { recursive: true });

console.log(`\n▶ AI: ${runner.label}`);
console.log(`  Models: ${Object.entries(models).map(([r, m]) => `${r}=${m ?? "default"}${efforts[r as keyof typeof efforts] ? ` (effort ${efforts[r as keyof typeof efforts]})` : ""}`).join(", ")}`);
console.log("  (To change models later: add --choose-models)");
console.log(`  Git: ${config.gitMode === "manual" ? "manual (you commit)" : "auto (agent commits)"} · Branch: ${branch} · Budget: $${config.budgetUsd} (applies when cost is known: Claude, or prices in the config) · Log: ${logFile}`);

// ---- Run ----
await runPipeline({
  projectDir, toolRoot, source, config, runner, models, efforts,
  maxTurns: maxTurns(), // per step
  logFile,
  retryBlocked: args.includes("--retry-blocked"),
});
