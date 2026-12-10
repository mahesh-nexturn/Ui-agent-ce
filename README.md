# ui-agent

Give it a design and an empty folder, and it builds a verified, responsive React app, using the AI you choose: **Claude**, **OpenAI Codex**, **GitHub Copilot** or **Gemini**.

```
npm run agent -- "<figma link | website URL | screenshots folder>" "<project folder>"
```

---

## 1. Install (once per computer)

| You need | How |
|---|---|
| **Node.js LTS** (20.19+ or 22.12+) | https://nodejs.org → LTS installer. Then open a **new** terminal. |
| **Git** | https://git-scm.com. Then run `git config --global user.name "Your Name"` and `git config --global user.email "you@company.com"`. |
| **At least one AI provider** | See step 2 |

Then get the tool and install it:

```
git clone <this repository's URL> ui-agent
cd ui-agent
npm ci
```

`npm ci` installs the exact versions in `package-lock.json`, so everyone runs the same tool. To update later, run `git pull` and then `npm ci`.

The install also **downloads Chromium** (about 150 MB, one time), which the agents use to capture websites and check the apps they build.
- If the download is blocked (offline, company proxy), the install still succeeds, and ui-agent uses your installed **Edge** (Windows) or **Chrome** (Mac/Linux) instead.
- To retry later: `npm run setup-browser`.
- To skip it: set `UI_AGENT_SKIP_BROWSER_DOWNLOAD=1` before installing.
- To force a browser: set `UI_AGENT_BROWSER` to `chromium`, `msedge` or `chrome`.

**Windows:** if npm says *"running scripts is disabled"*, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

## 2. Set up your AI (at least one)

Each person uses **their own** account. No credentials are stored in this repository.

### Claude
- Get an API key: https://console.anthropic.com → API Keys.
- Then either run `setx ANTHROPIC_API_KEY "your-key"` and open a new terminal, **or** copy `.env.example` to `.env` and fill it in.

### OpenAI Codex
- In this folder, run `npx codex login` and sign in with your ChatGPT account, **or** set `OPENAI_API_KEY`.

### GitHub Copilot (needs a Copilot plan)
```
npm install -g @github/copilot@1.0.119
copilot login
```
Or set `COPILOT_GITHUB_TOKEN` to a fine-grained token with the **Copilot Requests** permission.

### Gemini
```
npm install -g @google/gemini-cli@0.72.0
gemini
```
Running `gemini` once lets you choose **Sign in with Google**; type `/quit` afterwards. Or set `GEMINI_API_KEY` (from https://aistudio.google.com/apikey).

The versions shown are the ones ui-agent was tested with. `npm run doctor` warns if yours differ.

## 3. Figma access (only for Figma links)

When you run a Figma link, the tool asks which option to use:

1. **Official Figma MCP (recommended).** Sign in once with the tool you build with:
   - **Claude:**
     ```
     npm install -g @anthropic-ai/claude-code
     claude mcp add --scope user --transport http figma https://mcp.figma.com/mcp
     ```
     Then run `claude`, type `/mcp` → **figma** → **Authenticate**, then `/exit`.
   - **Codex:**
     ```
     npx codex mcp add figma --url https://mcp.figma.com/mcp
     npx codex mcp login figma
     ```
   - **Copilot:**
     ```
     copilot mcp add --transport http figma https://mcp.figma.com/mcp
     ```
     Then run `copilot`, type `/mcp auth figma`, then exit.
   - **Gemini:**
     ```
     gemini mcp add --scope user -t http figma https://mcp.figma.com/mcp
     ```
     Then run `gemini`, type `/mcp auth figma`, then `/quit`.
2. **Figma token:** Figma → Settings → Security → Personal access token. Turn on the **File content: Read** scope, or images, logos and icons can't be downloaded and the app gets stand-ins. Paste it when asked, or set `FIGMA_TOKEN`.
3. **Figma desktop app:** the app must be open, with a Dev or Full seat.
4. **Published website instead:** for when you have no Figma access.

You need at least **view access** to the Figma file.

- **Figma is read only once.** The first step saves the design data and every image to `design/figma/` and `design/assets/`. All later steps work from those files, which saves your Figma plan's limits. When a project is already mapped and saved, the Figma question is skipped.
- **Only the option you choose is used.** If you also registered the official Figma server in your AI tool, it's switched off for runs that use the token or desktop option.
- **ui-agent never changes your Figma file.** Tools that can edit, upload to or create Figma files are blocked in every AI.

## 4. Check your setup

```
npm run doctor
```

It shows which AI providers are ready, and how to fix anything missing.

## 5. Run

```
npm run agent -- "<design source>" "<project folder>" [--provider claude|codex|copilot|gemini] [--budget 50] [--max-turns 150] [--manual-git | --auto-git] [--retry-blocked] [--choose-models]
```

| Design source | Example |
|---|---|
| Figma frame | `"https://www.figma.com/design/<key>/<name>?node-id=2-2"` |
| Website | `"https://example.figma.site/"` |
| Screenshots | `"C:\designs\my-app-screens"` |

**First run on a project.** It asks:

- **Which AI** should build it. It shows which providers are ready on your computer.
- **Which model and effort** each step uses: recommended, one for all, or per step.
- **Which component library**: cecomponent, MUI, none or other. Auto-detected if one is already installed.
- **What kind of app** it is, and **what state management** to use.
- **Who commits to git:** **you** (the default; the agent only changes files) or **the agent** (a new `ui-agent/*` branch with one commit per section). `--manual-git` or `--auto-git` changes it later, and the choice is remembered.

The answers are saved in `ui-agent.config.json` in the project. `--provider` overrides the saved AI.

- The **project folder** should be **empty** for a new app, or be an existing React + Vite project with no uncommitted changes.
- **Start small:** try a single page first, with `--budget 15` for Claude.

## 6. Review the result

```
cd "<project folder>"
npm run dev              (open the URL it prints)
```

Then read **`agent-report.md`**. It's titled with the project's name and covers decisions, items pending the product owner, design inconsistencies, component-library issues, real vs mock, and the full verification table.

**If you commit yourself (manual git):** nothing was committed. Review the changes, then commit them your way:

```
git status
git diff
git add -A
git commit -m "Add ABC admin screens (generated by ui-agent)"
```

`design/` holds the screen map, the reference images and the progress file. Commit it if you want to keep or resume the work; it's safe to leave out otherwise.

**If the agent commits (auto git):** the work is on a `ui-agent/<time>` branch, with one commit per section. Run `git log --oneline` to see them, and merge the branch only once you're happy:

```
git checkout main
git merge ui-agent/<time>
```

---

## How it works

Your code runs the pipeline; the AI you choose does each step:

```
preflight → map → (set up design system) → for each section: build → verify → fix (≤2) → commit
          → final verification → agent-report.md
```

| Step | Agent | Writes |
|---|---|---|
| Map | `agents/screen-mapper.md` | `design/SCREENS.md`, `design/screens/*`, and the design cache: `design/figma/*`, `design/assets/*` |
| Build / fix | `agents/ui-builder.md` + `agents/ui-builder-pipeline.md` | `src/`, README, package files |
| Verify | `agents/ui-verifier.md` | `verification/` only; returns `Verdict: PASS / FAIL` |
| Report | `agents/reporter.md` | `agent-report.md` |

- **Git, progress, budget and resume are handled by code**, so they behave the same whichever AI you use. In manual-git mode, the code doesn't commit at all.
- **A section that still fails after 2 fix rounds** is committed as `wip` and marked **blocked**, with its failures saved in `design/blocked-<section>.md`. The run then continues with the next section.

## Models and effort per step (cost vs quality)

After you choose the AI, the tool asks how each step should run:

```
Models for OpenAI Codex (Codex SDK): how should each step run?
  1) Recommended (screen-mapper=default/medium, ui-builder=default/high, ui-verifier=default/medium, reporter=default/low)
  2) The same model and effort for every step
  3) Choose for each step
```

- **Recommended:** the strongest default model for writing code, with lighter settings for mapping, checking and the report. Start here.
- **Choose for each step:** pick a model from the AI's own list, then an effort level, for each step:

| Step | Job | Suggestion |
|---|---|---|
| `screen-mapper` | Reads the design, writes the plan | Mid-level model and effort. A bad map costs more in fixes than it saves. |
| `ui-builder` | Writes the code | Strongest model, high effort |
| `ui-verifier` | Runs the checks, reports results | Cheaper model, medium or low effort |
| `reporter` | Writes the summary | Cheapest model, low effort |

**What each AI offers:**

| AI | Model list | Effort |
|---|---|---|
| Claude | `opus`, `sonnet`, `haiku`, `fable` (always the latest of each family) | low → max |
| Codex | Its own catalog, with each model's description and supported effort levels | Per model |
| Copilot | `Auto`, or type a name (run `copilot` and type `/model` to see yours) | none → max (depends on the model) |
| Gemini | Its own list (e.g. Pro, Flash, Flash-Lite, Auto) | No effort setting |

- The choice is saved per AI in the project's `ui-agent.config.json` (`models` and `efforts`), so it's asked only once.
- **To change it later**, add `--choose-models` to the run command.
- Each run prints the models and efforts it uses at the start, and the tokens or cost at the end, so you can compare settings.

## Tokens and cost

`design/PROGRESS.md` shows the tokens used, updated after every step:

- **The total**, then a breakdown **by step type** (mapping, building, checking, report), **by model**, and for **every single step**.
- **Each row splits the tokens by type**, because each type is priced differently:

| Type | Meaning | Typical price |
|---|---|---|
| New input | Text sent to the model for the first time | Full input price |
| Cached input | Text re-sent and served from the provider's cache (instructions, files read earlier) | Much cheaper, often about a tenth |
| Cache writes | Text stored in the cache for reuse | Slightly above input (Claude) |
| Output (of which reasoning) | Text the model writes. Reasoning is its "thinking", billed as output. | Most expensive per token |

**Model vs effort:** the **model** sets the price per token. **Effort** changes how **many** tokens are used: higher effort means more reasoning tokens.

**Cost:**

- **Claude** reports its own cost estimate.
- **Codex, Copilot and Gemini** report tokens only. To see an estimate, add their prices (USD per 1 million tokens) to the project's `ui-agent.config.json`, copied from the provider's pricing page:

```json
"pricing": {
  "gpt-6.2-astra": { "input": 5.00, "cachedInput": 0.50, "output": 20.00 },
  "gpt-6.2-sol":   { "input": 1.00, "cachedInput": 0.10, "output": 4.00 }
}
```

(The numbers above are placeholders, not real prices.) Use the model names exactly as `PROGRESS.md` shows them. `cacheWrite` is optional.

- With prices set, `--budget` applies to these AIs too.
- **On a sign-in plan** (ChatGPT, Copilot, Google), you don't pay per token. Usage counts against your plan's limits instead, so watch the token totals. `agent-report.md` then shows tokens only, with no budget or dollar figure.

## Safety

- **Manual git (default):** the agent never commits or creates branches. It warns if the project already has uncommitted changes, because they would be mixed with its own.
- **Auto git:** it works on a new branch, refuses to start on uncommitted changes (except when resuming its own run), and commits each section.
- `git push` and `git commit` are always blocked inside every AI tool, in both modes.
- **Claude:** `--budget` in USD (default 50) stops the run; the cost estimate is shown at the end.
- **Codex, Copilot, Gemini:** usage counts against your own plan or key, and tokens are reported at the end. `--budget` applies only if you've added their prices (see *Tokens and cost*).
- `--max-turns` (default 150) limits each step: tool calls per step for Codex, Copilot and Gemini.
- **Codex** runs in a workspace-write sandbox: it may only change files inside the project folder.
- **Copilot** runs with all tools allowed except the blocked git commands, and its built-in GitHub tools turned off. Secret environment variables are hidden from its shell.
- **Gemini** runs in auto-approve ("yolo") mode, with a policy file that blocks the git commands.
- Tool servers (Playwright, Figma) are configured **for each run only**. Your own Copilot and Gemini settings aren't changed, and nothing is written into the project.
- Progress is saved in `design/PROGRESS.json`. **Run the same command again to resume.**
- Full logs go to `ui-agent/runs/` (git-ignored).
- Company designs and code are sent to the AI provider you choose. Make sure your organization allows that.

## Troubleshooting

| Message | Fix |
|---|---|
| `… not signed in` / `sign-in problem` / `API key not set` | See step 2, then open a new terminal |
| `Copilot CLI not found` / `Gemini CLI not found` | Install it globally (step 2). If it's installed somewhere unusual, set `COPILOT_CLI_PATH` or `GEMINI_CLI_PATH` to its entry file. |
| `Figma MCP is …` / `not registered for …` | See step 3, or choose the token option |
| Images or icons in the app are **stand-ins** | The Figma token lacked **File content: Read**, or your Figma plan hit its limit. The list is under *Missing assets* in `design/SCREENS.md`. Export those files from Figma and save them under the same names in `design/assets/`. |
| Codex says *usage limit reached* | Your ChatGPT plan's limit. Wait for it to reset and run the same command again, or add `--provider` to continue with another AI. |
| `The project has uncommitted changes` (auto git) | Commit or stash them first, or use `--manual-git` |
| `has no package.json but is not empty` | Use an empty folder, or an existing React + Vite project |
| Run stopped (budget, limit, crash) | Run the same command again to resume |
| A section is **blocked** | Read `design/blocked-<section>.md`. Fix the cause (or adjust `design/SCREENS.md`), then run the same command with `--retry-blocked` |
| Internet or service dropped mid-run | The run waits and retries each step 3 times (30s, 60s, 90s), then stops **without** marking anything as failed. Run the same command again when you're back online. |

## Tests

Before you commit a change to ui-agent itself:

```
npm run typecheck
npm test
```

`npm test` runs the unit tests in `test/` with Node's built-in test runner (no AI calls, no cost, a few seconds). They cover the pure logic: spotting usage limits and connection problems, `NEEDS INPUT` lines, the build order in `SCREENS.md`, token and cost tables, Figma server names and the read-only Figma tool list, and the runner list.

## Adding another AI provider

1. Create `src/runners/<name>.ts` implementing the `Runner` interface in `src/runners/types.ts`: `availability()`, `checks()` and `run()`.
2. Add it to the list in `src/runners/index.ts`.
3. Test it on the same designs as the others, and note the results in this README.

Only use runners from this repository or from trusted colleagues. A runner is code that runs with access to your files and credentials.

## Files

| File | Purpose |
|---|---|
| `agents/*.md` | Instructions for each step (shared by all providers) |
| `src/index.ts` | The command |
| `src/preflight.ts` | Setup questions (AI, Figma, library, app type), project scaffold, git branch |
| `src/pipeline.ts` | Runs the steps, commits, progress, budget, resume |
| `src/runners/` | One file per AI provider: `claude.ts`, `codex.ts`, `copilot.ts`, `gemini.ts` (plus `cli.ts` for command-line tools) |
| `src/doctor.ts` | `npm run doctor` |
| `src/env.ts` | Optional `.env` loading |
| `scripts/setup-browser.mjs` | Downloads Chromium after `npm install` (`npm run setup-browser` to retry) |
