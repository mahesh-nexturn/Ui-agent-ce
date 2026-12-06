// All runners, in menu order. To add a provider: implement Runner in a new file and list it here.
import { claudeRunner } from "./claude.ts";
import { codexRunner } from "./codex.ts";
import { copilotRunner } from "./copilot.ts";
import { geminiRunner } from "./gemini.ts";
import type { Runner } from "./types.ts";

export const RUNNERS: Runner[] = [claudeRunner, codexRunner, copilotRunner, geminiRunner];

export function getRunner(id: string): Runner | undefined {
  return RUNNERS.find((r) => r.id === id);
}
