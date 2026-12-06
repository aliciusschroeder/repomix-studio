# Handoff (state on 2026-11-11)

Everything is in this repository. Read `docs/DESIGN.md` first (behaviour, architecture, contracts), then this file.

## What exists and is verified
- **Engine** (`src/engine`, forked child process + worker thread): runs Repomix 1.19.0's own `searchFiles`
  over a cached file system, per-rule bitsets, token counts via `collectFiles`/`processFiles`/`TokenCounter`,
  transform measuring, verification against a plain Repomix run, pack runner. 220 tests incl. randomized
  parity against Repomix.
- **Host** (`src/host`): config discovery and comment-preserving edits (auto / manual / session), undo/redo,
  rules with switched-off lines, scope actions, `.repomixignore` edits, views with CSP, pack service
  (built-in, clipboard-only, terminal), status bar, native diff preview, all commands and context menus,
  28 extension settings (all wired; see `src/host/settingsModel.ts`).
- **UI** (`src/webview`, Preact): sidebar (all Repomix settings from `src/shared/catalog.ts`, tiers,
  tooltips, filter), Scope Editor tab (rules, virtual token tree, explain popover, insights: Largest, Types,
  Processing, Changes, Notes; treemap), compact scope lists in the sidebar.
- **Packaging**: `npm run package` builds an 8.4 MB VSIX (774 files; `.vscodeignore` prunes node_modules).
  `scripts/verify-vsix.mjs` and `scripts/smoke-vscode.mjs` both pass on it.
- Checks that pass: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test` (678 unit tests),
  `xvfb-run -a npx vscode-test` (26 integration tests, each on the minimum VS Code version from `engines.vscode`
  and on stable), `test/ui/e2e/scope.e2e.mjs`,
  `test/ui/e2e/flows.e2e.mjs` (tooltips, native diff, native context menu, clipboard pack) in the real editor.

## How to work here
- `npm ci`, then `node esbuild.mjs` (or `--only=host|engine|webview`, `--harness --outdir=<dir>`).
- Real VS Code tests download VS Code into `.vscode-test/` on first use (`@vscode/test-electron`). The
  integration tests fetch the minimum and stable; the smoke, end-to-end and screenshot scripts fetch stable
  (`--vscode=<version>` for the smoke script, `RS_VSCODE=<version>` for `test/ui`). Run one integration
  configuration with `npx vscode-test --label single@stable`. On Linux run under
  `xvfb-run -a -s "-screen 0 1600x1000x24"`; as root add `--no-sandbox` (scripts do). Windows has no virtual
  display, so there every configuration opens a visible VS Code window; prefer CI or WSL for full runs.
  **Profile/user-data paths must be short** (VS Code socket path limit 107 chars); integration tests take
  `REPOMIX_STUDIO_TEST_DIR=<short dir>`.
- E2E scripts take `--source=<a repo folder with a repomix.config.json> --work=<dir> --profile=<short dir>`.
  The session used a clone of github.com/yamadashy/repomix with extra include/ignore/level rules in its config.
- `test/ui/e2e/tour.mjs --readme=media/screenshots` regenerates the README screenshots.
- `scripts/snapshot.mjs` regenerates the harness scenario `real` (needs a `state.json` dumped by
  `test/ui/vscode-shots.mjs`).
- Harness screenshots: `node test/ui/shoot.mjs --view=editor --scenario=real --theme=dark --width=1400`.
- Commits: author is the repo owner (GitHub no-reply address), no co-author trailers, no session links.

## Still planned
1. **Independent final review(s)** in a fresh context, then fix findings. Focus: engine/host correctness and
   security (message validation, path containment, Restricted Mode), every setting honoured, UI/UX against the
   original brief, README accuracy.
2. Look at the light-theme and high-contrast results in the real editor (dark was reviewed in detail; the
   light tour ran but its screenshots were not inspected).
3. Tidy `docs/DESIGN.md`: section 7 is written as rules for parallel contributors; turn it into normal
   conventions and record the deviations (baseline kept in memory; rule rows use a second line in words;
   Shift+Enter opens the explanation in the tree).
4. Known rough edges: top-level "not included" tags are busy when an include list exists; rows do not pulse
   after insight actions; drag-and-drop rule reorder is untested (Alt+Up/Down is tested); explain details for
   default patterns and `.git/info/exclude` are found with picomatch (labels only); `input.processors` are not
   applied to preview token counts; names containing a backslash cannot be re-included via `.repomixignore`.
5. Platforms: verified by hand on Linux, Windows and a WSL (Ubuntu 24) remote window. CI runs the unit suite
   on Linux, Windows and macOS; integration tests run in CI on Linux only. The integration suite also passes
   on Windows when run locally (VS Code 1.105.0 and 1.149.0). macOS has no manual test yet.
6. Before publishing: confirm `publisher` (`aliciusschroeder` is an assumption), LICENSE copyright holder,
   Marketplace needs public image URLs (`--no-rewrite-relative-links` keeps README images relative, fine for a
   VSIX install), publish to Open VSX as well.
7. Optional: a `repomixStudio.ui.*` density setting, security-scan preview before packing, remote/skill
   options of the CLI are deliberately out of scope.
