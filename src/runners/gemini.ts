// Gemini runner: drives Gemini CLI in headless mode (gemini -p … -o stream-json).
// Install: npm install -g @google/gemini-cli@0.72.0   Sign in: run `gemini` once (Google login) or set GEMINI_API_KEY
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FIGMA_DESKTOP_URL, FIGMA_OFFICIAL_URL, FIGMA_TOKEN_ARGS, FIGMA_WRITE_TOOLS, figmaServerName, npxCommand, playwrightMcpCommand,
  addUsage, type AgentResult, type AgentRun, type ModelUsage, type Runner,
} from "./types.ts";
import { findNpmCli, runJsonlCli, tail } from "./cli.ts";
import { tryRun } from "./util.ts";

const PKG = "@google/gemini-cli";
const TESTED_VERSION = "0.72.0";

const cli = () => findNpmCli(PKG, "gemini", "GEMINI_CLI_PATH");
const geminiHome = () => path.join(os.homedir(), ".gemini");

function signedIn(): string | null {
  for (const k of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GENAI_USE_GCA"]) if (process.env[k]) return `${k} set`;
  if (fs.existsSync(path.join(geminiHome(), "oauth_creds.json"))) return "signed in with Google";
  try {
    const s = fs.readFileSync(path.join(geminiHome(), "settings.json"), "utf8");
    if (/selectedType|selectedAuthType/.test(s)) return "auth configured in settings";
  } catch { /* no settings */ }
  return null;
}

// Where Gemini CLI reads system-wide settings by default (we copy it, then add this run's tool servers).
function defaultSystemSettingsPath(): string {
  if (process.platform === "darwin") return "/Library/Application Support/GeminiCli/settings.json";
  if (process.platform === "win32") return "C:\\ProgramData\\gemini-cli\\settings.json";
  return "/etc/gemini-cli/settings.json";
}

function geminiCli(args: string): string | null {
  const c = cli();
  return c ? tryRun(`"${process.execPath}" "${c.entry}" ${args}`, 30000) : null;
}

export const geminiRunner: Runner = {
  id: "gemini",
  label: "Gemini (Gemini CLI)",
  implemented: true,
  defaultModels: {}, // Gemini CLI's default model
  efforts: [], // Gemini CLI has no effort setting
  defaultEfforts: {},

  // The models Gemini CLI offers (works without signing in).
  async listModels() {
    const raw = geminiCli("models -o json");
    if (!raw) return [];
    try {
      const start = raw.indexOf("[");
      const list = JSON.parse(raw.slice(start)) as Record<string, unknown>[];
      return list.map((m) => ({ id: String(m.id ?? m.modelId), label: String(m.displayName ?? m.id), description: String(m.description ?? "") }));
    } catch {
      return [];
    }
  },

  async availability() {
    const c = cli();
    if (!c) return { ready: false, detail: `not installed (npm install -g ${PKG}@${TESTED_VERSION})` };
    const auth = signedIn();
    return auth
      ? { ready: true, detail: `installed ${c.version} (${auth})` }
      : { ready: false, detail: `installed ${c.version}, not signed in (run gemini once, or set GEMINI_API_KEY)` };
  },

  async checks() {
    const c = cli();
    const list = geminiCli("mcp list") ?? "";
    return [
      { ok: !!c, required: true, label: "Gemini CLI installed", fix: `npm install -g ${PKG}@${TESTED_VERSION}` },
      {
        ok: !!signedIn(), required: true, label: "Gemini: signed in (Google login) or GEMINI_API_KEY set",
        fix: "Run `gemini` once and choose Sign in with Google, or set GEMINI_API_KEY (https://aistudio.google.com/apikey)",
      },
      {
        ok: !c || c.version === TESTED_VERSION || c.version === "custom", required: false,
        label: `Gemini CLI version ${c?.version ?? "?"} (tested with ${TESTED_VERSION})`,
        fix: `If you see problems: npm install -g ${PKG}@${TESTED_VERSION}`,
      },
      {
        ok: /figma/i.test(list), required: false, label: "Gemini: official Figma MCP registered (optional)",
        fix: `gemini mcp add --scope user -t http figma ${FIGMA_OFFICIAL_URL}  then run gemini and type /mcp auth figma`,
      },
    ];
  },

  async run(job: AgentRun, log): Promise<AgentResult> {
    const c = cli();
    if (!c) return { ok: false, fatal: true, text: "", error: `Gemini CLI not found. Install: npm install -g ${PKG}@${TESTED_VERSION}` };

    const f = job.mcp.figma;
    if (f?.access === "official" && !/figma/i.test(geminiCli("mcp list") ?? "")) {
      return {
        ok: false, fatal: true, text: "",
        error: `Figma MCP is not registered for Gemini. Run: gemini mcp add --scope user -t http figma ${FIGMA_OFFICIAL_URL} ; then gemini → /mcp auth figma. Or choose the token option.`,
      };
    }

    // Temporary settings + policy for this run only, kept outside the project.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ui-agent-gemini-"));
    let base: Record<string, unknown> = {};
    try { base = JSON.parse(fs.readFileSync(defaultSystemSettingsPath(), "utf8")); } catch { /* none */ }
    const servers: Record<string, unknown> = { ...((base.mcpServers as Record<string, unknown>) ?? {}) };
    if (job.mcp.playwright) servers.playwright = { ...playwrightMcpCommand(), trust: true };
    if (f?.access === "desktop") servers[figmaServerName("desktop")] = { type: "http", url: FIGMA_DESKTOP_URL, trust: true };
    if (f?.access === "token") servers[figmaServerName("token")] = { ...npxCommand(FIGMA_TOKEN_ARGS), env: { FIGMA_API_KEY: f.token ?? "" }, trust: true };
    if (f?.access === "official") {
      // Carry over your registered Figma server, in case system settings replace the user's server list.
      try {
        const user = JSON.parse(fs.readFileSync(path.join(geminiHome(), "settings.json"), "utf8"));
        const name = Object.keys(user.mcpServers ?? {}).find((k) => /figma/i.test(k));
        if (name) servers[name] = { ...user.mcpServers[name], excludeTools: FIGMA_WRITE_TOOLS }; // read-only
      } catch { /* not found: the check above already passed via `gemini mcp list` */ }
    }
    const settingsFile = path.join(tmp, "settings.json");
    fs.writeFileSync(settingsFile, JSON.stringify({ ...base, mcpServers: servers }, null, 2));
    const policyFile = path.join(tmp, "ui-agent-policy.toml");
    fs.writeFileSync(policyFile, [
      "# Always blocked, even in yolo mode: the pipeline does the commits.",
      '[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = "git push"\ndecision = "deny"\npriority = 999\n',
      '[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = "git commit"\ndecision = "deny"\npriority = 999\n',
    ].join("\n"));

    // The full instructions go on stdin (no length limit); -p just points to them.
    const stdin = `${job.instructions}\n\n---\n\n# Your task now\n${job.task}\n\nDo not run git commit or git push; the pipeline commits for you.`;
    const args = [
      "-p", "Follow the instructions and the task above.",
      "-o", "stream-json",
      "--approval-mode", "yolo", // unattended: no approval prompts (except the policy's blocks)
      "--skip-trust",
      "--policy", policyFile,
    ];
    // Only this step's tool servers (so your own registered Figma server isn't used when it shouldn't be).
    const allowed = [job.mcp.playwright ? "playwright" : "", f ? figmaServerName(f.access) : ""].filter(Boolean);
    args.push("--allowed-mcp-server-names", ...(allowed.length ? allowed : ["none"]));
    if (job.model) args.push("-m", job.model);

    let text = "";
    let tokens = 0;
    const usage: Record<string, ModelUsage> = {};
    let steps = 0;
    let errorMsg = "";
    let lastResult: Record<string, unknown> | undefined;
    try {
      const res = await runJsonlCli({
        entry: c.entry, args, cwd: job.cwd, stdin,
        env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: settingsFile },
        onJson: (ev) => {
          if (ev.type === "tool_use") {
            steps++;
            const p = ev.parameters as Record<string, unknown> | undefined;
            log(`${ev.tool_name}${typeof p?.command === "string" ? `: ${p.command.slice(0, 70)}` : ""}`);
            text = ""; // the final answer is the text after the last tool call
          }
          if (ev.type === "message" && ev.role === "assistant" && typeof ev.content === "string") {
            text = ev.delta ? text + ev.content : ev.content;
          }
          if (ev.type === "error") errorMsg = String((ev as { message?: unknown }).message ?? JSON.stringify(ev).slice(0, 300));
          if (ev.type === "result") {
            lastResult = ev;
            const stats = ev.stats as Record<string, unknown> | undefined;
            if (typeof stats?.total_tokens === "number") tokens = stats.total_tokens;
            const models = (stats?.models ?? {}) as Record<string, Record<string, number>>;
            for (const [model, m] of Object.entries(models)) {
              const prompt = m.input_tokens ?? 0, cached = m.cached ?? 0, out = m.output_tokens ?? 0;
              const thoughts = Math.max(0, (m.total_tokens ?? 0) - prompt - out); // Gemini reports "thinking" separately
              addUsage(usage, model, {
                input: m.input ?? Math.max(0, prompt - cached), cacheRead: cached,
                output: out + thoughts, reasoning: thoughts, // output includes reasoning, as with the other AIs
              });
            }
          }
        },
        shouldStop: () => (steps > job.maxTurns ? `step limit reached (${job.maxTurns})` : undefined),
      });

      if (res.stoppedReason) return { ok: false, text, tokens, usage, error: res.stoppedReason };
      const failed = res.code !== 0 || lastResult?.status === "error";
      if (failed) {
        const resultError = (lastResult as { error?: unknown } | undefined)?.error;
        const detail = errorMsg || (resultError ? JSON.stringify(resultError) : "") || tail(res.plain + "\n" + res.stderr);
        const authProblem = /auth method|api key|login|credentials|unauthori|permission denied|401|403/i.test(detail + res.stderr);
        return {
          ok: false, text, tokens, fatal: authProblem && !text,
          error: authProblem ? `Gemini sign-in problem: ${tail(detail + "\n" + res.stderr, 4)}\nFix: run "gemini" once and sign in, or set GEMINI_API_KEY.` : detail,
        };
      }
      return { ok: true, text, tokens, usage };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
