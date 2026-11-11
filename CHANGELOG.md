# Changelog

## 0.1.0

First release.

- Sidebar view with the token total, file count and a weight bar split by top-level folder, plus every Repomix
  1.19 setting in sections with tooltips that name the default, the config key and the command-line flag.
- Scope Editor tab with three columns: Rules (include, ignore and detail-level patterns that can be switched
  off and on, edited in place and reordered, with live previews and hints), Files (a token-weighted tree and
  treemap with the reason for every excluded file) and Insights (largest files and folders, tokens by file type,
  processing measurements, changes since a baseline, notes).
- Explanations for why a file is in or out, with one-click fixes such as switching off the responsible
  pattern or re-including the file in `.repomixignore`.
- Scope and token counts from Repomix's own file search and token counter, with a background check against
  Repomix's plain file search after each change.
- Measured savings for compress, comment removal, empty-line removal, base64 shortening and line numbers, and
  side-by-side diffs of original and processed files.
- Pack to a file, to the clipboard, or both with the bundled Repomix 1.19.0, or run a Repomix command line in a
  terminal. The result names the output, the real token total and files removed by the secret scan.
- Config editing that keeps comments in JSON and JSONC files, staged or immediate writes, undo and redo,
  session changes for read-only and global configs, and read-only support for script configs.
- JSON schema for `repomix.config.json` and `repomix.config.jsonc` with descriptions, defaults and allowed
  values.
- Status bar item with the token count, Explorer context menu entries, a getting-started walkthrough, and
  Restricted Mode support.
