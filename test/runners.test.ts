// Unit tests for shared runner helpers. Run: npm test
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { FIGMA_WRITE_TOOLS, addUsage, browserChoice, emptyUsage, figmaServerName, npxCommand, totalTokens } from "../src/runners/types.ts";
import { RUNNERS, getRunner } from "../src/runners/index.ts";

describe("figmaServerName", () => {
  test("the official option keeps the name your AI tool registered", () => {
    assert.equal(figmaServerName("official"), "figma");
  });
  test("token and desktop get their own names, so they never clash with it", () => {
    assert.equal(figmaServerName("token"), "figma_token");
    assert.equal(figmaServerName("desktop"), "figma_desktop");
  });
});

describe("FIGMA_WRITE_TOOLS (Figma stays read-only)", () => {
  test("blocks the tools that change a Figma file", () => {
    for (const t of ["use_figma", "upload_assets", "create_new_file", "generate_figma_design", "send_code_to_figma"])
      assert.ok(FIGMA_WRITE_TOOLS.includes(t), t);
  });
  test("never blocks the read tools the mapper needs", () => {
    for (const t of ["get_design_context", "get_metadata", "get_screenshot", "get_variable_defs", "download_assets"])
      assert.ok(!FIGMA_WRITE_TOOLS.includes(t), t);
  });
});

describe("token counting", () => {
  test("addUsage adds per model and keeps reported cost", () => {
    const all: Record<string, ReturnType<typeof emptyUsage>> = {};
    addUsage(all, "sonnet", { input: 10, output: 5, costUsd: 0.5 });
    addUsage(all, "sonnet", { input: 1, cacheRead: 100, costUsd: 0.25 });
    assert.deepEqual(all.sonnet, { input: 11, cacheRead: 100, cacheWrite: 0, output: 5, reasoning: 0, costUsd: 0.75 });
  });
  test("totalTokens counts reasoning once, inside output", () => {
    assert.equal(totalTokens({ input: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 4 }), 10);
  });
});

describe("browserChoice", () => {
  const saved = process.env.UI_AGENT_BROWSER;
  afterEach(() => { if (saved === undefined) delete process.env.UI_AGENT_BROWSER; else process.env.UI_AGENT_BROWSER = saved; });
  test("UI_AGENT_BROWSER always wins", () => {
    process.env.UI_AGENT_BROWSER = "msedge";
    assert.equal(browserChoice(), "msedge");
  });
  test("otherwise returns a supported browser", () => {
    delete process.env.UI_AGENT_BROWSER;
    assert.ok(["chromium", "msedge", "chrome"].includes(browserChoice()));
  });
});

describe("npxCommand", () => {
  test("uses cmd /c npx on Windows and npx elsewhere", () => {
    const c = npxCommand(["-y", "some-pkg"]);
    if (process.platform === "win32") assert.deepEqual(c, { command: "cmd", args: ["/c", "npx", "-y", "some-pkg"] });
    else assert.deepEqual(c, { command: "npx", args: ["-y", "some-pkg"] });
  });
});

describe("runners", () => {
  test("all four AIs are registered, in menu order", () => {
    assert.deepEqual(RUNNERS.map((r) => r.id), ["claude", "codex", "copilot", "gemini"]);
  });
  test("getRunner finds each one by id", () => {
    for (const id of ["claude", "codex", "copilot", "gemini"]) assert.equal(getRunner(id)?.id, id);
  });
  test("recommended efforts are levels the AI supports", () => {
    for (const r of RUNNERS) for (const e of Object.values(r.defaultEfforts)) assert.ok(r.efforts.includes(e!), `${r.id}: ${e}`);
  });
  test("Claude's recommended models are on its own list", async () => {
    const claude = getRunner("claude")!;
    const ids = (await claude.listModels()).map((m) => m.id);
    for (const m of Object.values(claude.defaultModels)) assert.ok(m === "default" || ids.includes(m!), m);
  });
});
