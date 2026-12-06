import { execSync } from "node:child_process";

// Runs a command and returns its output, or null if it fails or is missing.
export function tryRun(cmd: string, timeoutMs = 20000): string | null {
  try {
    return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }).toString().trim();
  } catch {
    return null;
  }
}
