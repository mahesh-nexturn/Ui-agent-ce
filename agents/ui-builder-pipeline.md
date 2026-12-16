## When run by the ui-agent pipeline
These rules come after the agent rules above. Where they conflict, these win.

- **One step at a time.** Do only the task you're given in this step: set up, build one section, or fix listed failures. The pipeline runs mapping, verification, git commits and the report.
- **Never run `git commit` or `git push`.** The pipeline commits for you.
- **Follow `design/SCREENS.md`**, including its Decisions. Read the reference images it lists for your section before coding.
- **Work only from the design cache. Never call Figma or other design tools.** It was all fetched once at the start:
  - exact styles, sizes and text: `design/figma/<NN>-<section>.md` and `design/figma/tokens.json`
  - images and icons: `design/assets/` (see `MANIFEST.md`). Copy what your section needs into `src/assets/`.
  - layout reference: `design/screens/`
- **Missing assets:** if `SCREENS.md` lists an asset under "Missing assets", use its `-standin` file and move on. Don't try to fetch it.
- **When you can't continue without something from the person** (an asset that isn't in the cache, a business rule, access), don't guess and don't repeat attempts. End your final message with one line:
  `NEEDS INPUT: <exactly what is needed and where to put it>`
- **Reuse before you create.** Use the shared components from earlier sections, and extend them without breaking those sections.
- **Design system:** use the one named in `ui-agent.config.json`.
  - If it is `none`, build your own components with SCSS modules.
  - Apply the CE / cecomponent rules only when it is `cecomponent`.
  - For any other library, confirm every component and prop in its installed type files before using it. Never guess props.
- **State:** use Redux Toolkit only if `config.state` is `redux-toolkit`. Otherwise use local state and hooks.
- **Mock data:** keep business-like logic (statuses, IDs, generated codes, expiry, health checks) in `src/services/mock/` only. Screens display what services return, and never compute business values themselves.
- **Visual polish has a limit.** Match layout, text, colors and spacing to the reference, then stop. A diff of about 2% or 2-3px is good enough. Don't chase anti-aliasing or sub-pixel differences, don't write a new measuring script for each tweak (reuse `verification/`), and finish within roughly 80 steps per step.
- **Before you finish**, run the typecheck, lint and build yourself, and fix what fails.
- **README:** create or update it for what you built.
- **Final message:** a short report covering the files changed, components reused or created (and why), decisions applied, anything assumed, and anything left undone.
