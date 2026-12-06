// OpenAI Codex runner: Codex SDK. Uses your Codex sign-in (codex login) or OPENAI_API_KEY.
import { Codex, type ModelReasoningEffort } from "@openai/codex-sdk";
import {
  FIGMA_DESKTOP_URL, FIGMA_OFFICIAL_URL, FIGMA_TOKEN_ARGS, FIGMA_WRITE_TOOLS, figmaServerName, npxCommand, playwrightMcpCommand,
  addUsage, type AgentResult, type AgentRun, type ModelUsage, type Role, type Runner,
} from "./types.ts";
import { tryRun } from "./util.ts";

// Codex saves tokens with lower reasoning effort on lighter jobs.
const EFFORT: Record<Role, ModelReasoningEffort> = {
  "screen-mapper": "medium", "ui-builder": "high", "ui-verifier": "medium", reporter: "low",
};

function codexCli(args: string): string | null {
  return tryRun(`npx --no-install codex ${args}`) ?? tryRun(`codex ${args}`);
}

// Names of Figma servers in your Codex settings (first column of `codex mcp list`).
function registeredFigmaServers(): string[] {
  const list = codexCli("mcp list") ?? "";
  return [...new Set(list.split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]).filter((n) => n && /^figma/i.test(n)))];
}

function signedIn(): boolean {
  return !!process.env.OPENAI_API_KEY || codexCli("login status") !== null;
}

export const codexRunner: Runner = {
  id: "codex",
  label: "OpenAI Codex (Codex SDK)",
  implemented: true,
  defaultModels: {}, // Codex's own default model for every role
  efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
  defaultEfforts: EFFORT,

  // The model catalog that ships with the installed Codex (name, description, supported effort levels).
  async listModels() {
    const raw = codexCli("debug models");
    if (!raw) return [];
    try {
      const j = JSON.parse(raw);
      const list = (Array.isArray(j) ? j : j.models ?? []) as Record<string, unknown>[];
      return list
        .filter((m) => m.visibility === undefined || m.visibility === "list")
        .map((m) => ({
          id: String(m.slug),
          label: String(m.display_name ?? m.slug),
          description: String(m.description ?? ""),
          efforts: ((m.supported_reasoning_levels as { effort: string }[] | undefined) ?? []).map((l) => l.effort),
          defaultEffort: m.default_reasoning_level as string | undefined,
        }));
    } catch {
      return [];
    }
  },

  async availability() {
    return signedIn()
      ? { ready: true, detail: "codex installed and signed in" }
      : { ready: false, detail: "not signed in (run: npx codex login)" };
  },

  async checks() {
    const list = codexCli("mcp list") ?? "";
    return [
      {
        ok: signedIn(), required: true, label: "Codex: signed in (codex login) or OPENAI_API_KEY set",
        fix: "In the ui-agent folder: npx codex login   (or set OPENAI_API_KEY)",
      },
      {
        ok: /figma/i.test(list), required: false, label: "Codex: official Figma MCP registered (optional)",
        fix: `npx codex mcp add figma --url ${FIGMA_OFFICIAL_URL}  then  npx codex mcp login figma`,
      },
    ];
  },

  async run(job: AgentRun, log): Promise<AgentResult> {
    // Tool servers for this step, passed as --config overrides (format: mcp_servers.<name>.…)
    const mcp: Record<string, Record<string, unknown>> = {};
    if (job.mcp.playwright) mcp.playwright = playwrightMcpCommand();
    const f = job.mcp.figma;
    if (f?.access === "desktop") mcp[figmaServerName("desktop")] = { url: FIGMA_DESKTOP_URL };
    if (f?.access === "token") mcp[figmaServerName("token")] = { ...npxCommand(FIGMA_TOKEN_ARGS), env: { FIGMA_API_KEY: f.token ?? "" } };
    // Figma servers registered in your own Codex settings (Codex loads them in every run).
    const registered = registeredFigmaServers();
    for (const name of registered) {
      if (f?.access === "official" && name === "figma") {
        mcp[name] = { disabled_tools: FIGMA_WRITE_TOOLS }; // allowed for this step, read-only
      } else if (!mcp[name]) {
        mcp[name] = { enabled: false }; // not this step's job, or another access option was chosen: off for this run only
      }
    }
    // "official": uses the figma server you registered with `codex mcp add` + `codex mcp login figma`.
    if (f?.access === "official" && !registered.includes("figma")) {
      return {
        ok: false, fatal: true, text: "",
        error: `Figma MCP is not registered for Codex. Run: npx codex mcp add figma --url ${FIGMA_OFFICIAL_URL} ; npx codex mcp login figma. Or choose the token option.`,
      };
    }

    const codex = new Codex({
      apiKey: process.env.OPENAI_API_KEY || undefined,
      config: Object.keys(mcp).length ? { mcp_servers: mcp as never } : undefined,
    });
    const thread = codex.startThread({
      workingDirectory: job.cwd,
      model: job.model,
      sandboxMode: "workspace-write", // may only change files inside the project folder
      approvalPolicy: "never", // unattended: no approval prompts
      networkAccessEnabled: true, // needed for npm install and capturing websites
      skipGitRepoCheck: true,
      modelReasoningEffort: (job.effort ?? EFFORT[job.role]) as ModelReasoningEffort,
    });

    // Codex has no separate system prompt, so the instructions go first in the message.
    const input = `${job.instructions}\n\n---\n\n# Your task now\n${job.task}\n\nDo not run git commit or git push; the pipeline commits for you.`;

    let text = "";
    let tokens = 0;
    const usage: Record<string, ModelUsage> = {};
    let steps = 0; // commands, file edits and tool calls; capped by maxTurns
    const controller = new AbortController();
    try {
      const { events } = await thread.runStreamed(input, { signal: controller.signal });
      for await (const ev of events) {
        if (ev.type === "item.completed") {
          const it = ev.item;
          if (it.type === "command_execution") { steps++; log(`$ ${it.command.slice(0, 80)}`); }
          else if (it.type === "file_change") { steps++; log(it.changes.map((c) => `${c.kind} ${c.path}`).join(", ").slice(0, 80)); }
          else if (it.type === "mcp_tool_call") { steps++; log(`${it.server}.${it.tool}`); }
          else if (it.type === "agent_message") text = it.text;
        }
        if (ev.type === "turn.completed") {
          const u = ev.usage; // OpenAI style: input_tokens includes the cached part; output includes reasoning
          tokens += u.input_tokens + u.output_tokens;
          addUsage(usage, job.model ?? "default", {
            input: Math.max(0, u.input_tokens - u.cached_input_tokens), cacheRead: u.cached_input_tokens,
            cacheWrite: u.cache_write_input_tokens ?? 0, output: u.output_tokens, reasoning: u.reasoning_output_tokens ?? 0,
          });
        }
        if (ev.type === "turn.failed") return { ok: false, text, tokens, usage, error: ev.error.message };
        if (ev.type === "error") {
          // Codex retries dropped connections itself and reports "Reconnecting… n/5": keep waiting.
          if (/^\s*reconnecting/i.test(ev.message)) { log(`(connection) ${ev.message}`); continue; }
          return { ok: false, text, tokens, usage, error: ev.message };
        }
        if (steps > job.maxTurns) {
          controller.abort();
          return { ok: false, text, tokens, usage, error: `step limit reached (${job.maxTurns})` };
        }
      }
    } catch (e) {
      return { ok: false, text, tokens, usage, error: (e as Error).message };
    }
    return { ok: true, text, tokens, usage };
  },
};
