# Repomix Studio

Repomix Studio is an unofficial companion for [Repomix](https://repomix.com), the tool that packs a repository
into a single file for large language models. It puts Repomix's configuration in the VS Code activity bar and
shows, while you edit it, which files a pack will contain, what they cost in tokens, and why each file is in or
out. Changes go straight into your `repomix.config.json`, so the Repomix command line and your teammates see the
same configuration. Repomix Studio is not affiliated with or endorsed by the Repomix project.

![The Repomix Studio sidebar with the token total, the weight bar and the settings sections](media/screenshots/sidebar.png)

## What you can do

- **Choose the scope with live token counts.** Switch include and ignore patterns on and off, add new ones, and
  watch the file count and token total change as you type. A preview tells you what a pattern would add or
  remove before you commit it.
- **See why a file is in or out.** Every excluded file names its reason: an ignore pattern, a `.gitignore`,
  `.ignore` or `.repomixignore` line, one of Repomix's default patterns, a missing include pattern, a symbolic
  link, or a skipped binary or oversized file. The explanation comes with the fix, for example switching off the
  pattern responsible or re-including the file in `.repomixignore`.
- **Keep pattern lines you have switched off.** A switched-off line leaves the Repomix config but stays in the
  panel, so you can switch it back on later. Each line shows the files and tokens it is responsible for, and
  hints point out common mistakes such as patterns that only match in the root folder.
- **Find the weight.** The largest files and folders, tokens by file type with one-click ignore patterns, and
  suggestions for usual suspects such as lockfiles, minified files and source maps.
- **Preview processing.** Compress code, remove comments, remove empty lines, shorten base64 and line numbers
  are measured on the files in scope. Pick a file to compare its original and processed content in VS Code's
  diff editor.
- **Edit every Repomix setting.** The sidebar lists all settings of Repomix 1.19 in sections. Each row has a
  tooltip with what the setting does, its default, its config key and its command-line flag.
- **Pack.** Pack to a file, to the clipboard, or both, with the Repomix version bundled in the extension. The
  result shows the real token total, the output file, and the files the secret scan removed.

![The Scope Editor with the rules, the file tree and the insights column](media/screenshots/scope-editor.png)

## The Scope Editor

The Scope Editor opens in its own tab, with a header that shows the totals, the weight bar, the change since
the tab opened, and Undo and Redo. Below it are three columns.

- **Rules**: the include list, the ignore list and the detail levels (pack matching files compressed, or list
  them in the directory tree only). Click a pattern or press F2 to edit it, reorder lines by dragging or with
  Alt+Up and Alt+Down, and hover a line to highlight the files it matches. Paste several lines to add several
  rules at once. The sources that are not single lines are listed too: `.gitignore`, `.ignore`, Repomix's
  default patterns, `.repomixignore`, `.git/info/exclude` and the output file, each with the number of files it
  hides and how many of those it alone hides.
- **Files**: the repository tree with a checkbox per file and folder, the reason tag for files that are out of
  scope, the detail level, and tokens per row. Filter by name, show only files in or out of scope or changed
  since the baseline, and sort by name or tokens. Ticking a row either applies the obvious fix at once (with an
  Undo) or opens the explanation with the available actions. A treemap view shows the files in scope sized by
  tokens.
- **Insights**: largest files and folders, tokens by file type, the processing measurements, the files that
  entered or left the scope since the baseline, and notes such as skipped files, patterns that match nothing,
  and the result of the last check against Repomix.

The tree works with the keyboard: arrow keys, Home and End, type-ahead, Space to tick and Enter to open.

![The treemap view of the files in scope, sized by tokens and coloured by top-level folder](media/screenshots/map.png)

![The Processing tab with measured savings and the files Compress code changes most](media/screenshots/processing.png)

## How it stays exact

Repomix Studio does not reimplement Repomix's rules. A background process loads the Repomix package that ships
with the extension (version 1.19.0) and runs its own file search, file reading, processing and token counter:

- **File search.** Every scope evaluation goes through Repomix's `searchFiles`, and through it the same globby,
  fast-glob and `ignore` libraries, against a cached view of the file system. That is what makes toggling a
  pattern instant.
- **Token counts.** Each file is read, processed and counted by Repomix's own functions with the configured
  tokenizer. Counts are cached per file and processing options. The total in the panel covers the files; the
  packed output adds a header, the directory tree and tags, so the pack result is slightly higher.
- **Verification.** After every change, Repomix's plain file search runs again on disk and is compared with
  the instant result. A difference is reported in the panel and the Scope Editor
  (`repomixStudio.scope.verifyWithRepomix`).
- **Packing** calls Repomix's `pack` with your configuration. The terminal runner runs any Repomix command line
  you choose instead.

## Getting started

1. Open a folder and select the Repomix Studio icon in the activity bar.
2. Read the token total and file count at the top of the view. If the folder has no Repomix config file yet,
   Repomix's defaults apply until you change something.
3. Open the Scope Editor to switch patterns, untick files and folders, and see what weighs the most.
4. Select **Pack**. The output file name follows the output format, for example `repomix-output.xml`.

The walkthrough (**Welcome: Open Walkthrough...** in the Command Palette, then Repomix Studio) shows the same
steps.

## Commands

All commands are in the Command Palette under the **Repomix Studio** category.

| Command | What it does |
|---|---|
| Pack | Packs the current scope with the bundled Repomix and writes the output file. |
| Pack to Clipboard | Packs and copies the output to the clipboard without writing the configured output file. |
| Pack in Terminal | Runs the configured terminal command with the config file. Trusted workspaces only. |
| Cancel Pack | Stops a running pack. |
| Open Scope Editor | Opens the Scope Editor tab. |
| Open Config File | Opens the Repomix config file in use. |
| Create Config File | Creates a Repomix config file in the root folder. |
| Select Folder or Config… | Chooses the folder Repomix runs in, among the workspace folders and folders with a Repomix config. |
| Rescan Files | Reads the file system again. |
| Set Token Budget… | Sets the token budget the meter fills against. |
| Open Last Output | Opens the output file of the last pack. |
| Copy Last Output | Copies the output of the last pack to the clipboard. |
| Undo Config Change, Redo Config Change | Undo and redo changes made in Repomix Studio. |
| Include in Scope, Exclude from Scope | Also in the Explorer context menu, under Repomix Studio. |
| Reveal in Scope Editor | Shows a file from the Explorer in the Scope Editor tree. |
| Open Extension Settings | Opens the `repomixStudio.*` settings. |
| Show Log | Opens the Repomix Studio output channel. |
| Restart Engine | Restarts the background process that runs Repomix. |

The Explorer context menu also offers **Use Folder as Repomix Root** for folders, and the file tree and rule
lists have their own context menus.

## Extension settings

These settings change how Repomix Studio behaves. Repomix's own settings live in the Repomix config file and
are edited in the sidebar.

<!-- settings:begin (generated by scripts/gen-readme-settings.mjs) -->

#### Config file

| Setting | Default | What it does |
|---|---|---|
| `repomixStudio.config.writeMode` | `"auto"` | When changes made in Repomix Studio are written to the Repomix config file. `auto`: Every change is written to the config file right away. Undo is available in the panel. `manual`: Changes are staged in the panel and previewed live. Nothing is written until you choose Save. |
| `repomixStudio.config.createFile` | `"ask"` | What happens when you change a setting and the folder has no Repomix config file yet. `ask`: Ask once whether to create the file or keep the changes for this session only. `always`: Create the config file without asking. `never`: Never create a file. Changes apply to runs started from the panel only. |
| `repomixStudio.config.newFileName` | `"repomix.config.json"` | File name used when Repomix Studio creates a config file. Repomix reads both with the same parser, so comments are allowed in either. One of `repomix.config.json`, `repomix.config.jsonc`. |
| `repomixStudio.config.addSchemaReference` | `true` | Add a `$schema` reference to newly created config files so other editors can validate them too. |
| `repomixStudio.config.keepDefaultValues` | `false` | Keep a key in the config file when its value is set back to Repomix's default. When off, such keys are removed so the file only lists what you changed. |

#### Scope and scanning

| Setting | Default | What it does |
|---|---|---|
| `repomixStudio.scope.excludeTarget` | `"customPatterns"` | Where an exclusion goes when you untick a file or folder in the tree. `customPatterns`: Add a glob to `ignore.customPatterns` in the Repomix config. `repomixignore`: Add a line to `.repomixignore` in the root folder. Uses gitignore syntax and supports `!` re-includes. |
| `repomixStudio.scope.rememberDisabledPatterns` | `true` | Remember include and ignore patterns you switched off, so they can be switched back on later. They are stored per workspace on this machine and are not written to the config file. When off, switched-off patterns are forgotten when the window closes. |
| `repomixStudio.scope.verifyWithRepomix` | `true` | After each change, re-run Repomix's own file search in the background and compare it with the instant preview. Costs a little CPU on large repositories. A mismatch is reported in the Scope Editor. |
| `repomixStudio.scope.openFileOnClick` | `false` | Open a file in the editor when its row is clicked in the scope tree. When off, clicking selects the row and double-clicking or Enter opens it. |
| `repomixStudio.scope.hiddenHints` | `[]` | Kinds of pattern hints never to show under rules or while typing a pattern. Dismissing the same kind of hint three times in a session offers to add it here. To hide a hint on one rule only, use its Dismiss button; the command **Show Dismissed Hints Again** brings those back. |
| `repomixStudio.scan.watchFiles` | `true` | Rescan automatically when files are created, deleted or changed. Turn off for very large or very busy repositories and use Rescan Files instead. |
| `repomixStudio.scan.onStartup` | `false` | Scan in the background as soon as a workspace with a Repomix config opens, so the status bar shows fresh numbers. When off, scanning starts when the Repomix Studio view is first shown. |
| `repomixStudio.scan.maxFiles` | `50000` | Stop scanning after this many files and folders. Protects against accidentally walking huge trees, for example after turning off default ignore patterns. |

#### Tokens and budget

| Setting | Default | What it does |
|---|---|---|
| `repomixStudio.tokens.excludedFiles` | `"exact"` | How tokens are counted for files that are currently outside the scope. These numbers drive the previews for patterns you have not applied yet. `exact`: Tokenize them in the background after the included files. Files over 1 MB are estimated. `estimate`: Estimate from file size. Faster, and marked with ≈. |
| `repomixStudio.tokens.numberFormat` | `"compact"` | How token counts are displayed. `compact`: Rounded, for example 182.4k. `full`: Exact, for example 182,412. |
| `repomixStudio.budget.fallbackLimit` | `0` | Token budget shown in the meter when the Repomix config sets no `output.tokenBudget`. Use 0 for no budget. |
| `repomixStudio.budget.warnAtPercent` | `80` | The budget meter turns to its warning colour at this percentage of the budget. |
| `repomixStudio.transforms.measure` | `"auto"` | When Repomix Studio measures how many tokens options such as Compress or Remove comments would save. `auto`: Measure in the background once the scope has been counted. `onDemand`: Only when you ask in the Processing section or the Scope Editor. |
| `repomixStudio.transforms.autoMeasureMaxFiles` | `3000` | Background measuring is skipped when more than this many files are in scope. You can still measure on demand. |

#### Packing

| Setting | Default | What it does |
|---|---|---|
| `repomixStudio.pack.defaultMode` | `"file"` | What the Pack button and the Pack command produce. The other choices stay available in the button's menu. `file`: Write the output file configured in the Repomix config. `clipboard`: Copy the output to the clipboard and leave no file behind. `both`: Write the output file and copy it to the clipboard. |
| `repomixStudio.pack.runner` | `"builtin"` | How Pack runs Repomix. `builtin`: Use the Repomix version bundled with this extension. Works offline, shows progress and a result summary. `terminal`: Run `repomixStudio.pack.terminalCommand` in an integrated terminal, for example to use the version installed in your project. |
| `repomixStudio.pack.terminalCommand` | `"npx --yes repomix"` | Command used when `repomixStudio.pack.runner` is set to Terminal command. The config file is passed with `--config`. |
| `repomixStudio.pack.afterPack` | `"nothing"` | What happens right after a successful pack with the built-in runner. `nothing`: Show the result in the panel. `open`: Open the output file in the editor. `copy`: Copy the output to the clipboard. `reveal`: Reveal the output file in the Explorer view. |
| `repomixStudio.pack.notification` | `"whenHidden"` | When a notification announces that packing finished. `whenHidden`: Only when the Repomix Studio view is not visible. `always`: After every pack. `never`: Never. |
| `repomixStudio.pack.enableFileProcessors` | `false` | Allow the built-in runner to execute the shell commands listed under `input.processors` in the Repomix config. Only applies in trusted workspaces. |

#### Appearance

| Setting | Default | What it does |
|---|---|---|
| `repomixStudio.ui.showAdvancedSettings` | `false` | Always show advanced Repomix settings in the panel instead of folding them behind a Show more link. |
| `repomixStudio.ui.animations` | `true` | Animate numbers and bars when the scope changes. The Reduce Motion accessibility setting always wins. |
| `repomixStudio.ui.scopeEditorLocation` | `"active"` | Where the Scope Editor tab opens. `active`: In the active editor group. `beside`: Beside the active editor, so a file stays visible next to it. |
| `repomixStudio.statusBar.enabled` | `true` | Show the token count of the current scope in the status bar. |

<!-- settings:end -->

## Config files

- **Discovery.** Repomix Studio uses the same file Repomix would use in the root folder, the first of
  `repomix.config.ts`, `.mts`, `.cts`, `.js`, `.mjs`, `.cjs`, `.json5`, `.jsonc`, `.json`. Other config files
  in the same folder are named in the panel, because Repomix ignores them.
- **JSON and JSONC** files are edited in place. Comments, formatting and keys Repomix Studio does not know are
  kept. JSON5 files are edited the same way when they parse as JSONC; otherwise they are read-only.
- **Script configs** (`.ts`, `.mts`, `.cts`, `.js`, `.mjs`, `.cjs`) are read-only. They are executed with
  Repomix's own loader, and only in trusted workspaces.
- **Writing.** By default every change is written as it happens. With `repomixStudio.config.writeMode` set to
  `manual`, changes are staged until you save or discard them. Setting a value back to Repomix's default removes
  the key unless `repomixStudio.config.keepDefaultValues` is on.
- **Session changes.** When the config cannot be written (a read-only file, a global config, or a folder
  without a config file where you chose not to create one), your changes apply to packs started from the panel
  for this session. The panel offers **Create config file** or **Copy as JSON**.
- **Global config.** Like Repomix, Repomix Studio falls back to the global config
  (`$XDG_CONFIG_HOME/repomix`, `~/.config/repomix` or `%LOCALAPPDATA%\Repomix`) when the root folder has no
  config file. It is never edited.
- **Validation.** `repomix.config.json` and `repomix.config.jsonc` get completion, hovers and validation from a
  JSON schema generated from Repomix's own schema, with comments and trailing commas allowed.

## Restricted Mode

In an untrusted workspace you can browse and edit JSON configs and explore the scope. Packing, script configs,
file processors and terminal commands stay off until you trust the workspace. The settings
`repomixStudio.pack.runner`, `repomixStudio.pack.terminalCommand` and `repomixStudio.pack.enableFileProcessors`
are only read from user settings in Restricted Mode.

## Requirements

- VS Code 1.105 or newer.
- Desktop VS Code, locally or with a remote (SSH, WSL, Dev Containers). The extension runs where the files are.
- Virtual workspaces and VS Code for the Web are not supported, because Repomix reads files from disk.
- No separate Repomix or Node.js installation is needed: Repomix 1.19.0 ships with the extension and runs on VS
  Code's own runtime. The terminal runner is the exception and uses whatever command you configure.

## Privacy

Repomix Studio collects no telemetry and sends nothing anywhere. All scanning, counting and packing happens on
your machine. The only network use is whatever Repomix itself does during a pack, which is none for a local
folder. The terminal runner's default command, `npx --yes repomix`, downloads Repomix from the npm registry when
it is not cached.

## Known limits

- Token counts use OpenAI tokenizers (`o200k_base` by default). Other model families count differently,
  sometimes by 20 percent or more, so leave headroom in your budget.
- Windows is supported by design but has been verified on Linux only.
- File processors (`input.processors`) run shell commands, so the built-in runner runs them only when
  `repomixStudio.pack.enableFileProcessors` is on and the workspace is trusted. Token counts in the panel are
  taken without file processors.
- The panel's total covers file contents; the packed total adds Repomix's header, directory tree and tags.

## Development

Requirements: Node.js 22 and npm.

```sh
npm ci
npm run build            # dist/: extension host, engine, metrics worker, webview
npm run watch            # rebuild on change
npm run check            # type-check, lint (Oxlint), format check (Oxfmt) and unit tests (vitest)
npm run format           # format src, test and scripts with Oxfmt
npm run test:integration # VS Code integration tests, run under xvfb-run on Linux
npm run harness          # dist-harness/: the webview UI against a mock host, for any browser
npm run schema           # regenerate schemas/repomix-config.schema.json
npm run package          # build the VSIX
node scripts/verify-vsix.mjs repomix-studio-0.1.0.vsix   # run the packaged engine from the unpacked VSIX
```

`docs/DESIGN.md` describes the architecture and the contracts between the extension host, the engine process
and the webviews. The settings table above is generated with `node scripts/gen-readme-settings.mjs`.

## License

MIT. Repomix is a separate project by Kazuki Yamada under the MIT license. It ships with the extension as
published on npm, without the files the extension never loads.
