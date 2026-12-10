// Unit tests for the pipeline's pure helpers. Run: npm test
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { ModelUsage, Role } from "../src/runners/types.ts";
import { isTransient, isUsageLimit, needsInput, parseBuildOrder, renderUsage, usageCost } from "../src/pipeline.ts";

describe("needsInput", () => {
  test("finds a plain NEEDS INPUT line", () => {
    assert.equal(needsInput("Built the hero.\nNEEDS INPUT: the logo file"), "the logo file");
  });
  test("finds a bold NEEDS INPUT line", () => {
    assert.equal(needsInput("Done.\n**NEEDS INPUT:** final copy for the footer"), "final copy for the footer");
  });
  test("finds a bulleted NEEDS INPUT line", () => {
    assert.equal(needsInput("- NEEDS INPUT: enquiry endpoint URL"), "enquiry endpoint URL");
  });
  test("is case-insensitive", () => {
    assert.equal(needsInput("needs input: brand colours"), "brand colours");
  });
  test("returns undefined when nothing is needed", () => {
    assert.equal(needsInput("All checks passed. No input needed."), undefined);
  });
});

describe("isUsageLimit", () => {
  test("recognises plan and quota limits", () => {
    for (const msg of [
      "You've hit your usage limit. Upgrade to Pro",
      "insufficient_quota: You exceeded your current quota",
      "Your credit balance is too low",
      "purchase more credits to continue",
    ]) assert.ok(isUsageLimit(msg), msg);
  });
  test("ignores network errors and empty input", () => {
    assert.equal(isUsageLimit("getaddrinfo ENOTFOUND api.openai.com"), false);
    assert.equal(isUsageLimit(undefined), false);
    assert.equal(isUsageLimit(""), false);
  });
});

describe("isTransient", () => {
  test("network and service problems are worth retrying", () => {
    for (const msg of [
      "Reconnecting... 2/5",
      "stream disconnected before completion",
      "getaddrinfo ENOTFOUND api.openai.com",
      "read ECONNRESET",
      "socket hang up",
      "HTTP 503 Service Unavailable",
      "429 Too Many Requests",
      "Overloaded",
      "request timed out",
    ]) assert.ok(isTransient(msg), msg);
  });
  test("a usage limit is never treated as transient", () => {
    assert.equal(isTransient("You've hit your usage limit. Rate limit resets tomorrow"), false);
  });
  test("ordinary failures are not transient", () => {
    assert.equal(isTransient("TypeError: cannot read properties of undefined"), false);
    assert.equal(isTransient(undefined), false);
  });
});

describe("parseBuildOrder", () => {
  const md = [
    "# Screens", "", "## Build order", "",
    "1. Navigation", "2. **Hero** — headline and photo", "3) `About`", "4. Our approach - process steps", "",
    "## Shared parts", "1. Not a section",
  ].join("\n");
  test("reads the numbered list under Build order, in order", () => {
    assert.deepEqual(parseBuildOrder(md), ["Navigation", "Hero", "About", "Our approach"]);
  });
  test("stops at the next heading", () => {
    assert.ok(!parseBuildOrder(md).includes("Not a section"));
  });
  test("handles Windows line endings", () => {
    assert.deepEqual(parseBuildOrder(md.replace(/\n/g, "\r\n")), ["Navigation", "Hero", "About", "Our approach"]);
  });
  test("returns an empty list when there is no Build order", () => {
    assert.deepEqual(parseBuildOrder("# Screens\n\nNothing here"), []);
  });
});

describe("usageCost", () => {
  const u = { input: 1_000_000, cacheRead: 10_000_000, cacheWrite: 0, output: 100_000, reasoning: 0 };
  test("uses the cost the provider reports", () => {
    assert.deepEqual(usageCost("sonnet", { ...u, costUsd: 1.23 }), { usd: 1.23, source: "reported" });
  });
  test("is unknown without a reported cost or a price", () => {
    assert.deepEqual(usageCost("gpt-6.2-sol", u), {});
  });
  test("calculates from prices per 1M tokens", () => {
    const r = usageCost("gpt-6.2-sol", u, { "gpt-6.2-sol": { input: 2, cachedInput: 0.1, output: 10 } });
    assert.equal(r.source, "prices");
    assert.ok(Math.abs((r.usd ?? 0) - 4) < 1e-9); // 1M×$2 + 10M×$0.10 + 0.1M×$10 = $4.00
  });
  test("falls back to the input price when no cached price is given", () => {
    const r = usageCost("m", { ...u, cacheRead: 1_000_000, output: 0 }, { m: { input: 2, output: 10 } });
    assert.ok(Math.abs((r.usd ?? 0) - 4) < 1e-9);
  });
});

describe("renderUsage", () => {
  const steps: { role: Role; title: string; models: Record<string, ModelUsage> }[] = [
    { role: "screen-mapper", title: "map the design source", models: { "gpt-6.2-sol": { input: 100, cacheRead: 1000, cacheWrite: 0, output: 50, reasoning: 10 } } },
    { role: "ui-builder", title: 'build "Hero"', models: { "gpt-6.2-sol": { input: 200, cacheRead: 2000, cacheWrite: 0, output: 80, reasoning: 20 } } },
    { role: "reporter", title: "write agent-report.md", models: { "gpt-6-luna": { input: 10, cacheRead: 0, cacheWrite: 0, output: 5, reasoning: 0 } } },
  ];
  const md = renderUsage(steps);
  test("adds up the total row", () => {
    assert.match(md, /\| \*\*Total\*\* \| 310 \| 3,000 \| 0 \| 135 \(30\) \| 3,445 \| n\/a \|/);
  });
  test("has a row per step type and per model", () => {
    for (const label of ["screen-mapper", "ui-builder", "reporter", "gpt-6.2-sol", "gpt-6-luna"]) assert.match(md, new RegExp(`\\| ${label} \\|`));
  });
  test("lists every step, numbered", () => {
    assert.match(md, /\| 2\. ui-builder: build "Hero" \|/);
  });
  test("says which models have no price", () => {
    assert.match(md, /No cost for: gpt-6\.2-sol, gpt-6-luna/);
  });
  test("shows a cost and no warning when every model is priced", () => {
    const priced = renderUsage(steps, { "gpt-6.2-sol": { input: 2, cachedInput: 0.1, output: 10 }, "gpt-6-luna": { input: 0.1, output: 0.5 } });
    assert.doesNotMatch(priced, /No cost for/);
    assert.match(priced, /\| \*\*Total\*\* .*\| \$0\.00 \|/);
  });
});
