// The contract every AI provider implements. The pipeline only talks to this interface.
import fs from "node:fs";
import path from "node:path";
import { toolRoot } from "../env.ts";

export type ProviderId = "claude" | "codex" | "copilot" | "gemini";
export type Role = "screen-mapper" | "ui-builder" | "ui-verifier" | "reporter";

export type FigmaAccess = "official" | "token" | "desktop";

export type McpPlan = {
  playwright: boolean; // browser for capturing websites and verifying the app
  figma?: { access: FigmaAccess; token?: string };
};

export type AgentRun = {
  role: Role;
  instructions: string; // the agent's .md file
  task: string; // what to do in this step
  cwd: string; // project folder
  model?: string; // provider-specific model name; undefined = provider default
  effort?: string; // reasoning effort, for providers that support it; undefined = runner's default for the role
  mcp: McpPlan;
  maxTurns: number;
  budgetUsd?: number; // remaining budget, for providers that report cost
};

// Tokens by type. "input" is NEW (uncached) input; reasoning is the part of output spent thinking.
export type TokenUsage = { input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number };
export type ModelUsage = TokenUsage & { costUsd?: number }; // costUsd only when the provider reports it

export const emptyUsage = (): ModelUsage => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 });
export function addUsage(into: Record<string, ModelUsage>, model: string, u: Partial<ModelUsage>): void {
  const m = (into[model] ??= emptyUsage());
  m.input += u.input ?? 0;
  m.cacheRead += u.cacheRead ?? 0;
  m.cacheWrite += u.cacheWrite ?? 0;
  m.output += u.output ?? 0;
  m.reasoning += u.reasoning ?? 0;
  if (u.costUsd !== undefined) m.costUsd = (m.costUsd ?? 0) + u.costUsd;
}
export const totalTokens = (u: TokenUsage) => u.input + u.cacheRead + u.cacheWrite + u.output;

export type AgentResult = {
  ok: boolean;
  text: string; // the agent's final message
  costUsd?: number; // when the provider reports cost
  tokens?: number; // when the provider reports tokens
  usage?: Record<string, ModelUsage>; // tokens by type, per model actually used
  error?: string;
  fatal?: boolean; // true = stop the whole run (e.g. Figma not connected, not signed in)
};

export type Availability = { ready: boolean; detail: string };

// A model the user can pick in the setup menu.
export type ModelOption = {
  id: string; // the exact name passed to the provider
  label?: string;
  description?: string;
  efforts?: string[]; // effort levels this model supports (if known)
  defaultEffort?: string;
};
export type Check = { ok: boolean; required: boolean; label: string; fix: string };

export interface Runner {
  id: ProviderId;
  label: string;
  implemented: boolean; // false = listed in the menu but not built yet
  defaultModels: Partial<Record<Role, string>>; // "default" or undefined = provider default
  efforts: string[]; // effort levels the provider supports; [] = no effort setting
  defaultEfforts: Partial<Record<Role, string>>; // recommended effort per step
  listModels(): Promise<ModelOption[]>; // models to offer in the setup menu ([] = type a name)
  availability(): Promise<Availability>;
  checks(): Promise<Check[]>;
  run(job: AgentRun, log: (line: string) => void): Promise<AgentResult>;
}

// Windows needs "cmd /c npx …" to start npx-based tool servers.
export function npxCommand(args: string[]): { command: string; args: string[] } {
  return process.platform === "win32"
    ? { command: "cmd", args: ["/c", "npx", ...args] }
    : { command: "npx", args };
}

// The browser tool (Playwright MCP), installed with ui-agent (pinned in package.json).
// Uses the Chromium downloaded by `npm install` (scripts/setup-browser.mjs) when available,
// otherwise the installed Edge (Windows) or Chrome (Mac/Linux). Override with UI_AGENT_BROWSER.
export function browserChoice(): string {
  if (process.env.UI_AGENT_BROWSER) return process.env.UI_AGENT_BROWSER;
  if (fs.existsSync(path.join(toolRoot, ".browser-ready"))) return "chromium";
  return process.platform === "win32" ? "msedge" : "chrome";
}

// Forward slashes work on every OS and avoid escaping problems in TOML/JSON configs.
const slash = (p: string) => p.replace(/\\/g, "/");

export function playwrightMcpCommand(): { command: string; args: string[] } {
  const cli = path.join(toolRoot, "node_modules", "@playwright", "mcp", "cli.js");
  const flags = ["--headless", "--browser", browserChoice()];
  return fs.existsSync(cli)
    ? { command: slash(process.execPath), args: [slash(cli), ...flags] }
    : npxCommand(["-y", "@playwright/mcp@0.0.86", ...flags]); // fallback if not installed locally
}
export const FIGMA_TOKEN_ARGS = ["-y", "figma-developer-mcp", "--stdio"];
export const FIGMA_OFFICIAL_URL = "https://mcp.figma.com/mcp";

// Figma tools that create or change things. ui-agent only ever READS from Figma, so these are blocked.
export const FIGMA_WRITE_TOOLS = [
  "use_figma", "generate_figma_design", "create_new_file", "upload_assets", "send_code_to_figma",
  "add_code_connect_map", "send_code_connect_mappings", "create_branch", "generate_diagram", "generate_image",
  "generate_vector_illustration", "create_generative_plugin", "update_generative_plugin", "create_shader",
  "update_shader", "weave_build_workflow", "weave_run_model", "weave_run_tool", "weave_upload_asset", "weave_cancel_tool_run",
];

// Tool-server name per Figma option. Token/desktop get their own names so they never clash with a "figma"
// server the person registered themselves (e.g. the official one in their Codex or Gemini settings).
export function figmaServerName(access: FigmaAccess): string {
  return access === "official" ? "figma" : `figma_${access}`;
}
export const FIGMA_DESKTOP_URL = "http://127.0.0.1:3845/mcp";
