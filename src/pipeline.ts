// The provider-neutral pipeline: map → (setup) → for each section: build → verify → fix (≤2) → commit → final verify → report.
// The AI only does the steps; ordering, commits, progress, budget and resume are handled here in code.
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import type { Config, Source } from "./preflight.ts";
import { addUsage, emptyUsage, totalTokens, type McpPlan, type ModelUsage, type Role, type Runner } from "./runners/types.ts";

type SectionStatus = "pending" | "built" | "committed" | "blocked";
type Progress = {
  version: 2;
  provider: string;
  mapped: boolean;
  setupDone: boolean;
  sections: { name: string; status: SectionStatus; commit?: string; notes?: string; interrupted?: boolean }[];
  mapStarted?: boolean; // the map step began (so a restart can reuse what was already captured)
  cached?: boolean; // design data and assets saved locally (design/figma, design/assets)
  finalVerified: boolean;
  reported: boolean;
  spentUsd: number;
  tokens: number;
  // Every step's tokens by type, per model actually used
  usage?: { role: Role; title: string; models: Record<string, ModelUsage> }[];
};

type Pricing = NonNullable<Config["pricing"]>;

// Cost of one model's usage: reported by the provider, or from the user's price table (USD per 1M tokens).
export function usageCost(model: string, u: ModelUsage, pricing?: Pricing): { usd?: number; source?: "reported" | "prices" } {
  if (u.costUsd !== undefined) return { usd: u.costUsd, source: "reported" };
  const price = pricing?.[model];
  if (!price) return {};
  const usd = (u.input * price.input + u.cacheRead * (price.cachedInput ?? price.input) +
    u.cacheWrite * (price.cacheWrite ?? price.input) + u.output * price.output) / 1_000_000;
  return { usd, source: "prices" };
}

export function renderUsage(steps: NonNullable<Progress["usage"]>, pricing?: Pricing): string {
  const fmt = (n: number) => n.toLocaleString("en-US");
  const money = (n?: number) => (n === undefined ? "n/a" : `$${n.toFixed(2)}`);
  const sum = (groups: Record<string, ModelUsage>[]) => {
    const t: Record<string, ModelUsage> = {};
    for (const g of groups) for (const [m, u] of Object.entries(g)) addUsage(t, m, u);
    return t;
  };
  const row = (label: string, models: Record<string, ModelUsage>) => {
    const u = emptyUsage();
    let usd: number | undefined;
    for (const [m, mu] of Object.entries(models)) {
      addUsage({ x: u }, "x", mu);
      const c = usageCost(m, mu, pricing).usd;
      if (c !== undefined) usd = (usd ?? 0) + c;
    }
    return `| ${label} | ${fmt(u.input)} | ${fmt(u.cacheRead)} | ${fmt(u.cacheWrite)} | ${fmt(u.output)} (${fmt(u.reasoning)}) | ${fmt(totalTokens(u))} | ${money(usd)} |`;
  };
  const head = "| | New input | Cached input | Cache writes | Output (of which reasoning) | Total | Est. cost |\n|---|---|---|---|---|---|---|";

  const all = sum(steps.map((s) => s.models));
  const roles = [...new Set(steps.map((s) => s.role))];
  const byRole = roles.map((r) => row(r, sum(steps.filter((s) => s.role === r).map((s) => s.models))));
  const byModel = Object.entries(all).map(([m, u]) => row(m, { [m]: u }));
  const each = steps.map((s, i) => row(`${i + 1}. ${s.role}: ${s.title}`, s.models));
  const unpriced = Object.entries(all).filter(([m, u]) => usageCost(m, u, pricing).usd === undefined).map(([m]) => m);

  return [
    "## Tokens",
    head, row("**Total**", all), "",
    "### By step type", head, ...byRole, "",
    "### By model", head, ...byModel, "",
    unpriced.length
      ? `_No cost for: ${unpriced.join(", ")}. To estimate it, add prices (USD per 1M tokens) under "pricing" in ui-agent.config.json. On a subscription plan, usage counts against your plan instead._\n`
      : "",
    "<details><summary>Every step</summary>\n", head, ...each, "\n</details>",
  ].join("\n");
}

const CONTINUE_NOTE =
  "\n\nNOTE: a previous attempt at this step was interrupted (connection or usage limit). " +
  "Files from it may already exist. Inspect what is there first, keep what works, and finish what's missing. Do not start over.";
const MAX_FIX_ROUNDS = 2;
const FIX_NOTE =
  "Fix budget: work through the listed failures once, in order, then finish and report. Functional, console, overflow and build failures come first. " +
  "For visual diffs, fix layout, text, color and obvious spacing; stop at about 2-3px or a diff near 2%. Do not chase sub-pixel or anti-aliasing differences. " +
  "Reuse the existing verification/ helper scripts instead of writing new ones, and don't repeat the same measurement twice. Stop after about 80 steps.";
const TRANSIENT_RETRIES = 3; // per step, with 30s / 60s / 90s pauses
const MAX_CONSECUTIVE_FAILURES = 3;

// Network, service and rate-limit problems: worth waiting for, never a reason to fail a section.
export function isTransient(error?: string): boolean {
  if (isUsageLimit(error)) return false;
  return /reconnect|stream disconnected|no such host|getaddrinfo|enotfound|econnreset|econnrefused|etimedout|eai_again|socket hang up|network|routing discovery|timed? ?out|\b(429|500|502|503|504|529)\b|overloaded|rate.?limit|temporarily unavailable|service unavailable/i.test(error ?? "");
}
// "NEEDS INPUT: …" line at the end of a builder's message.
export function needsInput(text: string): string | undefined {
  const m = text.match(/^\s*(?:[-*]\s+)?[*_]*\s*NEEDS INPUT\s*[*_]*\s*:\s*(.+)$/im);
  return m ? m[1].replace(/^[*_\s]+/, "").trim() : undefined;
}

// Account / plan limits that won't go away by retrying.
export function isUsageLimit(error?: string): boolean {
  return /usage limit|hit your limit|insufficient.?quota|exceeded your (current )?quota|out of credits|purchase more credits|credit balance|billing|spending limit|premium requests?.*(limit|exhausted)/i.test(error ?? "");
}
const oneLine = (s?: string) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 160);

export type PipelineOptions = {
  projectDir: string;
  toolRoot: string;
  source: Source;
  config: Config;
  runner: Runner;
  models: Record<Role, string | undefined>;
  efforts: Record<Role, string | undefined>;
  maxTurns: number;
  logFile: string;
  retryBlocked?: boolean; // reset blocked sections and try them again
};

export async function runPipeline(o: PipelineOptions): Promise<void> {
  const designDir = path.join(o.projectDir, "design");
  const progressFile = path.join(designDir, "PROGRESS.json");
  fs.mkdirSync(designDir, { recursive: true });

  const book = (name: string) => fs.readFileSync(path.join(o.toolRoot, "agents", name), "utf8");
  const instructions: Record<Role, string> = {
    "screen-mapper": book("screen-mapper.md"),
    "ui-builder": book("ui-builder.md") + "\n\n" + book("ui-builder-pipeline.md"),
    "ui-verifier": book("ui-verifier.md"),
    reporter: book("reporter.md"),
  };

  const fresh: Progress = {
    version: 2, provider: o.runner.id, mapped: false, setupDone: false, sections: [],
    finalVerified: false, reported: false, spentUsd: 0, tokens: 0,
  };
  const p: Progress = fs.existsSync(progressFile) ? { ...fresh, ...JSON.parse(fs.readFileSync(progressFile, "utf8")) } : fresh;
  if (fs.existsSync(progressFile)) console.log("↻ Resuming from design/PROGRESS.json");
  if (o.retryBlocked) {
    const blocked = p.sections.filter((s) => s.status === "blocked");
    for (const s of blocked) {
      s.status = "pending";
      s.notes = undefined;
      s.interrupted = false;
      fs.rmSync(path.join(designDir, `blocked-${slug(s.name)}.md`), { force: true });
    }
    if (blocked.length) {
      p.finalVerified = false;
      p.reported = false;
      console.log(`↻ Retrying ${blocked.length} blocked section(s): ${blocked.map((s) => s.name).join(", ")}`);
    }
  }

  const save = () => {
    fs.writeFileSync(progressFile, JSON.stringify(p, null, 2) + "\n");
    const rows = p.sections.map((s, i) => `| ${i + 1} | ${s.name} | ${s.status} | ${s.commit ?? ""} | ${s.notes ?? ""} |`);
    const allModels: Record<string, ModelUsage> = {};
    for (const s of p.usage ?? []) for (const [m, u] of Object.entries(s.models)) addUsage(allModels, m, u);
    const partial = Object.entries(allModels).some(([m, u]) => usageCost(m, u, o.config.pricing).usd === undefined);
    const costText = p.spentUsd > 0 ? `$${p.spentUsd.toFixed(2)}${partial ? " (partial: some models have no price)" : ""}` : "n/a (see Tokens below)";
    fs.writeFileSync(path.join(designDir, "PROGRESS.md"),
      `# Progress\n\nAI: ${o.runner.label} · Estimated cost: ${costText} · Tokens: ${p.tokens.toLocaleString("en-US")}\n\n` +
      `| # | Section | Status | Commit | Notes |\n|---|---|---|---|---|\n${rows.join("\n")}\n\n` +
      (p.usage?.length ? renderUsage(p.usage, o.config.pricing) + "\n" : ""));
  };

  const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: o.projectDir, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const manualGit = o.config.gitMode === "manual";
  const commit = (message: string): string | undefined => {
    save();
    if (manualGit) return undefined; // you commit yourself
    git("add -A");
    try { git("diff --cached --quiet"); return undefined; } catch { /* there are staged changes */ }
    git(`commit -m "${message.replace(/"/g, "'")}"`);
    return git("rev-parse --short HEAD");
  };

  const mcp: McpPlan = {
    playwright: true,
    figma: o.source.kind === "figma" && o.source.access !== "screenshots-fallback"
      ? { access: o.source.access, token: o.source.token } : undefined,
  };
  const context = `Design source: ${JSON.stringify({ ...o.source, token: undefined })}\nProject config (ui-agent.config.json): ${JSON.stringify(o.config)}`;

  // Tools per step: Figma ONLY for the mapper (it caches everything once); the browser for mapper and verifier.
  const toolsFor = (role: Role): McpPlan =>
    role === "screen-mapper" ? mcp
    : role === "ui-verifier" ? { playwright: true }
    : { playwright: false };

  // The builder asked for something only the person can provide: block now, with the request.
  const blockForInput = (s: Progress["sections"][number], need: string, failures = "") => {
    s.status = "blocked";
    s.notes = `needs input: ${need}`;
    s.commit = commit(`wip: ${s.name} (blocked: needs input)`);
    fs.writeFileSync(path.join(designDir, `blocked-${slug(s.name)}.md`),
      `# ${s.name}: needs your input\n\n**Needed:** ${need}\n\nThen run the same command with --retry-blocked.\n` +
        (failures ? `\n## Last verification\n\n${failures}\n` : ""));
    console.log(`✖ ${s.name} needs your input: ${need}\n  (saved in design/blocked-${slug(s.name)}.md; add it, then use --retry-blocked)`);
  };

  // One agent step, with logging, cost tracking and budget checks.
  let consecutiveFailures = 0;
  const step = async (role: Role, title: string, task: string) => {
    for (let attempt = 1; ; attempt++) {
      const remaining = o.config.budgetUsd - p.spentUsd;
      if (remaining <= 0) throw new StopError(`Budget of $${o.config.budgetUsd} reached. Raise --budget and run the same command to resume.`);
      console.log(`\n→ ${role}: ${title}${attempt > 1 ? ` (retry ${attempt - 1})` : ""}`);
      fs.appendFileSync(o.logFile, `\n===== ${role}: ${title} (attempt ${attempt}) =====\n`);
      const res = await o.runner.run(
        { role, instructions: instructions[role], task: `${context}\n\n${task}`, cwd: o.projectDir,
          model: o.models[role], effort: o.efforts[role], mcp: toolsFor(role),
          maxTurns: o.maxTurns, budgetUsd: remaining },
        (line) => { process.stdout.write(`   · ${line}\n`); fs.appendFileSync(o.logFile, line + "\n"); },
      );
      // Cost: provider-reported or from the user's prices; otherwise unknown (subscription plans).
      let stepUsd: number | undefined;
      for (const [m, u] of Object.entries(res.usage ?? {})) {
        const c = usageCost(m, u, o.config.pricing).usd;
        if (c !== undefined) stepUsd = (stepUsd ?? 0) + c;
      }
      p.spentUsd += stepUsd ?? res.costUsd ?? 0;
      p.tokens += res.usage ? Object.values(res.usage).reduce((n, u) => n + totalTokens(u), 0) : res.tokens ?? 0;
      if (res.usage && Object.keys(res.usage).length) (p.usage ??= []).push({ role, title, models: res.usage });
      fs.appendFileSync(o.logFile, `--- result (ok=${res.ok}) ---\n${res.text}\n${res.error ?? ""}\n`);
      save();
      if (res.fatal) throw new StopError(res.error ?? "Stopped.");

      // Plan / quota limits: retrying won't help, so stop right away (nothing is marked as failed).
      if (!res.ok && isUsageLimit(res.error)) {
        throw new StopError(
          `${o.runner.label} usage limit reached: ${oneLine(res.error)}\n` +
            "  Options: wait for your plan's limit to reset, add credits or an API key for this provider,\n" +
            "  or continue with another AI: add --provider claude|codex|copilot|gemini to the same command.",
        );
      }

      // Connection / service problems: wait and retry, then stop (the section is NOT marked as failed).
      if (!res.ok && isTransient(res.error)) {
        if (attempt <= TRANSIENT_RETRIES) {
          const wait = Number(process.env.UI_AGENT_RETRY_WAIT_S ?? 30) * attempt;
          console.log(`   ! connection problem: ${oneLine(res.error)} (waiting ${wait}s, then retrying)`);
          await new Promise((r) => setTimeout(r, wait * 1000));
          continue;
        }
        throw new StopError(`Connection problem persists (${oneLine(res.error)}). Check your internet, then run the same command to resume.`);
      }

      if (res.ok) consecutiveFailures = 0;
      else {
        console.log(`   ! ${role} stopped early: ${oneLine(res.error)}`);
        if (++consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          throw new StopError(`${MAX_CONSECUTIVE_FAILURES} steps in a row failed (last: ${oneLine(res.error)}). Fix the cause, then run the same command to resume.`);
        }
      }
      return res;
    }
  };

  let stopped = false;
  try {
    // 1. Map the design
    if (!p.mapped) {
      const resumedMap = !!p.mapStarted;
      p.mapStarted = true;
      save();
      const r = await step("screen-mapper", "map the design source",
        "Map this design source completely, following your instructions. Write design/SCREENS.md with a '## Build order' numbered list." +
          (resumedMap ? CONTINUE_NOTE + " Reuse the images and text already in design/screens/ and capture only what's missing." : ""));
      const screens = path.join(designDir, "SCREENS.md");
      if (!fs.existsSync(screens)) throw new StopError(`The screen-mapper did not produce design/SCREENS.md. ${r.error ?? r.text.slice(0, 300)}`);
      const sections = parseBuildOrder(fs.readFileSync(screens, "utf8"));
      if (!sections.length) throw new StopError("design/SCREENS.md has no '## Build order' list.");
      p.sections = sections.map((name) => ({ name, status: "pending" }));
      p.mapped = true;
      p.cached = true; // the mapper caches design data and assets as part of mapping
      commit("design: screen map");
      console.log(`✔ Mapped ${sections.length} section(s): ${sections.join(", ")}`);
    }

    // 1b. Projects mapped before the design cache existed: fetch design data and assets once, now.
    if (p.mapped && !p.cached && o.source.kind !== "screenshots" && !(o.source.kind === "figma" && o.source.access === "screenshots-fallback")) {
      const cache = await step("screen-mapper", "cache design data and assets (one time)",
        "The map (design/SCREENS.md) already exists; keep its sections and Decisions. Do ONLY the design-cache part of your instructions: " +
          "save each section's design data to design/figma/, the design variables to design/figma/tokens.json, and every image and icon to design/assets/ with MANIFEST.md. " +
          "Skip files that already exist. If an asset can't be downloaded, make a stand-in and add it under '## Missing assets' in SCREENS.md.");
      if (!cache.ok) {
        throw new StopError(`Couldn't cache the design data: ${oneLine(cache.error)}. Fix this, then run the same command again.`);
      }
      p.cached = true;
      commit("design: cache design data and assets");
    }

    // 2. Install and set up the design system, if one is chosen and missing
    if (!p.setupDone) {
      const pkg = JSON.parse(fs.readFileSync(path.join(o.projectDir, "package.json"), "utf8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (o.config.designSystem !== "none" && !(o.config.designSystem in deps)) {
        const setup = await step("ui-builder", `set up ${o.config.designSystem}`,
          `First task: install and set up the design system "${o.config.designSystem}" (styles, theme, providers), the folder structure and routing shell. No pages yet. Make sure the build passes.`);
        if (!setup.ok) throw new StopError(`The ui-builder could not set up ${o.config.designSystem}: ${oneLine(setup.error)}`);
      }
      p.setupDone = true;
      commit("chore: project setup");
    }

    // 3. Sections
    for (const s of p.sections) {
      if (s.status === "committed" || s.status === "blocked") continue;
      const earlier = p.sections.filter((x) => x.status === "committed").map((x) => x.name);

      if (s.status === "pending") {
        const resumed = !!s.interrupted;
        s.interrupted = true; // cleared once the step finishes; still set if this run is cut off
        save();
        const built = await step("ui-builder", `build "${s.name}"${resumed ? " (continuing)" : ""}`,
          `Build section "${s.name}" following design/SCREENS.md (including Decisions). Reuse shared components from earlier sections (${earlier.join(", ") || "none yet"}) and do not break them. Update the README. Report what you built.` +
            (resumed ? CONTINUE_NOTE : ""));
        // A build step that errored changed nothing: stop here instead of "verifying" an unbuilt section.
        if (!built.ok) throw new StopError(`The ui-builder failed on "${s.name}" before building it: ${oneLine(built.error)}`);
        s.status = "built";
        s.interrupted = false;
        save();
        const need = needsInput(built.text);
        if (need) { blockForInput(s, need); continue; }
      } // status "built" = resumed after the build finished: go straight to verification

      let verdict = await verify(step, s.name, earlier);
      let waiting: string | undefined;
      for (let round = 1; !verdict.pass && round <= MAX_FIX_ROUNDS; round++) {
        const fixed = await step("ui-builder", `fix "${s.name}" (round ${round})`,
          `The verifier found these failures in section "${s.name}". Fix them without breaking other sections:\n\n${verdict.failures}\n\n${FIX_NOTE}`);
        // Hitting the step limit keeps the edits made so far: re-verify instead of aborting the run.
        const hitLimit = !fixed.ok && /step limit/i.test(fixed.error ?? "");
        if (!fixed.ok && !hitLimit) throw new StopError(`The ui-builder failed while fixing "${s.name}": ${oneLine(fixed.error)}`);
        if (hitLimit) console.log(`  ! fix round ${round} hit the step limit; re-verifying what was changed`);
        waiting = needsInput(fixed.text);
        if (waiting) break; // the builder can't fix it without the person: don't spend more rounds
        verdict = await verify(step, s.name, earlier);
      }
      if (!verdict.pass && waiting) { blockForInput(s, waiting, verdict.failures); continue; }

      if (verdict.pass) {
        s.status = "committed";
        s.notes = undefined;
        s.commit = commit(`feat: ${s.name}`);
        console.log(manualGit ? `✔ ${s.name} passed verification` : `✔ ${s.name} committed (${s.commit ?? "no changes"})`);
      } else {
        s.status = "blocked";
        s.notes = `failed verification after ${MAX_FIX_ROUNDS} fix rounds`;
        s.commit = commit(`wip: ${s.name} (blocked: failed verification)`);
        fs.writeFileSync(path.join(designDir, `blocked-${slug(s.name)}.md`), verdict.failures + "\n");
        console.log(`✖ ${s.name} blocked; failures saved in design/blocked-${slug(s.name)}.md`);
      }
    }

    // 4. Final verification across everything
    if (!p.finalVerified) {
      const r = await step("ui-verifier", "final full verification",
        "Run the full Definition of Done for ALL sections in design/SCREENS.md, at all viewports in the config. Return the full table.");
      fs.writeFileSync(path.join(designDir, "final-verification.md"), r.text + "\n");
      p.finalVerified = true;
      commit("test: final verification results");
    }

    // 5. Report
    if (!p.reported) {
      await step("reporter", "write agent-report.md",
        "Write agent-report.md at the project root, following your instructions. Inputs: design/PROGRESS.json, design/SCREENS.md, design/final-verification.md, design/blocked-*.md, the README, `git log --oneline`, and the code in src/.\n" +
        (p.spentUsd > 0
          ? `Billing: paid per call (API key). Report the spend: $${p.spentUsd.toFixed(2)} of the $${o.config.budgetUsd} budget.`
          : "Billing: sign-in plan (no per-call cost). Don't mention a budget or a dollar spend; report the token totals only."));
      p.reported = true;
      commit("docs: agent report");
    }

    const blockedNow = p.sections.filter((s) => s.status === "blocked").length;
    console.log(blockedNow
      ? `\n========== FINISHED: ${blockedNow} section(s) blocked ==========\nSee design/blocked-*.md. To try them again: add --retry-blocked to the same command.`
      : "\n================ DONE ================");
  } catch (e) {
    stopped = true;
    // Save work in progress so the next run can resume from a clean state
    try { commit("wip: progress saved (run stopped)"); } catch { save(); }
    if (!(e instanceof StopError)) throw e;
    if (manualGit) console.log("(Manual git: the work so far is in your folder, uncommitted.)");
    console.log(`\n✖ Stopped: ${e.message}`);
    console.log("Run the same command again to resume from design/PROGRESS.json.");
  }

  const done = p.sections.filter((s) => s.status === "committed").length;
  const blocked = p.sections.filter((s) => s.status === "blocked").map((s) => s.name);
  console.log(`Sections: ${done}/${p.sections.length} ${manualGit ? "done" : "committed"}${blocked.length ? `, blocked: ${blocked.join(", ")}` : ""}`);
  for (const s of p.sections.filter((x) => x.notes?.startsWith("needs input"))) console.log(`  • ${s.name} ${s.notes}`);
  console.log(`AI: ${o.runner.label} · Estimated cost: ${p.spentUsd ? `$${p.spentUsd.toFixed(2)}` : "n/a"} · Tokens: ${p.tokens ? p.tokens.toLocaleString("en-US") : "n/a"} (breakdown in design/PROGRESS.md)`);
  if (stopped) return; // nothing to review yet: run the same command again to continue
  console.log(manualGit
    ? `Review: cd "${o.projectDir}" ; git status ; git diff ; npm run dev ; open agent-report.md\nNothing was committed. When you're happy, commit it yourself (e.g. git add -A ; git commit -m "…").`
    : `Review: cd "${o.projectDir}" ; git log --oneline ; npm run dev ; open agent-report.md`);
}

class StopError extends Error {}

type StepFn = (role: Role, title: string, task: string) => Promise<{ ok: boolean; text: string; error?: string }>;

async function verify(step: StepFn, section: string, earlier: string[]): Promise<{ pass: boolean; failures: string }> {
  const r = await step("ui-verifier", `verify "${section}"`,
    `Verify section "${section}"${earlier.length ? ` and re-check earlier sections (${earlier.join(", ")})` : ""}. Return your table and a line "Verdict: PASS" or "Verdict: FAIL".`);
  const m = r.text.match(/Verdict:\s*\**\s*(PASS|FAIL)/i);
  if (!m) return { pass: false, failures: `The verifier did not finish (${r.error ?? "no verdict"}). Re-check the section and fix anything that is clearly broken.\n${r.text.slice(-2000)}` };
  return { pass: m[1].toUpperCase() === "PASS", failures: r.text };
}

// Reads the numbered list under "## Build order" in SCREENS.md.
export function parseBuildOrder(md: string): string[] {
  const block = md.split(/^##\s+Build order\s*$/im)[1];
  if (!block) return [];
  const out: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (/^##\s/.test(line)) break;
    const m = line.match(/^\s*\d+[.)]\s+(.+?)\s*$/);
    if (m) out.push(m[1].replace(/[*_`]/g, "").replace(/\s+[—–-]\s+.*$/, "").trim());
  }
  return out;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
