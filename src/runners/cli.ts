// Helpers for runners that drive an installed command-line agent (Copilot, Gemini).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tryRun } from "./util.ts";

// Finds the JavaScript entry of a globally installed npm CLI, so it can be started with `node <entry>`.
// That avoids Windows .cmd launchers (which can't safely take long prompts) and works on every OS.
// An environment variable (e.g. COPILOT_CLI_PATH) can point to the entry file directly.
export function findNpmCli(pkg: string, bin: string, overrideEnv: string): { entry: string; version: string } | null {
  const override = process.env[overrideEnv];
  if (override && fs.existsSync(override)) return { entry: override, version: "custom" };
  const roots = [tryRun("npm root -g"), path.resolve(process.cwd(), "node_modules")].filter(Boolean) as string[];
  for (const root of roots) {
    const pkgFile = path.join(root, ...pkg.split("/"), "package.json");
    if (!fs.existsSync(pkgFile)) continue;
    const j = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    const rel = typeof j.bin === "string" ? j.bin : j.bin?.[bin];
    if (rel) return { entry: path.join(path.dirname(pkgFile), rel), version: j.version };
  }
  return null;
}

export type CliRun = {
  entry: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  stdin?: string;
  onJson: (ev: Record<string, unknown>) => void; // called for each JSON line of output
  shouldStop: () => string | undefined; // return a reason to stop the process early
};

// Runs `node <entry> ...args`, parsing JSON lines from stdout.
export function runJsonlCli(r: CliRun): Promise<{ code: number | null; stderr: string; stoppedReason?: string; plain: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [r.entry, ...r.args], {
      cwd: r.cwd,
      env: { ...process.env, ...(r.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let buf = "";
    let stderr = "";
    let plain = "";
    let stoppedReason: string | undefined;
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          r.onJson(JSON.parse(line));
        } catch {
          plain += line + "\n"; // non-JSON output (warnings, errors)
        }
        const why = r.shouldStop();
        if (why && !stoppedReason) {
          stoppedReason = why;
          child.kill();
        }
      }
    });
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (e) => resolve({ code: -1, stderr: stderr + e.message, plain }));
    child.on("close", (code) => {
      if (buf.trim()) {
        try { r.onJson(JSON.parse(buf.trim())); } catch { plain += buf; }
      }
      resolve({ code, stderr, stoppedReason, plain });
    });
    child.stdin.end(r.stdin ?? "");
  });
}

// Names of secrets that agents' shell commands and tool servers should not see.
export const SECRET_ENV_NAMES = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "COPILOT_GITHUB_TOKEN", "FIGMA_TOKEN"];

// Last few lines of an error output, for a readable message.
export function tail(text: string, lines = 6): string {
  return text.trim().split(/\r?\n/).slice(-lines).join("\n");
}
