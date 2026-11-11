// Catalog of every Repomix config setting: where it lives in the panel, how prominent it is,
// how it is edited and what its tooltip says. The sidebar is rendered from this data, the JSON schema
// (schemas/repomix-config.schema.json) is generated from it, and a test checks it against Repomix's own schema.
import { OUTPUT_FILE_BY_STYLE, type RepomixConfig, type TransformId } from './model';

export type SectionId = 'scope' | 'output' | 'contents' | 'processing' | 'git' | 'security' | 'tokens';

/**
 * Prominence. `essential` settings are visible as soon as a section is open, `common` ones sit right below,
 * `advanced` ones are folded behind "Show more" unless they have been changed.
 */
export type Tier = 'essential' | 'common' | 'advanced';

export type ControlKind =
  | 'toggle'
  | 'segmented'
  | 'select'
  | 'text'
  | 'multiline'
  | 'number'
  | 'bytes'
  | 'path'
  | 'budget'
  | 'tokenTree'
  | 'processors'
  /** Rendered by the scope UI (pattern lists and detail levels), not by a generic control. */
  | 'scope';

export interface SettingOption {
  value: string;
  label: string;
  help?: string;
}

export interface SettingDef {
  /** Dotted path in the Repomix config. */
  path: string;
  section: SectionId;
  tier: Tier;
  /** Short label, sentence case. */
  label: string;
  /** Tooltip text: what it does and what to watch out for. */
  help: string;
  control: ControlKind;
  options?: SettingOption[];
  /** Matching CLI flag, shown in the tooltip. */
  cli?: string;
  /** Repomix version that introduced the setting, when newer than 1.5. */
  since?: string;
  /** Guide page on repomix.com that covers the setting. */
  docs?: string;
  placeholder?: (config: RepomixConfig) => string;
  min?: number;
  max?: number;
  unit?: string;
  /** Hidden when this returns false (the setting cannot have an effect). */
  relevant?: (config: RepomixConfig) => boolean;
  /** Short caveat shown under the control when it applies. */
  note?: (config: RepomixConfig) => string | undefined;
  /** Links the setting to a measured token saving. */
  transform?: TransformId;
  /** Extra words the settings filter matches. */
  keywords?: string[];
}

export interface SectionDef {
  id: SectionId;
  title: string;
  /** Codicon name. */
  icon: string;
  /** One line that sums up the section while it is folded. */
  summary: (config: RepomixConfig) => string;
}

const DOCS = 'https://repomix.com/guide';

const style = (c: RepomixConfig) => c.output?.style ?? 'xml';
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const SECTIONS: SectionDef[] = [
  {
    id: 'scope',
    title: 'Scope',
    icon: 'filter',
    summary: (c) => {
      const inc = c.include?.length ?? 0;
      const ign = c.ignore?.customPatterns?.length ?? 0;
      const first = inc === 0 ? 'All files' : count(inc, 'include pattern', 'include patterns');
      return ign === 0 ? first : `${first}, ${count(ign, 'ignore pattern', 'ignore patterns')}`;
    },
  },
  {
    id: 'output',
    title: 'Output',
    icon: 'file-code',
    summary: (c) => {
      const names: Record<string, string> = { xml: 'XML', markdown: 'Markdown', json: 'JSON', plain: 'Plain text' };
      return `${names[style(c)] ?? style(c)} to ${c.output?.filePath || OUTPUT_FILE_BY_STYLE[style(c)]}`;
    },
  },
  {
    id: 'contents',
    title: 'Contents',
    icon: 'list-unordered',
    summary: (c) => {
      const parts: string[] = [];
      if (c.output?.fileSummary !== false) parts.push('summary');
      if (c.output?.directoryStructure !== false) parts.push('tree');
      if (c.output?.files !== false) parts.push('files');
      if (parts.length === 0) return 'Nothing selected';
      const text = parts.join(', ');
      return text.charAt(0).toUpperCase() + text.slice(1);
    },
  },
  {
    id: 'processing',
    title: 'Processing',
    icon: 'wand',
    summary: (c) => {
      const o = c.output ?? {};
      const parts: string[] = [];
      if (o.compress) parts.push('compressed');
      if (o.removeComments) parts.push('no comments');
      if (o.removeEmptyLines) parts.push('no empty lines');
      if (o.truncateBase64) parts.push('base64 cut');
      if (o.showLineNumbers) parts.push('line numbers');
      if (parts.length === 0) return 'Files packed as they are';
      const text = parts.join(', ');
      return text.charAt(0).toUpperCase() + text.slice(1);
    },
  },
  {
    id: 'git',
    title: 'Git',
    icon: 'git-commit',
    summary: (c) => {
      const g = c.output?.git ?? {};
      const parts: string[] = [];
      if (g.sortByChanges !== false) parts.push('sorted by changes');
      if (g.includeDiffs) parts.push('diffs');
      if (g.includeLogs) parts.push('commit log');
      if (parts.length === 0) return 'Not used';
      const text = parts.join(', ');
      return text.charAt(0).toUpperCase() + text.slice(1);
    },
  },
  {
    id: 'security',
    title: 'Security',
    icon: 'shield',
    summary: (c) => (c.security?.enableSecurityCheck === false ? 'Secret scan off' : 'Secret scan on'),
  },
  {
    id: 'tokens',
    title: 'Tokens',
    icon: 'symbol-numeric',
    summary: (c) => {
      const enc = c.tokenCount?.encoding ?? 'o200k_base';
      const budget = c.output?.tokenBudget;
      return budget ? `${enc}, budget ${budget.toLocaleString('en-US')}` : enc;
    },
  },
];

export const SETTINGS: SettingDef[] = [
  // ── Scope ──────────────────────────────────────────────────────────────────────────────
  {
    path: 'include',
    section: 'scope',
    tier: 'essential',
    label: 'Include',
    help: 'Glob patterns for the files to pack. Leave empty to start from every file. A file is packed when it matches an include pattern and no ignore rule; an include pattern can never bring back an ignored file.',
    control: 'scope',
    cli: '--include <patterns>',
    docs: `${DOCS}/configuration#include-patterns`,
    keywords: ['glob', 'whitelist', 'select'],
  },
  {
    path: 'ignore.customPatterns',
    section: 'scope',
    tier: 'essential',
    label: 'Ignore',
    help: 'Glob patterns to leave out. These are globs, not .gitignore syntax: "docs" only matches at the root, "**/docs" matches in every folder. Nothing can re-include a file ignored here.',
    control: 'scope',
    cli: '-i, --ignore <patterns>',
    docs: `${DOCS}/configuration#ignore-patterns`,
    keywords: ['exclude', 'glob', 'blacklist', 'skip'],
  },
  {
    path: 'ignore.useGitignore',
    section: 'scope',
    tier: 'essential',
    label: 'Use .gitignore',
    help: 'Respect .gitignore files in this folder, in its subfolders and in parent folders up to the Git root, plus .git/info/exclude.',
    control: 'toggle',
    cli: '--no-gitignore',
    docs: `${DOCS}/configuration#ignore-patterns`,
    keywords: ['git', 'exclude'],
  },
  {
    path: 'ignore.useDotIgnore',
    section: 'scope',
    tier: 'common',
    label: 'Use .ignore',
    help: 'Respect .ignore files, the convention shared by ripgrep and other search tools.',
    control: 'toggle',
    cli: '--no-dot-ignore',
    since: '1.10',
    docs: `${DOCS}/configuration#ignore-patterns`,
    keywords: ['ripgrep', 'rg', 'exclude'],
  },
  {
    path: 'ignore.useDefaultPatterns',
    section: 'scope',
    tier: 'common',
    label: 'Use default patterns',
    help: 'Skip the usual noise: node_modules, lockfiles, build output, logs, caches and more (86 patterns). Several are root-only, for example dist/**, build/** and .env, so nested copies in a monorepo are not covered.',
    control: 'toggle',
    cli: '--no-default-patterns',
    docs: `${DOCS}/configuration#ignore-patterns`,
    keywords: ['node_modules', 'lockfile', 'built-in'],
  },
  {
    path: 'output.patterns',
    section: 'scope',
    tier: 'common',
    label: 'Detail levels',
    help: 'Per-path overrides: pack matching files compressed (signatures only), or list them in the directory tree without their content. The first matching pattern wins.',
    control: 'scope',
    since: '1.16',
    docs: `${DOCS}/code-compress`,
    keywords: ['compress', 'structure only', 'per file', 'codemap'],
  },
  {
    path: 'input.maxFileSize',
    section: 'scope',
    tier: 'advanced',
    label: 'Largest file to pack',
    help: 'Bigger files stay listed in the directory tree, but their content is skipped.',
    control: 'bytes',
    min: 1,
    docs: `${DOCS}/configuration`,
    keywords: ['size', 'limit', 'big'],
  },

  // ── Output ─────────────────────────────────────────────────────────────────────────────
  {
    path: 'output.style',
    section: 'output',
    tier: 'essential',
    label: 'Format',
    help: 'File format of the packed output. XML is the Repomix default and works well with most models.',
    control: 'segmented',
    options: [
      { value: 'xml', label: 'XML', help: 'Tagged sections. The default.' },
      { value: 'markdown', label: 'Markdown', help: 'Headings and fenced code blocks.' },
      { value: 'json', label: 'JSON', help: 'One JSON object, easy to read from scripts.' },
      { value: 'plain', label: 'Plain', help: 'Plain text with separator lines.' },
    ],
    cli: '--style <type>',
    docs: `${DOCS}/output`,
    keywords: ['xml', 'markdown', 'json', 'plain', 'style'],
  },
  {
    path: 'output.filePath',
    section: 'output',
    tier: 'essential',
    label: 'File',
    help: 'Where the output is written, relative to the root folder. While empty, the name follows the format: repomix-output.xml, .md, .txt or .json.',
    control: 'text',
    placeholder: (c) => OUTPUT_FILE_BY_STYLE[style(c)],
    note: (c) =>
      c.output?.filePath && /[*?[\]{}()]/.test(c.output.filePath)
        ? 'Repomix reads the characters * ? [ ] { } ( ) in this path as a glob when it excludes its own output.'
        : undefined,
    cli: '-o, --output <file>',
    docs: `${DOCS}/configuration`,
    keywords: ['path', 'destination', 'name'],
  },
  {
    path: 'output.headerText',
    section: 'output',
    tier: 'common',
    label: 'Header text',
    help: 'Free text placed near the top of the output, for example what the project is or what you want from the model.',
    control: 'multiline',
    cli: '--header-text <text>',
    docs: `${DOCS}/configuration`,
    keywords: ['prompt', 'intro', 'preamble'],
  },
  {
    path: 'output.instructionFilePath',
    section: 'output',
    tier: 'common',
    label: 'Instruction file',
    help: 'A file whose content is appended as instructions for the model. The path is relative to the root folder.',
    control: 'path',
    placeholder: () => 'repomix-instruction.md',
    cli: '--instruction-file-path <path>',
    docs: `${DOCS}/custom-instructions`,
    keywords: ['prompt', 'instructions'],
  },
  {
    path: 'output.copyToClipboard',
    section: 'output',
    tier: 'common',
    label: 'Copy after packing',
    help: 'Also put the output on the clipboard every time you pack. Cannot be combined with Split output.',
    control: 'toggle',
    cli: '--copy',
    docs: `${DOCS}/configuration`,
    keywords: ['clipboard'],
  },
  {
    path: 'output.splitOutput',
    section: 'output',
    tier: 'advanced',
    label: 'Split output',
    help: 'Write several numbered files of at most this size (name.1.xml, name.2.xml and so on). Leave empty for a single file.',
    control: 'bytes',
    min: 1,
    cli: '--split-output <size>',
    since: '1.12',
    docs: `${DOCS}/configuration`,
    keywords: ['parts', 'chunks', 'size'],
  },
  {
    path: 'output.parsableStyle',
    section: 'output',
    tier: 'advanced',
    label: 'Escape for parsers',
    help: 'Escape file contents so the XML output is guaranteed to be well-formed. Only changes the XML format, and costs some tokens.',
    control: 'toggle',
    note: (c) => (c.output?.parsableStyle && style(c) !== 'xml' ? 'Has no effect on this format.' : undefined),
    cli: '--parsable-style',
    docs: `${DOCS}/output`,
    keywords: ['xml', 'escape', 'valid'],
  },
  {
    path: 'output.filePathStyle',
    section: 'output',
    tier: 'advanced',
    label: 'Paths in output',
    help: 'How file paths are written in the output.',
    control: 'select',
    options: [
      { value: 'target-relative', label: 'Relative to the packed folder' },
      { value: 'cwd-relative', label: 'Relative to where Repomix runs' },
    ],
    cli: '--output-file-path-style <style>',
    since: '1.16',
    docs: `${DOCS}/configuration`,
    keywords: ['relative', 'cwd'],
  },

  // ── Contents ───────────────────────────────────────────────────────────────────────────
  {
    path: 'output.fileSummary',
    section: 'contents',
    tier: 'essential',
    label: 'File summary',
    help: 'A short preamble that explains the purpose and layout of the packed file to the model.',
    control: 'toggle',
    cli: '--no-file-summary',
    docs: `${DOCS}/output`,
    keywords: ['preamble', 'header'],
  },
  {
    path: 'output.directoryStructure',
    section: 'contents',
    tier: 'essential',
    label: 'Directory tree',
    help: 'A tree of all packed paths, placed before the file contents.',
    control: 'toggle',
    cli: '--no-directory-structure',
    docs: `${DOCS}/output`,
    keywords: ['structure', 'tree'],
  },
  {
    path: 'output.files',
    section: 'contents',
    tier: 'essential',
    label: 'File contents',
    help: 'The contents of the files. Turn off for a structure-only overview of the repository.',
    control: 'toggle',
    cli: '--no-files',
    docs: `${DOCS}/output`,
    keywords: ['metadata only', 'no files'],
  },
  {
    path: 'output.includeEmptyDirectories',
    section: 'contents',
    tier: 'advanced',
    label: 'Empty folders in tree',
    help: 'List folders that hold no files in the directory tree.',
    control: 'toggle',
    cli: '--include-empty-directories',
    docs: `${DOCS}/configuration`,
    keywords: ['directory'],
  },
  {
    path: 'output.includeFullDirectoryStructure',
    section: 'contents',
    tier: 'advanced',
    label: 'Full tree despite include',
    help: 'When include patterns narrow the scope, still show every file that is not ignored in the directory tree.',
    control: 'toggle',
    note: (c) =>
      c.output?.includeFullDirectoryStructure && !c.include?.length
        ? 'Only matters once include patterns are set.'
        : undefined,
    cli: '--include-full-directory-structure',
    since: '1.8',
    docs: `${DOCS}/configuration`,
    keywords: ['structure', 'tree'],
  },

  // ── Processing ─────────────────────────────────────────────────────────────────────────
  {
    path: 'output.compress',
    section: 'processing',
    tier: 'essential',
    label: 'Compress code',
    help: 'Keep signatures, types and comments, drop function bodies. Uses Tree-sitter and covers 16 languages; other files stay as they are. Use Detail levels in Scope to compress only some paths.',
    control: 'toggle',
    transform: 'compress',
    cli: '--compress',
    docs: `${DOCS}/code-compress`,
    keywords: ['tree-sitter', 'signatures', 'shrink', 'codemap'],
  },
  {
    path: 'output.removeComments',
    section: 'processing',
    tier: 'essential',
    label: 'Remove comments',
    help: 'Strip comments from supported languages. Python docstrings are removed as well.',
    control: 'toggle',
    transform: 'removeComments',
    cli: '--remove-comments',
    docs: `${DOCS}/comment-removal`,
    keywords: ['strip', 'docstring'],
  },
  {
    path: 'output.removeEmptyLines',
    section: 'processing',
    tier: 'common',
    label: 'Remove empty lines',
    help: 'Drop blank lines from code files. Markdown, JSON and plain text keep theirs.',
    control: 'toggle',
    transform: 'removeEmptyLines',
    cli: '--remove-empty-lines',
    docs: `${DOCS}/configuration`,
    keywords: ['blank', 'whitespace'],
  },
  {
    path: 'output.truncateBase64',
    section: 'processing',
    tier: 'common',
    label: 'Shorten base64',
    help: 'Cut long base64 strings and data URIs down to their first 32 characters.',
    control: 'toggle',
    transform: 'truncateBase64',
    cli: '--truncate-base64',
    docs: `${DOCS}/configuration`,
    keywords: ['data uri', 'image', 'truncate'],
  },
  {
    path: 'output.showLineNumbers',
    section: 'processing',
    tier: 'common',
    label: 'Line numbers',
    help: 'Prefix every line with its number so a model can refer to exact lines. Adds tokens, and is skipped for compressed files.',
    control: 'toggle',
    transform: 'showLineNumbers',
    cli: '--output-show-line-numbers',
    docs: `${DOCS}/configuration`,
    keywords: ['numbering'],
  },
  {
    path: 'input.processors',
    section: 'processing',
    tier: 'advanced',
    label: 'File processors',
    help: 'Run a shell command on matching files and pack what it prints instead, for example to turn notebooks into scripts. {file} stands for the file. Runs from the Repomix CLI, and from this panel only when file processors are allowed in the extension settings.',
    control: 'processors',
    since: '1.17',
    docs: `${DOCS}/configuration`,
    keywords: ['command', 'convert', 'shell', 'preprocess'],
  },

  // ── Git ────────────────────────────────────────────────────────────────────────────────
  {
    path: 'output.git.sortByChanges',
    section: 'git',
    tier: 'essential',
    label: 'Sort by change frequency',
    help: 'Order files by how often they changed in recent commits. The most-changed files go last, where models tend to pay the most attention.',
    control: 'toggle',
    cli: '--no-git-sort-by-changes',
    docs: `${DOCS}/configuration`,
    keywords: ['order', 'history'],
  },
  {
    path: 'output.git.sortByChangesMaxCommits',
    section: 'git',
    tier: 'advanced',
    label: 'Commits to analyse',
    help: 'How many recent commits are scanned for the change-frequency sort.',
    control: 'number',
    min: 1,
    relevant: (c) => c.output?.git?.sortByChanges !== false,
    docs: `${DOCS}/configuration`,
    keywords: ['history'],
  },
  {
    path: 'output.git.includeDiffs',
    section: 'git',
    tier: 'common',
    label: 'Uncommitted changes',
    help: 'Append the working-tree and staged diffs. The diff covers the whole repository, not only the files in scope.',
    control: 'toggle',
    cli: '--include-diffs',
    docs: `${DOCS}/configuration`,
    keywords: ['diff', 'staged', 'working tree'],
  },
  {
    path: 'output.git.includeLogs',
    section: 'git',
    tier: 'common',
    label: 'Commit log',
    help: 'Append recent commits with their dates, messages and changed files.',
    control: 'toggle',
    cli: '--include-logs',
    docs: `${DOCS}/configuration`,
    keywords: ['history', 'commits'],
  },
  {
    path: 'output.git.includeLogsCount',
    section: 'git',
    tier: 'common',
    label: 'Commits in log',
    help: 'How many commits the log section lists.',
    control: 'number',
    min: 1,
    relevant: (c) => c.output?.git?.includeLogs === true,
    cli: '--include-logs-count <count>',
    docs: `${DOCS}/configuration`,
    keywords: ['history'],
  },

  // ── Security ───────────────────────────────────────────────────────────────────────────
  {
    path: 'security.enableSecurityCheck',
    section: 'security',
    tier: 'essential',
    label: 'Secret scan',
    help: 'Scan files with Secretlint before packing and leave out any that look like they contain keys, tokens or passwords.',
    control: 'toggle',
    cli: '--no-security-check',
    docs: `${DOCS}/security`,
    keywords: ['secretlint', 'credentials', 'api key', 'password'],
  },

  // ── Tokens ─────────────────────────────────────────────────────────────────────────────
  {
    path: 'output.tokenBudget',
    section: 'tokens',
    tier: 'essential',
    label: 'Token budget',
    help: 'Repomix reports an error when the packed output is larger than this. The meter at the top of the panel uses it as its limit.',
    control: 'budget',
    min: 1,
    cli: '--token-budget <number>',
    since: '1.15',
    docs: `${DOCS}/configuration`,
    keywords: ['limit', 'context window', 'max'],
  },
  {
    path: 'tokenCount.encoding',
    section: 'tokens',
    tier: 'common',
    label: 'Tokenizer',
    help: 'Encoding behind every token count. o200k_base fits GPT-4o-class models. Other model families count differently, sometimes by 20 percent or more, so leave headroom.',
    control: 'select',
    options: [
      { value: 'o200k_base', label: 'o200k_base', help: 'GPT-4o and newer. The default.' },
      { value: 'cl100k_base', label: 'cl100k_base', help: 'GPT-4 and GPT-3.5.' },
      { value: 'p50k_base', label: 'p50k_base', help: 'Older completion models.' },
      { value: 'p50k_edit', label: 'p50k_edit', help: 'Older edit models.' },
      { value: 'r50k_base', label: 'r50k_base', help: 'GPT-3 era models.' },
    ],
    cli: '--token-count-encoding <encoding>',
    docs: `${DOCS}/configuration`,
    keywords: ['encoding', 'tiktoken', 'gpt'],
  },
  {
    path: 'output.topFilesLength',
    section: 'tokens',
    tier: 'advanced',
    label: 'Top files in CLI report',
    help: 'How many of the largest files the Repomix command line lists after packing. Does not change the output.',
    control: 'number',
    min: 0,
    cli: '--top-files-len <number>',
    docs: `${DOCS}/configuration`,
    keywords: ['report', 'summary'],
  },
  {
    path: 'output.tokenCountTree',
    section: 'tokens',
    tier: 'advanced',
    label: 'Token tree in CLI report',
    help: 'Print a tree with token counts after packing on the command line. A number hides entries below that many tokens. Does not change the output.',
    control: 'tokenTree',
    cli: '--token-count-tree [threshold]',
    docs: `${DOCS}/configuration`,
    keywords: ['report', 'tree'],
  },
];

const BY_PATH = new Map(SETTINGS.map((s) => [s.path, s]));

export const settingAt = (path: string): SettingDef | undefined => BY_PATH.get(path);

export const settingsOf = (section: SectionId): SettingDef[] => SETTINGS.filter((s) => s.section === section);

/** Budget presets offered next to the token budget field. */
export const BUDGET_PRESETS = [32_000, 128_000, 200_000, 400_000, 1_000_000, 2_000_000] as const;
