# Repomix Studio: design

Repomix Studio is a VS Code extension that puts Repomix's configuration in the activity bar. Its main job is
choosing the include/ignore scope with instant feedback: which files are in, what they cost in tokens, and why.
This document is the source of truth for behaviour and for the contracts between the parts. The TypeScript
contracts live in `src/shared/` (`model.ts`, `protocol.ts`, `engineProtocol.ts`, `catalog.ts`).

## 1. Principles

1. **Repomix decides, we show.** Whether a file is in scope is never our own guess. The engine runs Repomix's
   own `searchFiles` (and through it globby, fast-glob and `ignore`) against a cached view of the file system.
   Token counts come from Repomix's `collectFiles`, `processFiles` and `TokenCounter`.
2. **Instant feedback.** Toggling a pattern line must update numbers without a visible wait. The engine keeps one
   bitset per rule, so most changes are set arithmetic.
3. **Progressive disclosure.** At rest the sidebar shows one number, one bar and one button. Everything else is
   a section that states its current value in one line while folded.
4. **Write through to the real config.** Changes land in `repomix.config.json`, with comments preserved, so the
   CLI and teammates see the same thing. Nothing important lives in a private store.
5. **Uncertain behaviour is a setting.** Every judgement call is an extension setting (`repomixStudio.*`, see
   `package.json`), never a hard-coded choice.
6. **Native first.** Theme colours only, codicons, VS Code's own diff editor, context menus, progress and
   status bar. The webview exists because the scope UI needs a tab and a token-weighted tree.

## 2. Architecture

```
extension host (dist/extension.mjs, ESM)          webviews (dist/webview.js + .css)
  Studio controller ── state ───────────────────────▶ sidebar view  (repomixStudio.panel)
  ConfigStore (jsonc edits, undo, session changes)  ▶ Scope Editor tab (repomixStudio.scopeEditor)
  EngineClient ──IPC──▶ engine process (dist/engine.mjs, ESM, forked with ELECTRON_RUN_AS_NODE)
  PackService  ──IPC──▶ pack runner     (same bundle, argv[2] === 'pack', one process per pack)
                         └─ worker thread (dist/metricsWorker.mjs): read, process, tokenize
```

- `repomix@1.19.0` is a normal dependency that ships unbundled in `node_modules/`. Only the engine imports it.
  Repomix needs Node 22+; the extension host of VS Code 1.105+ provides that.
- The host never blocks on file work. It forwards engine events to whichever webviews are open and keeps the
  latest universe, scope and token arrays so a newly opened webview gets them at once.
- Webviews are stateless projections. On load a webview posts `{type:'ready'}` and receives `init`. UI-only
  state (open sections, expanded folders, sort, filter, baseline) lives in `vscode.setState`.

### Data flow for one toggle

1. Webview posts `rule.toggle`.
2. Host edits the config text (jsonc-parser), writes it (auto mode), derives `Rule[]`, posts `state`.
3. Host calls `engine.configure({rev, config, rules})`.
4. Engine recomputes sets and flags (set arithmetic, a few glob runs for changed patterns), emits `scope`.
5. Host forwards `scope`; webviews recompute totals from their arrays.
6. In the background the engine re-runs the real `searchFiles` on disk and emits `status.verify`.

## 3. Repomix 1.19 facts the product is built on

Verified against the package source (full notes are in the research report this design was written from).

**File search** (`lib/core/file/fileSearch.js`): one globby 16 call per root with
`{cwd, ignore, gitignore: useGitignore, ignoreFiles: ['**/.ignore'?, '**/.repomixignore'], dot: true,
followSymbolicLinks: false, onlyFiles: true}`.

- `include`: globs, empty means `**/*`. Repomix escapes `( ) [ ]` and doubles backslashes, so paths such as
  `app/(site)/[id]/page.tsx` work and character classes do not. A leading `!` makes globby treat the entry as an
  exclusion for the include patterns before it (undocumented). `*.ts` matches the root folder only.
- Ignore sources applied as **fast-glob ignore globs** (nothing can re-include what they exclude):
  the 86 default patterns (`ignore.useDefaultPatterns`), the output file path (and `name.N.ext` split parts),
  `ignore.customPatterns`, and the lines of `<root>/.git/info/exclude` (`ignore.useGitignore`).
  Patterns pass through `expandIgnorePattern`: a trailing `/` is dropped, `**/x` becomes `**/x/**`, and for
  wildcard last segments both forms are kept. globby then turns a pattern that names an existing directory into
  `dir/**`. These are globs, not gitignore syntax: `docs` and `*.log` match at the root only.
  Custom patterns starting with `!` are skipped with a warning. On Windows, globby does not honor `\[`, `\]` or a
  leading `\!` (the pattern matches nothing), while `\(`, `\{`, `\+` and a `\!` later in the pattern still work.
  The generated patterns therefore write `[[]`, `[]]` and `@(!)` for those characters (`escapeGlob`).
- Ignore sources applied with **gitignore semantics** (one combined `ignore` matcher, last match wins,
  negation works): `.gitignore` files below the root and in parents up to the Git root (`useGitignore`),
  `.ignore` files (`useDotIgnore`), `.repomixignore` files (always on). A `!` line in `.repomixignore` can
  re-include a file that `.gitignore` excludes, unless a parent directory is excluded.
- Patterns that target `.gitignore` / `.ignore` / `.repomixignore` themselves are applied after the search
  with minimatch, so those files are still read as rule sources.
- Symbolic links are never followed and never packed.
- After the search, `collectFiles` skips content for binary files (by extension, then by content), files over
  `input.maxFileSize` and undecodable files. Skipped files still appear in the directory tree.
- Config discovery: only in the folder Repomix runs in, first match of
  `repomix.config.{ts,mts,cts,js,mjs,cjs,json5,jsonc,json}`; a global config is used only when no local one
  exists. All JSON flavours are parsed with JSON5. `mergeConfigs(cwd, fileConfig, cliConfig)` applies defaults
  and validates (valibot); unknown keys are dropped silently.

**Processing order per file** (`processFiles`): file processors, remove comments, compress (Tree-sitter,
chunks joined with `⋮----`), truncate base64, remove empty lines (only for extensions with a comment
manipulator), trim, line numbers (not for files at level compress). `output.patterns` sets a per-file level:
first matching minimatch pattern wins (`directoryStructureOnly` > `compress` > full), otherwise
`output.compress` decides.

**Token counts**: `TokenCounter(encoding)`, `await init()`, `countTokens(processedContent)`. Per-file counts
are taken on processed content without the output wrapper. The packed total adds the wrapper (summary, tree,
tags), so the panel's "tokens in files" is slightly below the final total; the pack result shows the real total.

**Library entry points used**: `mergeConfigs`, `loadFileConfig`, `searchFiles` (with its injectable `deps`),
`collectFiles`, `processFiles`, `TokenCounter`, `pack`, `defaultIgnoreList`, `setLogLevel`. Internals loaded by
file path from the bundled package (pinned version, guarded by tests): `lib/core/file/fileLevelResolve.js`
(`resolveFileLevel`), globby's `ignore.js` (`getIgnorePatternsAndPredicateSync`), `utilities.js`
(`findGitRootSync`).

## 4. Engine (`src/engine/`)

The engine is a long-lived child process for one root folder. It answers the methods and emits the events
declared in `src/shared/engineProtocol.ts`.

### 4.1 Loading Repomix (`repomixAdapter.ts`)

- Resolve the package entry with `import.meta.resolve('repomix')`, import it, and resolve its own dependencies
  with `createRequire(entryPath)`: `globby` (plus `ignore.js` and `utilities.js` next to its entry),
  `fast-glob`, `minimatch`, `picomatch`. Never import these by bare name from engine code.
- Expose one object with the public API, the internals listed in section 3 and the package version.
- Call `setLogLevel(-1)`; Repomix logs must not reach stdout.

### 4.2 Cached file system (`snapFs.ts`)

`SnapFs(root)` is a read-through cache of directory listings and of the small text files the search reads
(`.gitignore`, `.ignore`, `.repomixignore`, `.git/info/exclude`, a `.git` worktree file).

- Offers both shapes globby and fast-glob need, backed by the same cache: callback style (`readdir(path,
  {withFileTypes}, cb)`, `stat`, `lstat`), sync (`readdirSync`, `statSync`, `lstatSync`, `readFileSync`) and
  `promises.{stat,lstat,readFile,readdir,realpath}`. Dirents and stats are tiny objects with the seven
  `isXxx()` methods.
- `stat` of a path whose parent listing is cached is answered from the cache; anything else (parents above the
  root, uncached parents) goes to the real fs. Paths outside the root always go to the real fs.
- **Frozen mode**: `readdir` of an uncached directory returns `[]` and records the directory in `frontier`
  instead of touching the disk. Sync methods are only used in frozen mode.
- **Limit**: once the cache holds more than `maxFiles` entries, further uncached `readdir` calls return `[]`
  and set `limitExceeded`.
- `invalidate(paths?)`: drop listings and texts for the given absolute paths and their parent listings, or
  everything.

### 4.3 Scope evaluation (`scope.ts`)

Terms: **U** = universe, every entry (file, folder, symlink, other) of every cached directory, sorted so that
a folder is followed directly by its subtree (compare paths with `/` ordered before every other character).
Bitsets are over U indices (`src/shared/bits.ts`).

All glob runs go through Repomix's real `searchFiles(root, cfg, undefined, false, deps)` with injected `deps`:
`stat/readdir/readFile/realpath` from SnapFs, `checkDirectoryPermissions` stubbed to readable, and a `globby`
wrapper that (a) passes `fs: snap`, (b) may override options (`onlyFiles: false, objectMode: true`,
`gitignore: false`, `ignoreFiles: []`), (c) records the raw entries. Frozen runs use `globbySync`.

**Scan** (live, async), run when there is no universe, after `rescan`, or when a bulk input changed
(`useGitignore`, `useDotIgnore`, `useDefaultPatterns`, resolved output path, `splitOutput`):
run `searchFiles` with the merged config but `include: []` and `customPatterns: []`, `onlyFiles: false`.
This reads exactly the directories the bulk sources do not prune. Then stat all files (concurrency ~64) for
`sizes` and mtimes, build U and emit `universe`. Folders that were listed but never read get `R_UNSCANNED`.

**Per-source sets** (frozen, sync, cached by pattern text and universe rev). `C` = candidates = result of a
run with no ignore source at all (files and folders fast-glob can see).

| Set | Run | Result |
|---|---|---|
| `inc(list)` | `include: enabled include patterns`, every ignore source off, `output.filePath: ''` | files in the result (all files of C when the list is empty) |
| `ign(p)` per custom line | `include: []`, `customPatterns: [p]`, everything else off | `C` minus survivors |
| `defaults` | only `useDefaultPatterns` | `C` minus survivors |
| `gitExclude` | only `useGitignore`, wrapper forces `gitignore: false, ignoreFiles: []` | `C` minus survivors |
| `outputFile` | only the real `output.filePath` / `splitOutput` | `C` minus survivors |
| ignore files | globby's `getIgnorePatternsAndPredicateSync(patterns, {cwd: root, fs, ignore: [], followSymbolicLinks: false}, includeParents = useGitignore)` with `patterns = [useDotIgnore && '**/.ignore', '**/.repomixignore', useGitignore && '**/.gitignore']`; test every entry of C with the returned `matcher` (folders with a trailing separator) | entries with `ignored`; the matched `rule` maps back to a file and line, which decides between `R_GITIGNORE`, `R_DOTIGNORE` and `R_REPOMIXIGNORE` |

"Everything else off" means `useGitignore/useDotIgnore/useDefaultPatterns: false`, and the wrapper strips
`ignoreFiles` (Repomix always adds `**/.repomixignore`).

**Compose** flags per entry (`R_*` in `model.ts`): symlink → `R_SYMLINK`; other kinds → `R_SPECIAL`; files not
in `inc` → `R_INCLUDE_MISS`; entries in an enabled `ign(p)` → `R_CUSTOM`; `defaults`, `gitExclude`,
`outputFile` and the ignore-file bits when their source is enabled. A file is in scope when
`(flags & EXCLUDE_MASK) === 0`. Levels: `resolveFileLevel(path, merged.output)` per file.

**Rule sets** sent with `scope` (`ScopeData.rules[id] = {match, effect}`):

- include rule: `match` = files matched by the pattern alone (for a `!x` line: files matched by `x`).
  `effect` = files whose scope state flips when the line is toggled =
  `(inc(with) xor inc(without))` restricted to files with no ignore bit.
- ignore rule: `match` = `ign(p)`. `effect`, enabled = files in `inc` whose only ignore reason is this line;
  disabled = files currently in scope that `ign(p)` contains.
- level rule: `match` = files minimatch matches (`{dot: true}`); `effect` = files whose level changes when the
  line is toggled.
- sources (`ScopeData.sources`): `match` = entries the source excludes; `effect` = files in `inc` for which
  that source is the only reason.

Emit `scope` with `configRev` and `SourceInfo[]` (ignore files found, rule counts, enabled state).

**Verify** (when `options.verify`): about one second after the last `configure`, run the real
`searchFiles(root, merged)` on disk (no SnapFs) and compare its file list with the files in scope. Equal →
`verify: 'ok'`. Different → rescan once (a stale cache is the usual cause); still different →
`verify: 'mismatch'` with up to 20 sample paths each for `missing` (Repomix packs it, we do not show it) and
`extra`. Only one verification runs at a time, and a result for an outdated `configRev` is dropped.

**preview**: sets for a hypothetical rule (`match`, and `effect` = files whose state would flip if the rule
were added, or if `replaceId` were replaced by it). Must not touch the disk (frozen).

**explain**: flags, token state and for each reason the detail (`ReasonDetail`): rule id and pattern for custom
and include lines, ignore file plus 1-based line and pattern for ignore-file rules, the default pattern that
matched, and `via` when an ancestor folder is what the rule matched. `siblings[ruleId]` = number of other files
that would come back if that custom rule were switched off.

### 4.4 Tokens (`metrics.ts` on the main thread, `metricsWorker.ts` in a worker thread)

- Every file gets a processing signature: level plus the five processing flags plus the encoding. Token counts
  are cached per file by `(size, mtimeMs, signature)` and persisted to `cacheFile` (debounced, capped).
- After each `scope`, queue files that lack a count for their current signature: files in scope first, then
  files out of scope (`countExcluded: 'exact'`, files over 1 MiB estimated; with `'estimate'` all of them are
  estimated as `ceil(size / 3.7)` with state `T_ESTIMATE`).
- The worker receives batches (about 200 files or 8 MB; larger batches when compress or comment removal is on)
  and runs Repomix's `collectFiles`, then `processFiles`, then `TokenCounter.countTokens`. Files `collectFiles`
  skips come back with their reason (`T_SKIP_*`). Files at level tree-only count 0.
- Emit `tokens` at most every 250 ms while counting and once at the end; `status.counting` reports progress for
  files in scope.
- A newer `configure` cancels queued work for signatures that are no longer needed.

**measure**: for a transform, count the files in scope with that one option flipped (cache first), then emit
`transform` with `offTokens`, `onTokens`, the number of files that differ and the 50 most affected files.
With `autoMeasureMaxFiles > 0` and at most that many files in scope, all five transforms are measured
automatically after counting finishes, lowest priority, cancelled by any change.

**processed**: one file through `collectFiles` + `processFiles` for a diff preview (`variant: 'current'`, or
one option toggled).

### 4.5 Pack runner (`packRunner.ts`)

Started as `engine.mjs pack`. Receives one `PackRequest`, runs
`pack([root], mergeConfigs(root, config, cli), progress)` where `cli` forces `output.copyToClipboard: false`
(the host copies), applies `outputPathOverride`, and sets `enableFileProcessors` when allowed. Sends `progress`
(ANSI stripped), then `done` with a `PackRunResult`, or `error` with validation issues. The host cancels by
killing the process.

### 4.6 Engine quality bar

- Unit tests (`test/unit/engine/`): parity of the composed scope against the real `searchFiles` on fixture
  trees that cover nested ignore files, negations, `.git/info/exclude`, symlinks, a parent `.gitignore` above
  the root, root-only patterns, include negation, control-file patterns, bracket paths, split output; plus a
  randomized differential test (random trees, random patterns, a few hundred cases, seeded).
- The engine must stay responsive: no synchronous stretch longer than about 200 ms on a 20k-file tree.

## 5. Host (`src/host/`)

Activation is lazy: the engine starts when a webview becomes visible, or at activation when
`repomixStudio.scan.onStartup` is on. `workspaceContains:repomix.config.*` activates the extension for the
status bar only.

### 5.1 Root and config (`roots.ts`, `configStore.ts`, `configEdit.ts`)

- **Root** = the folder Repomix runs in. Default: first workspace folder. Candidates: every workspace folder
  and every folder that contains a `repomix.config.*` (found with `findFiles`, `node_modules` excluded, capped).
  The choice is stored per workspace. `Use Folder as Repomix Root` picks any folder.
- **Source**: the first existing config file by Repomix's priority. Report lower-priority files as
  `source.shadowed`. No local file: use the global config (`$XDG_CONFIG_HOME/repomix`, `~/.config/repomix`,
  `%LOCALAPPDATA%\Repomix`) as a read-only base, else `kind: 'none'`.
- **Formats**: `.json` / `.jsonc` are edited in place with `jsonc-parser` (`modify` + `applyEdits`, formatting
  from the document's indentation, comments preserved). `.json5` is edited the same way when jsonc-parser can
  parse it without errors, otherwise it is read-only (`readonlyReason: 'json5'`). Script configs are read-only
  and are loaded through the engine (`loadScriptConfig`) in trusted workspaces only
  (`readonlyReason: 'untrusted'` otherwise). Reading always uses `JSON5.parse`.
- **Edits** are config operations applied to text by a pure function (`configEdit.ts`, unit-tested):
  set / remove a key (removing prunes parent objects that become empty), insert / replace / remove / move an
  array element. With `config.keepDefaultValues` off, setting a value equal to Repomix's default removes the key.
- **Where edits go**
  - editable file + `writeMode: auto`: apply through a `WorkspaceEdit` on the document, then save.
  - editable file + `writeMode: manual`: staged text; the effective config and previews use it; `Save` writes
    it, `Discard` drops it. `pending = {mode: 'manual', count}`.
  - no file: `config.createFile` decides. `ask`: one modal choice (Create file / Keep for this session);
    `always`: create `config.newFileName` (with `$schema` when `config.addSchemaReference`); `never`: session.
  - read-only source or session: changes are kept as a session overlay per root (workspace state) and apply to
    runs from the panel. `pending = {mode: 'session', count}`; the UI offers `Create config file` (no file) or
    `Copy as JSON` (read-only).
- **Undo / redo**: a bounded stack of snapshots (config text, session overlay, switched-off rules,
  `.repomixignore` text). Any external change to the config file clears it.
- External edits to the config file (watcher on the nine file names) reload the source.

### 5.2 Rules (`rules.ts`, pure)

`Rule[]` is derived from the effective config plus the switched-off rules remembered per root (workspace state
when `scope.rememberDisabledPatterns`, otherwise memory only). Ids stay stable across edits. Display order per
list is kept: switching a rule back on re-inserts it at its old position. Hints come from
`lintPattern` (`src/shared/patterns.ts`). A hint can be dismissed on one rule (`hintDismissals.ts`: kept per
root in workspace state, keyed by list, pattern and hint code, so editing the pattern shows it again; the
command Show Dismissed Hints Again clears them). Whole kinds of hints are hidden with `scope.hiddenHints`,
also while typing; after three dismissals of one kind in a session and root, the host offers to add it there.

### 5.3 Scope actions (`scopeActions.ts`, pure)

Turns an `ExplainRaw` into `ScopeAction[]` and executes an action by id.

Exclude (entry in scope):
1. An include line equal to the entry's own pattern exists → `Remove include pattern` (primary).
2. Otherwise per `scope.excludeTarget`: add `ignorePatternFor(path)` to `ignore.customPatterns` (primary), or
   add `/path` to `.repomixignore` (primary); the other target is offered as a secondary action.
3. Files: `Ignore every *.ext file`, `Ignore this name in every folder`. Any entry: `List in tree only`,
   `Compress`.

Include (entry out of scope), by reason:
- custom line that is exactly this entry's pattern → `Remove ignore pattern`; broader line → `Switch off
  "pattern"` with the number of other files that return.
- no include pattern matches → `Add include pattern`.
- `.gitignore` / `.ignore` rule → `Re-include in .repomixignore` (`!/path`; when a parent folder is ignored,
  write the chain `!/a/`, `/a/*`, `!/a/b/`, `/a/b/*`, `!/a/b/file`), and `Switch off .gitignore rules`.
- `.repomixignore` rule → `Remove line` when it is exactly this entry, else `Open .repomixignore`.
- default pattern → `Switch off default patterns`, and `Customize default patterns` (turn defaults off and copy
  the other 85 into `ignore.customPatterns`).
- symlink, special file, output file: explanation only.

Exactly one blocker with a narrow fix → that action is `primary` and a tree tick applies it directly, followed
by a toast with Undo. Otherwise the host answers `tree.toggle` with an `explain` message and the UI shows the
choices.

### 5.4 Views (`views.ts`)

- `WebviewViewProvider` for `repomixStudio.panel`, one `WebviewPanel` `repomixStudio.scopeEditor` (revealed if
  it exists, restored by a serializer). No `retainContextWhenHidden`.
- HTML: `<body data-view="sidebar|editor">` with `<div id="root">`, `codicon.css`, `webview.css`, `webview.js`
  from `dist/`. CSP: `default-src 'none'; style-src ${cspSource}; font-src ${cspSource}; img-src ${cspSource}
  data:; script-src 'nonce-…'`. `localResourceRoots: [dist]`.
- Every message from a webview is validated by `type` before use. Paths from the webview are resolved against
  the root and must stay inside it.
- Context menus are native (`webview/context` in `package.json`). The UI sets
  `data-vscode-context='{"webviewSection":"rsFile|rsDir|rsRule","preventDefaultContextMenuItems":true,
  "rsPath":…,"rsIncluded":…,"rsHasExt":…,"rsRuleId":…,"rsRuleList":…}'`; commands `repomixStudio.ctx.*`
  receive that object.

### 5.5 Pack (`packService.ts`)

- Built-in runner: fork the pack runner, show stage text in the panel and view-scoped progress, cancel by
  killing. On success build `PackResultSummary`, copy to the clipboard when the mode or the config asks for it
  (`env.clipboard`), apply `pack.afterPack`, notify per `pack.notification`, flag `overBudget`.
  `clipboard` mode writes to a temp file in global storage and deletes it afterwards.
- Terminal runner: `pack.terminalCommand --config <file>` in an integrated terminal; session changes are
  written to a temp config in global storage first.
- Restricted Mode: packing is disabled with a clear message and a `Manage Workspace Trust` action.

### 5.6 Everything else

- `preview.ts`: `TextDocumentContentProvider` for `repomix-studio-preview:`; `diff` opens
  `vscode.diff(fileUri, previewUri, "name: original ↔ processed")`.
- `statusBar.ts`: one left-aligned item, `$(package) 182k`, tooltip with files, tokens, budget and commands.
  Uses the last known numbers until a scan ran. Hidden when `statusBar.enabled` is off.
- File watching (`scan.watchFiles`): one watcher on the root, events coalesced for 400 ms, forwarded to
  `engine.rescan({paths})`; more than 500 paths → full rescan.
- Context keys: `repomixStudio.active`, `.packing`, `.hasConfigFile`, `.hasOutput`.
- Engine lifecycle: started on demand, restarted on crash (max three times in a minute), stopped ten minutes
  after the last webview closed.
- Log: `LogOutputChannel` "Repomix Studio".

## 6. UI (`src/webview/`)

Preact with signals, one bundle for both views. No UI library; primitives live in `src/webview/ui/`.

### 6.1 Design language

The subject is weight: tokens are what a scope weighs. One motif carries that through the whole UI, the
**weight bar**, and everything around it stays as quiet as VS Code's own Settings editor.

- **Colour**: theme variables only. Surfaces: `--vscode-sideBar-background` (sidebar),
  `--vscode-editor-background` (tab). Text: `--vscode-foreground`, `--vscode-descriptionForeground`,
  `--vscode-disabledForeground`. Hairlines: `--vscode-widget-border` with `--vscode-contrastBorder` in high
  contrast. Weight palette for top-level folders: `--vscode-charts-blue, -green, -yellow, -orange, -purple,
  -red`, assigned by alphabetical order of the top-level entry so colours do not jump when numbers change;
  loose root files use `--vscode-charts-foreground`. Gains and losses: `--vscode-gitDecoration-addedResource
  Foreground` / `-deletedResourceForeground`. Out-of-scope rows: `--vscode-gitDecoration-ignoredResource
  Foreground`. Warnings and errors: `--vscode-editorWarning-foreground`, `--vscode-editorError-foreground`.
  No hard-coded colours, no gradients, no shadows except VS Code's own widget shadow on popovers.
- **Type**: `--vscode-font-family` at `--vscode-font-size` (13px). Secondary text 12px, small print 11px.
  Patterns and paths use `--vscode-editor-font-family` at 12px, because they are code. Numbers use
  `font-variant-numeric: tabular-nums`. The one large element is the token total in the sidebar (22px, weight
  400). Section titles are sentence case, 13px, weight 600. No uppercase labels, no letter-spacing tricks.
- **Density**: rows are 22px like native lists; form rows 26px; 8px horizontal padding in the sidebar (reset
  VS Code's default 20px body padding), 12px in the tab.
- **Weight strip**: a 6px bar under the totals, segmented by top-level folder, widths proportional to tokens in
  scope. With a budget, the strip fills against it and the rest is empty track; over budget the bar is full and
  an error-coloured cap shows the overflow. Hover a segment for name, tokens and share; click reveals the folder
  in the tree. Tree rows carry the same idea as a thin bar whose length is the row's share of its largest
  sibling.
- **Motion** answers actions only: totals count to their new value (150 ms), bars resize (150 ms ease-out), rows
  touched by a toggle pulse once. Nothing animates on load. Everything is off under `body.vscode-reduce-motion`
  or when `prefs.animations` is false.
- **Copy**: sentence case, plain verbs, no trailing arrows, no middle dots between facts (use layout instead).
  One name per action everywhere: Pack, Exclude, Include, Switch off, Remove. Errors say what happened and what
  to do next.
- **Accessibility**: every control reachable by Tab, visible focus (`outline: 1px solid
  var(--vscode-focusBorder); outline-offset: -1px`), ARIA roles for tree, tabs, switches and tooltips, tooltips
  open on focus as well as hover and close with Escape, high-contrast themes get borders where colour alone
  carried meaning.

### 6.2 Foundation

- `main.tsx`: reads `document.body.dataset.view`, creates the store, renders `App`.
- `state/store.ts`: signals for `state` (`StudioState`), `universe`, `scope`, `tokens` (typed arrays wrapped
  from the wire buffers), `toasts`; `post(message)`; request helpers that pair `reqId`s (`explain`, `preview`,
  `tree.toggle`); UI state persisted with `vscode.setState`.
- `state/derive.ts`: totals (files and tokens in scope, skipped, pending/estimated flags), tokens per top-level
  entry, top N files, plus (scope editor) the tree model.
- `ui/`: `Icon`, `Tooltip` and `InfoTip`, `Checkbox`, `Switch`, `Button`, `IconButton`, `TextInput`,
  `TextArea`, `NumberInput`, `BytesInput`, `Select`, `Segmented`, `Menu`, `Collapsible`, `Toasts`, `Num`
  (animated number), `WeightStrip`.
- `harness/`: `index.html` + `harness.ts` run the same bundle in a browser against a mock host
  (`?view=sidebar|editor&theme=dark|light|hc-dark|hc-light&scenario=<name>`). `harness/themes/*.css` are real
  VS Code 1.146 webview variables. The mock host implements the protocol well enough to click through:
  it applies `set`, rule and source messages to its mock state and recomputes mock scope data.
  `test/ui/shoot.mjs` drives headless Chrome (`playwright-core`, `/usr/bin/google-chrome`) and writes
  screenshots to `test/ui/shots/`.

### 6.3 Sidebar

Top to bottom:

1. **Source line**: root name (a picker when there are other candidates) and the config file name as a link
   that opens it. `No config file` with `Create` when there is none. A lock icon and one sentence when the
   source is read-only. Shadowed config files are named.
2. **Scale**: token total (prefixed `≈` while counting or when estimates are included), file count, the weight
   strip, and one caption: budget usage (`91% of 200,000`), or counting progress, or the tokenizer name.
3. **Actions**: `Pack` (primary, with a menu: Pack to file, Pack to clipboard, Pack to file and clipboard, Pack
   in terminal) and `Scope editor`. While packing the button reads `Cancel` and the caption shows the stage.
4. **Pack result** (after a pack): `Packed 182,412 tokens into repomix-output.xml` with Open, Copy, Reveal;
   one line each for files removed by the secret scan, an exceeded budget, and a stale result.
5. **Pending bar** when `pending.count > 0`: manual → `3 unsaved changes` Save / Discard; session → `3 changes
   apply to this session only` with `Create config file` or `Copy as JSON`.
6. **One banner at most**, by priority: no folder open; config could not be read (message, Open file);
   engine error (Restart, Show log); scan limit reached; preview differs from Repomix; Restricted Mode note.
7. **Filter** (search field, hidden until the search icon or Ctrl/Cmd+F): filters settings across all sections
   by label, key, help and keywords; a `Changed` toggle shows only settings that differ from the default.
8. **Sections** from `SECTIONS` in the catalog. Header: chevron, title, the section's one-line summary in
   muted text, and a dot with the number of changed settings. Scope is open on first use; open state persists.
   Inside a section: essential settings, then common ones, then `Show n more` for advanced settings. A changed
   advanced setting is always visible. With `prefs.showAdvanced` nothing is folded.
9. **Setting row**: control and label, an info icon at the end of the row (visible on hover and focus) whose
   tooltip shows the help text and, in small print, the default, the config key and the CLI flag, plus a docs
   link. A changed setting shows a reset button. `note()` text and validation issues render under the row.
   Processing toggles show the measured saving next to the label (`−38%`, or a `Measure` link) and a `Preview`
   link that opens the transforms view of the scope editor.
10. The **Scope** section renders `scope/ScopeCompact` followed by the catalog settings of that section.

Controls by `ControlKind`: toggle → checkbox; segmented; select; text; multiline (auto-growing, commits on
blur); number; bytes (number plus KB/MB unit, stores bytes); path (text field that suggests matching paths
from the universe while typing); budget (number, preset chips from `BUDGET_PRESETS`, clear); tokenTree (off / on / minimum tokens);
processors (list of pattern, command, timeout, on error; add and remove).

### 6.4 Scope editor (tab) and `ScopeCompact` (sidebar)

Layout of the tab: a header band (root, totals, weight strip, change against baseline, Undo/Redo), then three
resizable columns: **Rules**, **Files**, **Insights**. Below 900px Insights moves under Files; below 640px the
three become tabs.

**Rules** (also the core of `ScopeCompact`):
- Include, Ignore and Detail levels lists. Row: checkbox (switch on/off), pattern in the editor font (click or
  F2 to edit, Enter commits, Escape cancels), then the rule's impact: for include `+files, +tokens` it adds,
  for ignore what it removes; a second, muted figure when the rule matches more than it changes
  (`matches 140, changes 12`). Hints render under the row with their one-click fix. Rows can be reordered by
  drag or Alt+Up/Down. Hover or focus highlights the matching rows in the tree; `Show only files this pattern
  matches` filters the tree.
- Add row: a text field per list. While typing, the engine `preview` result shows `would remove 120 files,
  41.2k tokens` and the hints from `lintPattern`; Enter adds; pasting several lines adds several rules.
- Sources: `.gitignore`, `.ignore`, default patterns as switches bound to their config keys, `.repomixignore`
  (Open or Create), `.git/info/exclude`, the output file. Each shows how many files it hides and how many of
  those it alone hides; ignore files are listed with rule counts and open on click. The default pattern list
  can be unfolded (read-only, from `DEFAULT_IGNORE_PATTERNS`).

**Files**:
- Virtualized tree (`role="tree"`, roving tabindex, arrows, Home/End, type-ahead, Space toggles, Enter opens).
  Row: twistie, tri-state checkbox, file icon (codicon by kind), name, level badge (`C`, `T`) when not full,
  reason tag for out-of-scope rows (`.gitignore`, `default`, `ignore`, `not included`, `symlink`, `binary`,
  `too large`), tokens right-aligned, weight bar. Folder tokens are the sum of files in scope; a muted second
  figure shows the total when part of the folder is out of scope.
- Toolbar: filter by name or path, view (All, In scope, Out of scope, Changed since baseline), sort (Name,
  Tokens), expand/collapse all, Tree or Map.
- Ticking a row posts `tree.toggle`. Either the change is applied (toast with Undo) or an explain popover opens
  at the row with the reasons and the available actions.
- **Map**: squarified treemap of files in scope, sized by tokens, coloured by top-level folder, click to zoom
  into a folder, breadcrumb to zoom out, same context menu as the tree.

**Insights** (tabs):
- **Largest**: files in scope by tokens, with share and bar; switch to folders; hover actions Exclude, Compress,
  Open, Reveal in tree.
- **Types**: tokens by file extension with one-click `Ignore **/*.ext`; a short list of suggestions when
  obvious weight is found (lockfiles, minified files, source maps, snapshots, SVG, large data files).
- **Processing**: one row per transform with a switch, the measured change and, unfolded, the most affected
  files; clicking a file opens the native diff.
- **Changes**: files that entered or left the scope since the baseline (the state when the tab opened, or
  `Set baseline`).
- **Notes**: skipped files (binary, too large, undecodable), files the last pack's secret scan removed,
  patterns that match nothing, unscanned folders, verification status.

## 7. Working rules

- Own only the directories assigned to you. Do not edit `package.json`, `package.nls.json`, `esbuild.mjs`,
  `tsconfig*.json`, `.oxlintrc.json`, `.oxfmtrc.json`, `vitest.config.mts` or this document. `src/shared/` may
  only be changed additively (new exports, new optional fields) and every such change must be listed in your report.
- TypeScript strict with `noUncheckedIndexedAccess`, no `any` without a comment that says why. Format with
  `npx oxfmt <your paths>`, lint with `npx oxlint <your paths>`. Type-check with `npx tsc -p src/<area> --noEmit`.
  Suppress a lint finding only with `// oxlint-disable-next-line <rule> -- <reason>`.
- `tsc` is the only type gate. Oxlint's type-aware rules run on tsrs (a release candidate, based on TypeScript
  7.1 while the repository compiles with 7.0) as a trial from 6 to 20 December 2026. Keep tsrs if every
  type-aware finding is a real problem or a deliberate exception. If it reports errors on code `tsc` accepts,
  first try `oxlint-tsgolint` in place of `tsrs`, then set `options.typeAware` to `false` in `.oxlintrc.json`.
  A file outside every `tsconfig.json` is checked with default compiler options, so give new code folders one.
- Tests: vitest, in `test/unit/<area>/`. Run only your own: `npx vitest run test/unit/<area>`.
- Build only your bundle: `node esbuild.mjs --only=engine` (or `host`, `webview`). Harness:
  `node esbuild.mjs --harness --outdir=<your own folder>`.
- Temporary files go to the scratch directory you were given, never into the repository.
- No git commands that change anything (`init`, `add`, `commit`).
- Code comments explain why, not what. No commented-out code, no TODOs without an owner in your report.
