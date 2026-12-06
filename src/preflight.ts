// Preflight: asks every question ONCE, before any AI work starts.
// After this, the agents run without asking anything.
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import readline from "node:readline/promises";
import { RUNNERS, getRunner } from "./runners/index.ts";
import type { ProviderId, Role, Runner } from "./runners/types.ts";

export type Source =
  | { kind: "figma"; url: string; access: "official" | "token" | "desktop" | "screenshots-fallback"; publishedSiteUrl?: string; token?: string }
  | { kind: "site"; url: string }
  | { kind: "screenshots"; folder: string };

export type Config = {
  provider: ProviderId;            // which AI builds the app
  stack: "react-vite";
  designSystem: string;           // "cecomponent" | "@mui/material" | "none" | any npm package
  appType: "admin" | "marketing" | "other";
  state: "none" | "redux-toolkit";
  styling: "scss-modules";
  data: "mock";
  viewports: number[];
  budgetUsd: number;              // applies to providers that report cost (Claude)
  // "auto": the pipeline creates a ui-agent/* branch and commits each section.
  // "manual": no branch, no commits; you review and commit yourself.
  gitMode?: "auto" | "manual";
  // Models per provider and role. "default" = that provider's default model.
  models?: Partial<Record<ProviderId, Partial<Record<Role, string>>>>;
  // Reasoning effort per provider and role (providers that support it). "default" = runner's recommendation.
  efforts?: Partial<Record<ProviderId, Partial<Record<Role, string>>>>;
  // Optional prices (USD per 1 million tokens) to estimate cost for AIs that don't report it.
  // Keys are model names as they appear in PROGRESS.md. Copy prices from the provider's pricing page.
  pricing?: Record<string, { input: number; cachedInput?: number; cacheWrite?: number; output: number }>;
};

// Which model each role uses: config overrides first, then the runner's defaults.
export function resolveModels(config: Config, runner: Runner): Record<Role, string | undefined> {
  const roles: Role[] = ["screen-mapper", "ui-builder", "ui-verifier", "reporter"];
  const chosen = { ...runner.defaultModels, ...(config.models?.[runner.id] ?? {}) };
  return Object.fromEntries(
    roles.map((r) => [r, !chosen[r] || chosen[r] === "default" ? undefined : chosen[r]]),
  ) as Record<Role, string | undefined>;
}

const ROLES: Role[] = ["screen-mapper", "ui-builder", "ui-verifier", "reporter"];
const ROLE_LABEL: Record<Role, string> = {
  "screen-mapper": "Mapping the design (screen-mapper)",
  "ui-builder": "Writing the code (ui-builder)",
  "ui-verifier": "Checking the result (ui-verifier)",
  reporter: "Writing the report (reporter)",
};

// Which effort each role uses: config overrides first, then the runner's recommendation.
export function resolveEfforts(config: Config, runner: Runner): Record<Role, string | undefined> {
  if (!runner.efforts.length) return Object.fromEntries(ROLES.map((r) => [r, undefined])) as Record<Role, undefined>;
  const chosen = { ...runner.defaultEfforts, ...(config.efforts?.[runner.id] ?? {}) };
  return Object.fromEntries(
    ROLES.map((r) => [r, !chosen[r] || chosen[r] === "default" ? undefined : chosen[r]]),
  ) as Record<Role, string | undefined>;
}

// Asks which model (and effort) each step should use, for the chosen AI.
export async function chooseModels(
  runner: Runner, skip: Role[] = [], // roles whose work is already done (e.g. the map, when resuming)
): Promise<{ models: Partial<Record<Role, string>>; efforts: Partial<Record<Role, string>> }> {
  if (skip.length) console.log(`  (Skipping ${skip.join(", ")}: already done in an earlier run.)`);
  const recModel = (r: Role) => runner.defaultModels[r] ?? "default";
  const recEffort = (r: Role) => runner.defaultEfforts[r];
  const summary = ROLES.map((r) => `${r}=${recModel(r)}${runner.efforts.length && recEffort(r) ? `/${recEffort(r)}` : ""}`).join(", ");

  const mode = await choose(`Models for ${runner.label}: how should each step run?`, [
    `Recommended (${summary})`,
    runner.efforts.length ? "The same model and effort for every step" : "The same model for every step",
    "Choose for each step",
  ], 0);
  if (mode === 0) return { models: { ...runner.defaultModels }, efforts: { ...runner.defaultEfforts } };

  console.log("… Loading the model list");
  const options = await runner.listModels();
  if (!options.length) console.log(`  (${runner.label} doesn't provide a model list here: choose the default, or type a model name.)`);

  const pickModel = async (title: string, recommended: string): Promise<string> => {
    const items = ["default", ...options.map((o) => o.id), "__other__"];
    const labels = [
      `Default (${runner.label.split(" (")[0]}'s own default model)`,
      ...options.map((o) => `${o.label && o.label !== o.id ? `${o.label} [${o.id}]` : o.id}${o.description ? ` — ${o.description}` : ""}`),
      "Other: type a model name",
    ];
    const def = Math.max(0, items.indexOf(recommended));
    const i = await choose(title, labels, def);
    if (items[i] !== "__other__") return items[i];
    return (await ask("Model name (exactly as the provider lists it):")) || "default";
  };

  const pickEffort = async (title: string, model: string, recommended?: string): Promise<string | undefined> => {
    if (!runner.efforts.length) return undefined;
    const opt = options.find((o) => o.id === model);
    // For "default" or a typed name, offer only levels every listed model supports (safe for any of them).
    const known = options.filter((o) => o.efforts?.length).map((o) => o.efforts!);
    const common = known.length ? runner.efforts.filter((l) => known.every((k) => k.includes(l))) : [];
    const levels = opt?.efforts?.length ? opt.efforts : common.length ? common : runner.efforts;
    const rec = recommended && levels.includes(recommended) ? recommended : opt?.defaultEffort ?? levels[Math.floor(levels.length / 2)];
    const i = await choose(title, levels.map((l) => (l === rec ? `${l}` : l)), Math.max(0, levels.indexOf(rec)));
    return levels[i];
  };

  const models: Partial<Record<Role, string>> = {};
  const efforts: Partial<Record<Role, string>> = {};
  if (mode === 1) {
    const m = await pickModel("Which model for every step?", recModel("ui-builder"));
    const e = await pickEffort("Which effort for every step? (higher = better results, more time and tokens)", m, recEffort("ui-builder"));
    for (const r of ROLES) { models[r] = m; if (e) efforts[r] = e; }
  } else {
    for (const r of ROLES) {
      if (skip.includes(r)) continue;
      models[r] = await pickModel(`${ROLE_LABEL[r]}: which model?`, recModel(r));
      const e = await pickEffort(`${ROLE_LABEL[r]}: which effort?`, models[r]!, recEffort(r));
      if (e) efforts[r] = e;
    }
  }
  return { models, efforts };
}

// Asks which AI to use, showing what is ready on this computer.
export async function chooseProvider(current?: string): Promise<Runner> {
  const states = await Promise.all(RUNNERS.map((r) => r.availability()));
  const lines = RUNNERS.map((r, i) => `${r.label.padEnd(32)} ${states[i].ready ? "✔" : "✖"} ${states[i].detail}`);
  const firstReady = Math.max(0, states.findIndex((s) => s.ready));
  const def = current ? Math.max(0, RUNNERS.findIndex((r) => r.id === current)) : firstReady;
  for (;;) {
    const i = await choose("Which AI should build this app?", lines, def);
    const r = RUNNERS[i];
    if (!r.implemented) { console.log(`✖ ${r.label} isn't available in this version yet. Choose another.`); continue; }
    if (!states[i].ready) { console.log(`✖ ${r.label}: ${states[i].detail}. Fix that (npm run doctor) or choose another.`); continue; }
    return r;
  }
}

const CONFIG_FILE = "ui-agent.config.json";
// One shared input reader for all setup questions (closed by closePrompts() when setup is done).
let reader: readline.Interface | undefined;
const rl = () => (reader ??= readline.createInterface({ input: process.stdin, output: process.stdout }));
export function closePrompts(): void {
  reader?.close();
  reader = undefined;
}

async function choose(q: string, options: string[], def = 0): Promise<number> {
  const r = rl();
  const text = `${q}\n${options.map((o, i) => `  ${i + 1}) ${o}${i === def ? "  (default)" : ""}`).join("\n")}\n> `;
  const a = (await r.question(text)).trim();
  const n = Number(a) - 1;
  return Number.isInteger(n) && n >= 0 && n < options.length ? n : def;
}

async function ask(q: string, def = ""): Promise<string> {
  const r = rl();
  const a = (await r.question(`${q}${def ? ` (default: ${def})` : ""}\n> `)).trim();
  return a || def;
}

function git(cwd: string, cmd: string): string {
  return execSync(`git ${cmd}`, { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

// 1. What kind of design source is this, and can we access it?
export async function detectSource(input: string, projectDir?: string): Promise<Source> {
  if (/figma\.com\/(design|proto|file|site)\//i.test(input)) {
    // Design already mapped and cached in an earlier run: the remaining steps never call Figma.
    if (projectDir && figmaDone(projectDir)) {
      console.log("Figma: not needed (design already mapped and cached in design/).");
      return { kind: "figma", url: input, access: "official" };
    }
    const c = await choose("Figma link detected. How should the agent read it?", [
      "Official Figma MCP (recommended): reuses your Figma sign-in in Claude Code or Codex",
      process.env.FIGMA_TOKEN ? "Figma token (FIGMA_TOKEN is set)" : "Figma token: paste one now (used for this run only)",
      "Figma desktop app's MCP server (the app must be open, Dev or Full seat)",
      "No Figma access: use the published website instead (you'll give its URL)",
    ]);
    if (c === 0) return { kind: "figma", url: input, access: "official" };
    if (c === 1) {
      const token = process.env.FIGMA_TOKEN || (await ask("Paste the token:"));
      return { kind: "figma", url: input, access: "token", token };
    }
    if (c === 2) return { kind: "figma", url: input, access: "desktop" };
    const site = await ask("Published website URL (leave empty if none):");
    return { kind: "figma", url: input, access: "screenshots-fallback", publishedSiteUrl: site || undefined };
  }
  if (/^https?:\/\//i.test(input)) return { kind: "site", url: input };
  const folder = path.resolve(input);
  if (!fs.existsSync(folder)) throw new Error(`Not a URL and not an existing folder: ${input}`);
  return { kind: "screenshots", folder };
}

// True when the map and the design cache are both done (design/PROGRESS.json).
function figmaDone(projectDir: string): boolean {
  try {
    const prog = JSON.parse(fs.readFileSync(path.join(projectDir, "design", "PROGRESS.json"), "utf8"));
    return Boolean(prog.mapped && prog.cached);
  } catch {
    return false;
  }
}

// Steps already finished in an earlier run (from design/PROGRESS.json), so their model doesn't matter now.
function finishedRoles(projectDir: string): Role[] {
  try {
    const prog = JSON.parse(fs.readFileSync(path.join(projectDir, "design", "PROGRESS.json"), "utf8"));
    return prog.mapped ? ["screen-mapper"] : [];
  } catch {
    return [];
  }
}

// 2. Project choices, saved to ui-agent.config.json so later runs don't ask again.
export async function loadOrCreateConfig(
  projectDir: string, defaultBudget: number, providerFlag?: string, askModels = false,
): Promise<{ config: Config; runner: Runner }> {
  const file = path.join(projectDir, CONFIG_FILE);
  if (fs.existsSync(file)) {
    const config = JSON.parse(fs.readFileSync(file, "utf8")) as Config;
    // v1 configs had no provider and a flat models map
    if (!config.provider) {
      const flat = config.models as unknown as Record<string, string> | undefined;
      config.models = flat && "ui-builder" in flat ? { claude: flat as Partial<Record<Role, string>> } : config.models;
    }
    let runner = getRunner(providerFlag ?? config.provider ?? "");
    if (!runner?.implemented || !(await runner.availability()).ready) runner = await chooseProvider(config.provider);
    const providerChanged = runner.id !== config.provider;
    config.provider = runner.id;
    if (askModels || providerChanged || config.models?.[runner.id] === undefined) {
      const chosen = await chooseModels(runner, finishedRoles(projectDir));
      config.models = { ...(config.models ?? {}), [runner.id]: { ...(config.models?.[runner.id] ?? {}), ...chosen.models } };
      config.efforts = { ...(config.efforts ?? {}), [runner.id]: { ...(config.efforts?.[runner.id] ?? {}), ...chosen.efforts } };
    }
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
    console.log(`✔ Using existing ${CONFIG_FILE} (AI: ${runner.label})`);
    return { config, runner };
  }

  const flagged = providerFlag ? getRunner(providerFlag) : undefined;
  const runner = flagged?.implemented && (await flagged.availability()).ready ? flagged : await chooseProvider(providerFlag);
  const chosen = await chooseModels(runner);

  // Detect the design system from an existing package.json
  let detected = "";
  const pkgFile = path.join(projectDir, "package.json");
  if (fs.existsSync(pkgFile)) {
    const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    detected = ["cecomponent", "@mui/material", "antd", "@chakra-ui/react"].find((d) => d in deps) ?? "";
  }

  let designSystem = detected;
  if (detected) {
    console.log(`✔ Detected design system: ${detected}`);
  } else {
    const ds = await choose("Which component library should the app use?", [
      "cecomponent (Clean Earth)", "@mui/material", "none (plain SCSS components)", "other (enter npm package name)",
    ], 2);
    designSystem = ["cecomponent", "@mui/material", "none", ""][ds] || (await ask("npm package name:"));
  }

  const appType = (["admin", "marketing", "other"] as const)[
    await choose("What kind of app is it?", ["Admin / data app (tables, forms, filters)", "Marketing / content website", "Other"])
  ];
  const state = (["none", "redux-toolkit"] as const)[
    await choose("Shared state management?", ["None (local state only)", "Redux Toolkit"], appType === "admin" ? 1 : 0)
  ];

  const gitMode = (["manual", "auto"] as const)[
    await choose("Who commits to git?", [
      "You: the agent only changes files; you review and commit yourself",
      "The agent: new ui-agent/* branch, one commit per finished section",
    ], 0)
  ];

  const config: Config = {
    provider: runner.id,
    gitMode,
    stack: "react-vite",
    designSystem,
    appType,
    state,
    styling: "scss-modules",
    data: "mock",
    viewports: [1440, 1280, 1024, 768, 390, 360, 320],
    budgetUsd: defaultBudget,
    models: { [runner.id]: chosen.models },
    efforts: { [runner.id]: chosen.efforts },
  };
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
  console.log(`✔ Saved ${CONFIG_FILE}`);
  return { config, runner };
}

// 2b. New project: scaffold React + Vite here (create-vite's own questions can't be answered by agents).
export function scaffoldIfEmpty(projectDir: string): void {
  if (fs.existsSync(path.join(projectDir, "package.json"))) return;
  const contents = fs.readdirSync(projectDir).filter((f) => f !== ".git");
  if (contents.length > 0) {
    throw new Error(
      `${projectDir} has no package.json but is not empty. Use an empty folder for a new app, or an existing React project.`,
    );
  }
  console.log("… Creating a new React + TypeScript (Vite) project here");
  execSync(`npm create vite@latest . -- --template react-ts --no-interactive`, { cwd: projectDir, stdio: "inherit" });
  execSync(`npm install`, { cwd: projectDir, stdio: "inherit" });
  console.log("✔ Project created");
}

// 3. Git safety.
//   auto:   new ui-agent/* branch; refuses to start on uncommitted changes (except resuming its own run).
//   manual: no branch, no commits; only warns about existing uncommitted changes.
export function prepareGit(projectDir: string, mode: "auto" | "manual" = "auto"): string {
  const hasGit = fs.existsSync(path.join(projectDir, ".git"));
  const resuming = fs.existsSync(path.join(projectDir, "design", "PROGRESS.json"));

  if (mode === "manual") {
    if (!hasGit) {
      console.log("! No git repository here. Consider `git init` and a first commit, so you can see and undo the agent's changes.");
      return "(no git)";
    }
    const dirty = git(projectDir, "status --porcelain").split("\n").filter((l) => l && !l.endsWith("ui-agent.config.json"));
    if (dirty.length && !resuming) {
      console.log(`! ${dirty.length} uncommitted change(s) already in the project. The agent's changes will be mixed with them; consider committing first.`);
    }
    const branch = git(projectDir, "rev-parse --abbrev-ref HEAD");
    console.log(`✔ Manual git: working on your current branch (${branch}); nothing will be committed.`);
    return branch;
  }

  if (!hasGit) {
    git(projectDir, "init");
    git(projectDir, "add -A");
    git(projectDir, `commit --allow-empty -m "chore: start (before ui-agent)"`);
    console.log("✔ Created a git repository");
  }
  const dirty = git(projectDir, "status --porcelain")
    .split("\n")
    .filter((l) => l && !l.endsWith("ui-agent.config.json"));
  const onAgentBranch = git(projectDir, "rev-parse --abbrev-ref HEAD").startsWith("ui-agent/");
  if (dirty.length && onAgentBranch && resuming) {
    console.log("! Uncommitted changes on the agent's branch (from a stopped run); continuing.");
  } else if (dirty.length) {
    throw new Error(
      "The project has uncommitted changes. Commit or stash them first, so the agent's work can be reviewed and undone:\n  " +
        dirty.slice(0, 10).join("\n  ") +
        "\n(Or use --manual-git if you prefer to commit yourself.)",
    );
  }
  const current = git(projectDir, "rev-parse --abbrev-ref HEAD");
  if (current.startsWith("ui-agent/")) {
    console.log(`✔ Continuing on branch ${current}`);
    return current;
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const branch = `ui-agent/${stamp}`;
  git(projectDir, `checkout -b ${branch}`);
  console.log(`✔ Working on new branch ${branch}`);
  return branch;
}
