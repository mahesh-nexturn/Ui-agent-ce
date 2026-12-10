// GitHub Copilot runner: drives the Copilot CLI in non-interactive mode (copilot -p … --output-format json).
// Install: npm install -g @github/copilot@1.0.119   Sign in: copilot login (or set COPILOT_GITHUB_TOKEN)
import {
  FIGMA_DESKTOP_URL, FIGMA_OFFICIAL_URL, FIGMA_TOKEN_ARGS, FIGMA_WRITE_TOOLS, figmaServerName, npxCommand, playwrightMcpCommand,
  addUsage, type AgentResult, type AgentRun, type ModelUsage, type Role, type Runner,
} from "./types.ts";
import { SECRET_ENV_NAMES, findNpmCli, runJsonlCli, tail } from "./cli.ts";
import { tryRun } from "./util.ts";
import fs from "node:fs";
import path from "node:path";

const PKG = "@github/copilot";
const TESTED_VERSION = "1.0.119";

const EFFORT: Record<Role, string> = {
  "screen-mapper": "medium", "ui-builder": "high", "ui-verifier": "medium", reporter: "low",
};

const cli = () => findNpmCli(PKG, "copilot", "COPILOT_CLI_PATH");
const tokenEnv = () => ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"].find((k) => process.env[k]);

function copilotCli(args: string): string | null {
  const c = cli();
  return c ? tryRun(`"${process.execPath}" "${c.entry}" ${args}`) : null;
}

// Figma server names listed by `copilot mcp list`.
function registeredFigma(list: string): string[] {
  return [...new Set((list.match(/\bfigma[\w-]*/gi) ?? []).map((n) => n.toLowerCase()))];
}

export const copilotRunner: Runner = {
  id: "copilot",
  label: "GitHub Copilot (Copilot CLI)",
  implemented: true,
  defaultModels: {}, // Copilot's default model
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"], // supported levels depend on the model
  defaultEfforts: EFFORT,

  // Copilot has no command to list models (they depend on your plan); run `copilot` and type /model to see them.
  async listModels() {
    return [{ id: "auto", label: "Auto", description: "Copilot picks the best available model for each request" }];
  },

  async availability() {
    const c = cli();
    if (!c) return { ready: false, detail: `not installed (npm install -g ${PKG}@${TESTED_VERSION})` };
    const auth = tokenEnv() ? `${tokenEnv()} set` : "sign in once with: copilot login";
    return { ready: true, detail: `installed ${c.version} (${auth})` };
  },

  async checks() {
    const c = cli();
    const list = copilotCli("mcp list") ?? "";
    return [
      {
        ok: !!c, required: true, label: "Copilot CLI installed",
        fix: `npm install -g ${PKG}@${TESTED_VERSION}  then  copilot login  (needs a Copilot plan)`,
      },
      {
        ok: !c || c.version === TESTED_VERSION || c.version === "custom", required: false,
        label: `Copilot CLI version ${c?.version ?? "?"} (tested with ${TESTED_VERSION})`,
        fix: `If you see problems: npm install -g ${PKG}@${TESTED_VERSION}`,
      },
      {
        ok: /figma/i.test(list), required: false, label: "Copilot: official Figma MCP registered (optional)",
        fix: `copilot mcp add --transport http figma ${FIGMA_OFFICIAL_URL}  then run copilot and type /mcp auth figma`,
      },
    ];
  },

  async run(job: AgentRun, log): Promise<AgentResult> {
    const c = cli();
    if (!c) return { ok: false, fatal: true, text: "", error: `Copilot CLI not found. Install: npm install -g ${PKG}@${TESTED_VERSION}` };

    // Tool servers for this run only (doesn't change your Copilot settings)
    const servers: Record<string, unknown> = {};
    if (job.mcp.playwright) servers.playwright = { type: "local", ...playwrightMcpCommand(), tools: ["*"] };
    const f = job.mcp.figma;
    if (f?.access === "desktop") servers[figmaServerName("desktop")] = { type: "http", url: FIGMA_DESKTOP_URL, tools: ["*"] };
    if (f?.access === "token") servers[figmaServerName("token")] = { type: "local", ...npxCommand(FIGMA_TOKEN_ARGS), env: { FIGMA_API_KEY: f.token ?? "" }, tools: ["*"] };
    if (f?.access === "official" && !/figma/i.test(copilotCli("mcp list") ?? "")) {
      return {
        ok: false, fatal: true, text: "",
        error: `Figma MCP is not registered for Copilot. Run: copilot mcp add --transport http figma ${FIGMA_OFFICIAL_URL} ; then copilot → /mcp auth figma. Or choose the token option.`,
      };
    }

    // The full prompt goes in a file, not on the command line: on Windows the Copilot launcher re-splits
    // arguments, so quotes in the text (e.g. alt="") broke the command, and long prompts hit the length limit.
    const prompt = `${job.instructions}\n\n---\n\n# Your task now\n${job.task}\n\nDo not run git commit or git push; the pipeline commits for you.`;
    const taskDir = path.join(job.cwd, ".ui-agent");
    fs.mkdirSync(taskDir, { recursive: true });
    const taskFile = path.join(taskDir, `task-${job.role}-${Date.now()}.md`);
    fs.writeFileSync(taskFile, prompt);
    const relTask = path.relative(job.cwd, taskFile).replace(/\\/g, "/");
    const shortPrompt = `Read the file ${relTask} completely. It holds your instructions and your task. Follow it exactly. Do not edit or delete that file.`;

    const args = [
      "-p", shortPrompt,
      "--output-format", "json",
      "-C", job.cwd,
      "--allow-all-tools", // unattended: no approval prompts…
      "--deny-tool", "shell(git push)", // …except these, which are always blocked
      "--deny-tool", "shell(git commit)",
      "--no-ask-user",
      "--no-auto-update",
      "--disable-builtin-mcps", // no GitHub API tools needed
      "--secret-env-vars", SECRET_ENV_NAMES.join(","),
      "--reasoning-effort", job.effort ?? EFFORT[job.role],
    ];
    // Figma servers from your own Copilot settings: off unless this step may use the official one.
    for (const name of registeredFigma(copilotCli("mcp list") ?? "")) {
      if (!(f?.access === "official" && name === "figma") && !servers[name]) args.push("--disable-mcp-server", name);
    }
    if (f?.access === "official") {
      // read-only Figma: hide and deny the tools that change the file
      args.push("--excluded-tools", ...FIGMA_WRITE_TOOLS);
      for (const t of FIGMA_WRITE_TOOLS) args.push("--deny-tool", `figma(${t})`);
    }
    if (Object.keys(servers).length) args.push("--additional-mcp-config", JSON.stringify({ mcpServers: servers }));
    if (job.model) args.push("--model", job.model);

    let text = "";
    let tokens = 0;
    const usage: Record<string, ModelUsage> = {};
    let steps = 0;
    let errorMsg = "";
    const res = await runJsonlCli({
      entry: c.entry, args, cwd: job.cwd,
      onJson: (ev) => {
        const data = (ev.data ?? {}) as Record<string, unknown>;
        if (ev.type === "tool.execution_start") {
          steps++;
          const name = (data.toolName ?? data.mcpToolName ?? data.name ?? "tool") as string;
          const a = data.arguments as Record<string, unknown> | undefined;
          log(`${name}${typeof a?.command === "string" ? `: ${a.command.slice(0, 70)}` : ""}`);
        }
        if (ev.type === "assistant.message" && typeof data.content === "string" && data.content.trim()) text = data.content;
        if (ev.type === "assistant.usage") {
          const n = (k: string) => (typeof data[k] === "number" ? (data[k] as number) : 0);
          tokens += n("inputTokens") + n("outputTokens");
          const cacheRead = n("cacheReadTokens");
          addUsage(usage, String(data.model ?? job.model ?? "default"), {
            // inputTokens includes cache reads when the model's API reports it that way
            input: Math.max(0, n("inputTokens") - cacheRead), cacheRead, cacheWrite: n("cacheWriteTokens"),
            output: n("outputTokens"), reasoning: n("reasoningTokens"),
          });
        }
        if (ev.type === "session.error") errorMsg = String(data.message ?? "Copilot error");
      },
      shouldStop: () => (steps > job.maxTurns ? `step limit reached (${job.maxTurns})` : undefined),
    });

    try { fs.rmSync(taskFile, { force: true }); fs.rmdirSync(taskDir); } catch { /* other task files still there */ }
    if (res.stoppedReason) return { ok: false, text, tokens, usage, error: res.stoppedReason };
    if (res.code !== 0 || errorMsg) {
      const detail = errorMsg || tail(res.plain + "\n" + res.stderr);
      const authProblem = /auth|login|token|unauthori|forbidden|403|401/i.test(detail);
      return {
        ok: false, text, tokens, fatal: authProblem && !text,
        error: authProblem ? `Copilot sign-in problem: ${detail}\nFix: run "copilot login" (needs a Copilot plan), then try again.` : detail,
      };
    }
    return { ok: true, text, tokens, usage };
  },
};
