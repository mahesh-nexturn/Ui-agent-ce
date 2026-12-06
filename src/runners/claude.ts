// Claude runner: Claude Agent SDK. Needs ANTHROPIC_API_KEY.
import { query, type McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import {
  FIGMA_DESKTOP_URL, FIGMA_OFFICIAL_URL, FIGMA_TOKEN_ARGS, FIGMA_WRITE_TOOLS, figmaServerName, npxCommand, playwrightMcpCommand,
  addUsage, type AgentResult, type AgentRun, type ModelUsage, type Runner,
} from "./types.ts";
import { tryRun } from "./util.ts";

const TOOLS = ["Read", "Glob", "Grep", "Write", "Edit", "Bash", "PowerShell", "TodoWrite"];

export const claudeRunner: Runner = {
  id: "claude",
  label: "Claude (Claude Agent SDK)",
  implemented: true,
  // Cheaper model for mapping, checking and reporting; the default (strongest) for writing code.
  defaultModels: { "screen-mapper": "sonnet", "ui-builder": "default", "ui-verifier": "sonnet", reporter: "sonnet" },
  efforts: ["low", "medium", "high", "xhigh", "max"],
  defaultEfforts: { "screen-mapper": "medium", "ui-builder": "high", "ui-verifier": "medium", reporter: "low" },

  // Claude model aliases always point to the latest model of each family.
  async listModels() {
    return [
      { id: "opus", description: "Most capable Opus model: complex coding and reasoning" },
      { id: "sonnet", description: "Balanced capability, speed and cost" },
      { id: "haiku", description: "Fastest and cheapest: simple, mechanical work" },
      { id: "fable", description: "Claude Fable family" },
    ];
  },

  async availability() {
    return process.env.ANTHROPIC_API_KEY
      ? { ready: true, detail: "API key found" }
      : { ready: false, detail: "ANTHROPIC_API_KEY not set" };
  },

  async checks() {
    const mcp = tryRun("claude mcp list");
    return [
      {
        ok: !!process.env.ANTHROPIC_API_KEY, required: true, label: "Claude: ANTHROPIC_API_KEY set",
        fix: 'https://console.anthropic.com → API Keys, then setx ANTHROPIC_API_KEY "your-key" (or put it in .env)',
      },
      {
        ok: !!mcp && /figma/i.test(mcp), required: false, label: "Claude: official Figma MCP registered (optional)",
        fix: "npm i -g @anthropic-ai/claude-code; claude mcp add --scope user --transport http figma " +
          FIGMA_OFFICIAL_URL + "; then claude → /mcp → figma → Authenticate",
      },
    ];
  },

  async run(job: AgentRun, log): Promise<AgentResult> {
    const mcpServers: Record<string, McpServerConfig> = {};
    if (job.mcp.playwright) mcpServers.playwright = playwrightMcpCommand();
    const f = job.mcp.figma;
    if (f?.access === "official") mcpServers[figmaServerName("official")] = { type: "http", url: FIGMA_OFFICIAL_URL };
    if (f?.access === "desktop") mcpServers[figmaServerName("desktop")] = { type: "http", url: FIGMA_DESKTOP_URL };
    if (f?.access === "token") mcpServers[figmaServerName("token")] = { ...npxCommand(FIGMA_TOKEN_ARGS), env: { FIGMA_API_KEY: f.token ?? "" } };

    const abortController = new AbortController();
    let result: AgentResult = { ok: false, text: "", error: "no result" };

    try {
      for await (const msg of query({
        prompt: job.task,
        options: {
          cwd: job.cwd,
          model: job.model,
          ...(job.effort ? { effort: job.effort as "low" | "medium" | "high" | "xhigh" | "max" } : {}),
          systemPrompt: { type: "preset", preset: "claude_code", append: job.instructions },
          settingSources: [],
          mcpServers,
          allowedTools: [...TOOLS, "mcp__playwright__*", "mcp__figma__*", "mcp__figma_token__*", "mcp__figma_desktop__*"],
          disallowedTools: ["Bash(git push:*)", "PowerShell(git push:*)", "WebSearch", "Agent",
            ...FIGMA_WRITE_TOOLS.map((t) => `mcp__figma__${t}`)], // read-only Figma
          permissionMode: "acceptEdits",
          maxTurns: job.maxTurns,
          maxBudgetUsd: job.budgetUsd,
          abortController,
        },
      })) {
        if (msg.type === "system" && msg.subtype === "init" && f) {
          const status = msg.mcp_servers.find((s) => s.name === figmaServerName(f.access))?.status ?? "missing";
          if (status !== "connected") {
            abortController.abort();
            return {
              ok: false, fatal: true, text: "",
              error: `Figma MCP is "${status}".` + (f.access === "official"
                ? " Sign in once: claude mcp add --scope user --transport http figma " + FIGMA_OFFICIAL_URL +
                  " ; then claude → /mcp → figma → Authenticate. Or choose the token option."
                : " Check the Figma token, or that the Figma desktop app is open with its MCP server on."),
            };
          }
        }
        if (msg.type === "assistant") {
          for (const block of msg.message.content) if (block.type === "tool_use") log(block.name);
        }
        if (msg.type === "result") {
          const usage: Record<string, ModelUsage> = {};
          for (const [model, u] of Object.entries(msg.modelUsage ?? {})) {
            addUsage(usage, model, {
              input: u.inputTokens, cacheRead: u.cacheReadInputTokens, cacheWrite: u.cacheCreationInputTokens,
              output: u.outputTokens, reasoning: u.thinkingTokens ?? 0, costUsd: u.costUSD,
            });
          }
          result = msg.subtype === "success"
            ? { ok: true, text: msg.result, costUsd: msg.total_cost_usd, usage }
            : { ok: false, text: "", costUsd: msg.total_cost_usd, usage, error: msg.subtype };
        }
      }
    } catch (e) {
      return { ok: false, text: "", error: (e as Error).message };
    }
    return result;
  },
};
