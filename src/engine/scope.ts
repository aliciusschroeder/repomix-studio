// Scope evaluation (DESIGN §4.3): per-source sets from frozen Repomix runs, composed into flags, levels and the
// per-rule sets the UI shows.
import path from 'node:path';
import { bitGet, bitSet, bitsAndNot, bitsForEach, bitsNew } from '../shared/bits';
import type { EngineRule, ExplainRaw, PreviewParams, PreviewResult } from '../shared/engineProtocol';
import type { Bits, FileLevel, OutputPattern, ReasonDetail, RuleSets, SourceId, SourceInfo } from '../shared/model';
import {
  KIND_DIR,
  KIND_FILE,
  KIND_SYMLINK,
  LEVEL_COMPRESS,
  LEVEL_FULL,
  LEVEL_TREE_ONLY,
  R_CUSTOM,
  R_DEFAULT,
  R_DOTIGNORE,
  R_GIT_EXCLUDE,
  R_GITIGNORE,
  R_INCLUDE_MISS,
  R_OUTPUT_FILE,
  R_REPOMIXIGNORE,
  R_SPECIAL,
  R_SYMLINK,
  R_UNSCANNED,
} from '../shared/model';
import { type GlobRunner, isSkippedIgnorePattern, type RunSpec } from './globRuns';
import { IGNORE_FILE_SOURCES, type IgnoreFileSet, type IgnoreFileSource, IgnoreFiles } from './ignoreFiles';
import type { MergedConfig, MinimatchLike, RepomixApi, RepomixLevel } from './repomixAdapter';
import type { SnapFs } from './snapFs';
import type { Universe } from './universe';
import { forEachChunked, toRel } from './util';

interface RunSet {
  bits: Bits;
  frontier: Set<string>;
}

/** Result of one evaluation of a config against the universe. */
export interface Evaluation {
  rev: number;
  configRev: number;
  merged: MergedConfig;
  rules: EngineRule[];
  flags: Uint16Array;
  levels: Uint8Array;
  /** Files the include list selects. */
  inc: Bits;
  /** Entries with at least one ignore reason. */
  anyIgnore: Bits;
  /** Files in scope. */
  inScope: Bits;
  /** Per entry: number of enabled ignore sources (each custom line counts once) that exclude it. */
  reasonCount: Uint8Array;
  /** What the ignore files exclude under this config. */
  ignoreSet: IgnoreFileSet;
  ruleSets: Record<string, RuleSets>;
  sources: Partial<Record<SourceId, RuleSets>>;
  sourceInfo: SourceInfo[];
  frontier: Set<string>;
}

const FLAG_BY_SOURCE: Record<IgnoreFileSource, number> = {
  gitignore: R_GITIGNORE,
  dotignore: R_DOTIGNORE,
  repomixignore: R_REPOMIXIGNORE,
};

const LEVEL_CODE: Record<RepomixLevel, number> = {
  full: LEVEL_FULL,
  compress: LEVEL_COMPRESS,
  'directory-only': LEVEL_TREE_ONLY,
};

const toOutputPattern = (pattern: string, level: FileLevel | undefined): OutputPattern =>
  level === 'treeOnly'
    ? { pattern, directoryStructureOnly: true }
    : level === 'full'
      ? { pattern }
      : { pattern, compress: true };

/** Default patterns per frozen run when computing the defaults set. */
const DEFAULTS_PER_RUN = 15;

const xorBits = (a: Bits, b: Bits): Bits => {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] ?? 0) ^ (b[i] ?? 0);
  return out;
};

const orInto = (target: Bits, source: Bits): void => {
  for (let i = 0; i < target.length; i++) target[i] = (target[i] ?? 0) | (source[i] ?? 0);
};

const andInto = (target: Bits, source: Bits): void => {
  for (let i = 0; i < target.length; i++) target[i] = (target[i] ?? 0) & (source[i] ?? 0);
};

const isNegated = (pattern: string): boolean => pattern.startsWith('!');

/**
 * Where each rule of one list sits in the config array: enabled rules are matched to config items by text in
 * order; a switched-off rule gets the index it would be inserted at.
 */
function bindRules(rules: EngineRule[], items: string[]): Map<string, { enabled: boolean; index: number }> {
  const out = new Map<string, { enabled: boolean; index: number }>();
  let next = 0;
  for (const rule of rules) {
    if (!rule.enabled) {
      out.set(rule.id, { enabled: false, index: next });
      continue;
    }
    let found = -1;
    for (let j = next; j < items.length; j++) {
      if (items[j] === rule.pattern) {
        found = j;
        break;
      }
    }
    if (found >= 0) next = found + 1;
    out.set(rule.id, { enabled: found >= 0, index: found >= 0 ? found : next });
  }
  return out;
}

const withItem = <T>(items: T[], index: number, item: T): T[] => [
  ...items.slice(0, index),
  item,
  ...items.slice(index),
];
const withoutItem = <T>(items: T[], index: number): T[] => [...items.slice(0, index), ...items.slice(index + 1)];
const replacedItem = <T>(items: T[], index: number, item: T): T[] => items.map((x, i) => (i === index ? item : x));

/** Per-universe evaluator. Glob results are cached by pattern text for the lifetime of the universe. */
export class Scope {
  private readonly n: number;
  private candidates!: Bits;
  private candidateFiles!: Bits;
  private defaults!: RunSet;
  private gitExclude!: RunSet;
  private outputFile!: RunSet;
  private ignoreFiles!: IgnoreFiles;
  /** Ignore files with every source switched on, for the effect of switching a disabled one on. */
  private ignoreFilesAll?: IgnoreFiles;
  /** Rule lines of `.git/info/exclude` as Repomix parses them (trimmed, no blanks or comments). */
  private gitExcludeLines: { line: number; pattern: string }[] = [];
  private hasGitExclude = false;
  private readonly customSets = new Map<string, RunSet>();
  private readonly includeSets = new Map<string, RunSet>();
  private readonly negationSets = new Map<string, RunSet>();
  private readonly levelMatchers = new Map<string, Bits>();
  private readonly explainMatchers = new Map<string, (path: string) => boolean>();

  constructor(
    private readonly rx: RepomixApi,
    private readonly snap: SnapFs,
    private readonly runner: GlobRunner,
    readonly universe: Universe,
    /** The config the universe was scanned with; its bulk inputs hold for every evaluation of this scope. */
    private readonly bulk: MergedConfig,
  ) {
    this.n = universe.paths.length;
  }

  /** Computes the sets that do not depend on pattern edits. */
  async prepare(): Promise<void> {
    const { bulk } = this;
    const all = await this.runner.frozen(bulk, {});
    this.candidates = this.bitsOf(all.paths);
    this.candidateFiles = new Uint8Array(this.candidates);
    andInto(this.candidateFiles, this.universe.files);
    this.defaults = await this.defaultsSet();
    this.gitExclude = await this.excludedBy({ useGitExclude: true });
    this.outputFile = await this.excludedBy({
      output: { filePath: bulk.output.filePath, splitOutput: bulk.output.splitOutput },
    });
    const exclude = this.snap.cachedText(path.join(this.snap.root, '.git', 'info', 'exclude'));
    this.hasGitExclude = typeof exclude === 'string';
    this.gitExcludeLines = (exclude ?? '')
      .split('\n')
      .map((raw, k) => ({ line: k + 1, pattern: raw.trim() }))
      .filter((l) => l.pattern && !l.pattern.startsWith('#'));
    const options = { useGitignore: bulk.ignore.useGitignore, useDotIgnore: bulk.ignore.useDotIgnore };
    this.ignoreFiles = await IgnoreFiles.evaluate(this.rx, this.snap, this.universe, options);
    if (!options.useGitignore || !options.useDotIgnore) {
      this.ignoreFilesAll = await IgnoreFiles.evaluate(this.rx, this.snap, this.universe, {
        useGitignore: true,
        useDotIgnore: true,
      });
    }
  }

  private bitsOf(paths: string[]): Bits {
    const bits = bitsNew(this.n);
    const index = this.universe.index;
    for (const p of paths) {
      const i = index.get(p);
      if (i !== undefined) bitSet(bits, i);
    }
    return bits;
  }

  /** Candidates a run with only `spec` switched on leaves out. */
  private async excludedBy(spec: RunSpec): Promise<RunSet> {
    const run = await this.runner.frozen(this.bulk, spec);
    return { bits: bitsAndNot(this.candidates, this.bitsOf(run.paths)), frontier: run.frontier };
  }

  /**
   * Entries the default patterns exclude. One fast-glob pass with all ~90 default globs tests every entry against
   * every glob in a single synchronous call, too long a stall on a large tree, so the list runs in groups as
   * custom lines. Repomix merges defaults and custom lines into the same ignore list, and exclusion composes as a
   * union, so the result is the same (the parity tests compare it with `useDefaultPatterns` runs of Repomix).
   */
  private async defaultsSet(): Promise<RunSet> {
    const bits = bitsNew(this.n);
    const frontier = new Set<string>();
    const list = this.rx.defaultIgnoreList;
    for (let k = 0; k < list.length; k += DEFAULTS_PER_RUN) {
      const part = await this.excludedBy({ customPatterns: list.slice(k, k + DEFAULTS_PER_RUN) });
      orInto(bits, part.bits);
      for (const f of part.frontier) frontier.add(f);
    }
    return { bits, frontier };
  }

  /** `ign(p)`: entries one custom ignore line excludes. Repomix skips negated lines, so those exclude nothing. */
  async custom(pattern: string): Promise<RunSet> {
    let set = this.customSets.get(pattern);
    if (!set) {
      set = isSkippedIgnorePattern(pattern)
        ? { bits: bitsNew(this.n), frontier: new Set() }
        : await this.excludedBy({ customPatterns: [pattern] });
      this.customSets.set(pattern, set);
    }
    return set;
  }

  /** Files one positive include pattern selects on its own. */
  private async includeSet(pattern: string): Promise<RunSet> {
    let set = this.includeSets.get(pattern);
    if (!set) {
      const run = await this.runner.frozen(this.bulk, { include: [pattern] });
      const bits = this.bitsOf(run.paths);
      andInto(bits, this.universe.files);
      set = { bits, frontier: run.frontier };
      this.includeSets.set(pattern, set);
    }
    return set;
  }

  /** Files an include negation `!x` takes away from the patterns before it (globby turns it into an ignore). */
  private async negationSet(pattern: string): Promise<RunSet> {
    let set = this.negationSets.get(pattern);
    if (!set) {
      const run = await this.runner.frozen(this.bulk, { include: [pattern] });
      const kept = this.bitsOf(run.paths);
      set = { bits: bitsAndNot(this.candidateFiles, kept), frontier: run.frontier };
      this.negationSets.set(pattern, set);
    }
    return set;
  }

  /**
   * `inc(list)`, composed from per-pattern runs the way globby splits a pattern list into tasks: a negation
   * removes its files from every positive pattern before it; a list of negations only starts from `**\/*`.
   */
  async includeOf(list: string[], frontier?: Set<string>): Promise<Bits> {
    let items = [...new Set(list)];
    if (items.length === 0) return new Uint8Array(this.candidateFiles);
    if (items.every(isNegated)) items = ['**/*', ...items];
    const result = bitsNew(this.n);
    const removedAfter = bitsNew(this.n);
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i] as string;
      const set = isNegated(item) ? await this.negationSet(item) : await this.includeSet(item);
      if (frontier) for (const f of set.frontier) frontier.add(f);
      if (isNegated(item)) orInto(removedAfter, set.bits);
      else orInto(result, bitsAndNot(set.bits, removedAfter));
    }
    return result;
  }

  /**
   * Files a detail-level pattern matches (minimatch with `dot: true`, as `resolveFileLevel` uses it). Like
   * Repomix, the path is matched with every `\` turned into `/`, so a file named `a\b` on POSIX is tested as `a/b`.
   */
  private levelMatch(pattern: string): Bits {
    let bits = this.levelMatchers.get(pattern);
    if (!bits) {
      bits = bitsNew(this.n);
      const matcher: MinimatchLike = this.rx.newMinimatch(pattern);
      const out = bits;
      bitsForEach(this.universe.files, (i) => {
        if (matcher.match((this.universe.paths[i] as string).replaceAll('\\', '/'))) bitSet(out, i);
      });
      this.levelMatchers.set(pattern, bits);
    }
    return bits;
  }

  /** Level of one file through Repomix's own `resolveFileLevel`. */
  private levelOf(index: number, patterns: OutputPattern[], compress: boolean): number {
    return LEVEL_CODE[this.rx.resolveFileLevel(this.universe.paths[index] as string, { patterns, compress })];
  }

  /** LEVEL_* per entry for a detail-level list and `output.compress`. */
  async levelsFor(patterns: OutputPattern[], compress: boolean): Promise<Uint8Array> {
    const levels = new Uint8Array(this.n);
    const base = compress ? LEVEL_COMPRESS : LEVEL_FULL;
    bitsForEach(this.universe.files, (i) => {
      levels[i] = base;
    });
    if (patterns.length === 0) return levels;
    const touched = bitsNew(this.n);
    for (const p of patterns) orInto(touched, this.levelMatch(p.pattern));
    const indexes: number[] = [];
    bitsForEach(touched, (i) => indexes.push(i));
    await forEachChunked(indexes.length, (k) => {
      const i = indexes[k] as number;
      levels[i] = this.levelOf(i, patterns, compress);
    });
    return levels;
  }

  /** Files whose level differs between two pattern lists; only files matched by `changed` can differ. */
  private levelDiff(changed: string[], a: OutputPattern[], b: OutputPattern[], compress: boolean): Bits {
    const out = bitsNew(this.n);
    const candidates = bitsNew(this.n);
    for (const p of changed) orInto(candidates, this.levelMatch(p));
    bitsForEach(candidates, (i) => {
      if (this.levelOf(i, a, compress) !== this.levelOf(i, b, compress)) bitSet(out, i);
    });
    return out;
  }

  /** Files in scope for a given include set and set of exclusions. */
  private inScopeOf(inc: Bits, excluded: Bits): Bits {
    const out = bitsAndNot(inc, excluded);
    andInto(out, this.universe.files);
    return out;
  }

  /** Builds the full evaluation of one config. */
  async evaluate(rev: number, configRev: number, merged: MergedConfig, rules: EngineRule[]): Promise<Evaluation> {
    const n = this.n;
    const u = this.universe;
    const frontier = new Set<string>();
    const inc = await this.includeOf(merged.include, frontier);

    const customPatterns = merged.ignore.customPatterns;
    const customSets: RunSet[] = [];
    for (const p of customPatterns) customSets.push(await this.custom(p));
    for (const s of customSets) for (const f of s.frontier) frontier.add(f);

    const enabled = this.enabledSources(merged);
    const sourceSets = this.sourceSets();
    const reasonCount = new Uint8Array(n);
    const anyIgnore = bitsNew(n);
    const count = (bits: Bits) => {
      orInto(anyIgnore, bits);
      bitsForEach(bits, (i) => {
        if ((reasonCount[i] as number) < 255) reasonCount[i] = (reasonCount[i] as number) + 1;
      });
    };
    const customUnion = bitsNew(n);
    for (const s of customSets) {
      orInto(customUnion, s.bits);
      count(s.bits);
    }
    for (const id of ['defaults', 'gitExclude', 'outputFile'] as const) if (enabled[id]) count(sourceSets[id]);
    const ignoreSet = await this.ignoreFileSet(merged, anyIgnore);
    // One `ignore` matcher decides for all ignore files together, so they count as one reason.
    count(ignoreSet.any);
    const inScope = this.inScopeOf(inc, anyIgnore);

    const flags = new Uint16Array(n);
    const hasIncluded = new Uint8Array(n);
    for (let i = n - 1; i >= 0; i--) {
      const kind = u.kinds[i];
      let f = 0;
      if (kind === KIND_SYMLINK) f |= R_SYMLINK;
      else if (kind === KIND_FILE) {
        if (!bitGet(inc, i)) f |= R_INCLUDE_MISS;
        else hasIncluded[i] = 1;
      } else if (kind === KIND_DIR) {
        // A folder is "not included" when no file below it is; for an unread folder that is unknown.
        if (bitGet(u.unscanned, i)) f |= R_UNSCANNED;
        else if (!hasIncluded[i]) f |= R_INCLUDE_MISS;
      } else f |= R_SPECIAL;
      const parent = u.parent[i] as number;
      if (hasIncluded[i] && parent >= 0) hasIncluded[parent] = 1;
      if (bitGet(customUnion, i)) f |= R_CUSTOM;
      if (enabled.defaults && bitGet(sourceSets.defaults, i)) f |= R_DEFAULT;
      if (enabled.gitExclude && bitGet(sourceSets.gitExclude, i)) f |= R_GIT_EXCLUDE;
      if (bitGet(sourceSets.outputFile, i)) f |= R_OUTPUT_FILE;
      for (const source of IGNORE_FILE_SOURCES) if (bitGet(ignoreSet.bySource[source], i)) f |= FLAG_BY_SOURCE[source];
      flags[i] = f;
    }

    const outputPatterns = merged.output.patterns ?? [];
    const levels = await this.levelsFor(outputPatterns, merged.output.compress);
    const ev: Evaluation = {
      rev,
      configRev,
      merged,
      rules,
      flags,
      levels,
      inc,
      anyIgnore,
      inScope,
      reasonCount,
      ignoreSet,
      ruleSets: {},
      sources: {},
      sourceInfo: [],
      frontier,
    };
    await this.ruleSetsFor(ev);
    this.sourceSetsFor(ev, enabled, { ...sourceSets, ...this.ignoreSourceSets(enabled, ignoreSet) });
    return ev;
  }

  private enabledSources(merged: MergedConfig): Record<SourceId, boolean> {
    return {
      gitignore: merged.ignore.useGitignore,
      dotignore: merged.ignore.useDotIgnore,
      repomixignore: true,
      defaults: merged.ignore.useDefaultPatterns,
      gitExclude: merged.ignore.useGitignore,
      outputFile: true,
    };
  }

  /**
   * The ignore-file set for a config. globby's search for ignore files skips folders the config's ignore globs
   * hide (`hidden` is a superset of those); only when an ignore file lies below one does the set need the
   * config's own search.
   */
  private async ignoreFileSet(merged: MergedConfig, hidden: Bits): Promise<IgnoreFileSet> {
    if (!this.ignoreFiles.mayBeHidden(hidden)) return this.ignoreFiles.base;
    const ignore = await this.runner.ignoreList(merged);
    return this.ignoreFiles.forSearchIgnore(this.ignoreFiles.searchIgnoreOf(ignore));
  }

  private ignoreSourceSets(enabled: Record<SourceId, boolean>, set: IgnoreFileSet): Record<IgnoreFileSource, Bits> {
    const fromFiles = (id: IgnoreFileSource) =>
      enabled[id] ? set.bySource[id] : (this.ignoreFilesAll?.base.bySource[id] ?? bitsNew(this.n));
    return {
      gitignore: fromFiles('gitignore'),
      dotignore: fromFiles('dotignore'),
      repomixignore: set.bySource.repomixignore,
    };
  }

  private sourceSets(): Record<'defaults' | 'gitExclude' | 'outputFile', Bits> {
    return {
      defaults: this.defaults.bits,
      gitExclude: this.gitExclude.bits,
      outputFile: this.outputFile.bits,
    };
  }

  /** Files in the include set whose only ignore reason is `bits`. */
  private onlyReason(ev: Evaluation, bits: Bits): Bits {
    const out = bitsNew(this.n);
    bitsForEach(bits, (i) => {
      if (ev.reasonCount[i] === 1 && bitGet(ev.inc, i) && bitGet(this.universe.files, i)) bitSet(out, i);
    });
    return out;
  }

  /**
   * Adds the unread folders a rule could reach into. Every frozen walk runs into every unread folder, so the run's
   * frontier is narrowed to folders the rule's globs could match below (minimatch partial matching).
   */
  private withFrontier(sets: RuleSets, frontier: Set<string>, globs: string[]): RuleSets {
    if (frontier.size === 0) return sets;
    const matchers = globs.map((g) => this.rx.newMinimatch(g));
    const reachable = [...frontier]
      .map((f) => toRel(this.snap.root, f))
      .filter((dir) => matchers.some((m) => m.match(dir, true) || m.match(dir)));
    return reachable.length === 0 ? sets : { ...sets, frontier: reachable.slice(0, 20) };
  }

  /** Globs Repomix effectively uses for one custom ignore line. */
  private ignoreGlobs(pattern: string): string[] {
    return isSkippedIgnorePattern(pattern) ? [] : this.rx.expandIgnorePattern(pattern);
  }

  private async ruleSetsFor(ev: Evaluation): Promise<void> {
    const { merged } = ev;
    const byList = (list: string) => ev.rules.filter((r) => r.list === list);

    const includeRules = byList('include');
    const includeBinding = bindRules(includeRules, merged.include);
    for (const rule of includeRules) {
      const bound = includeBinding.get(rule.id);
      if (!bound) continue;
      const other = bound.enabled
        ? withoutItem(merged.include, bound.index)
        : withItem(merged.include, bound.index, rule.pattern);
      ev.ruleSets[rule.id] = await this.includeRuleSets(ev, rule.pattern, other);
    }

    for (const rule of byList('ignore')) {
      const set = await this.custom(rule.pattern);
      const effect = rule.enabled ? this.onlyReason(ev, set.bits) : new Uint8Array(ev.inScope);
      if (!rule.enabled) andInto(effect, set.bits);
      ev.ruleSets[rule.id] = this.withFrontier(
        { match: set.bits, effect },
        set.frontier,
        this.ignoreGlobs(rule.pattern),
      );
    }

    const levelRules = byList('level');
    const patterns = merged.output.patterns ?? [];
    const levelBinding = bindRules(
      levelRules,
      patterns.map((p) => p.pattern),
    );
    for (const rule of levelRules) {
      const bound = levelBinding.get(rule.id);
      if (!bound) continue;
      const other = bound.enabled
        ? withoutItem(patterns, bound.index)
        : withItem(patterns, bound.index, toOutputPattern(rule.pattern, rule.level));
      ev.ruleSets[rule.id] = {
        match: this.levelMatch(rule.pattern),
        effect: this.levelDiff([rule.pattern], patterns, other, merged.output.compress),
      };
    }
  }

  /** Sets of an include line: what it matches, and the files that flip between the two lists. */
  private async includeRuleSets(ev: Evaluation, pattern: string, otherList: string[]): Promise<RuleSets> {
    const frontier = new Set<string>();
    const body = isNegated(pattern) ? pattern.slice(1) : pattern;
    const matchSet = body ? await this.includeSet(body) : undefined;
    for (const f of matchSet?.frontier ?? []) frontier.add(f);
    const effect = bitsAndNot(xorBits(await this.includeOf(otherList, frontier), ev.inc), ev.anyIgnore);
    andInto(effect, this.universe.files);
    return this.withFrontier({ match: matchSet?.bits ?? bitsNew(this.n), effect }, frontier, body ? [body] : []);
  }

  private sourceSetsFor(ev: Evaluation, enabled: Record<SourceId, boolean>, sets: Record<SourceId, Bits>): void {
    for (const id of ['gitignore', 'dotignore', 'repomixignore', 'defaults', 'gitExclude', 'outputFile'] as const) {
      const match = sets[id];
      let effect: Bits;
      if (enabled[id]) {
        effect = this.onlyReason(ev, match);
      } else {
        // Switching an ignore-file source on can also change how the other files' rules combine, so the
        // what-if uses the matcher built with every ignore file.
        const whatIf = id === 'gitignore' || id === 'dotignore' ? (this.ignoreFilesAll?.base.any ?? match) : match;
        effect = new Uint8Array(ev.inScope);
        andInto(effect, whatIf);
      }
      ev.sources[id] = { match, effect };
    }
    const fileInfo = (id: IgnoreFileSource) =>
      enabled[id] ? this.ignoreFiles.files[id] : (this.ignoreFilesAll?.files[id] ?? []);
    const ruleCount = (list: { rules: number }[]) => list.reduce((sum, f) => sum + f.rules, 0);
    const fileSource = (id: IgnoreFileSource, configPath?: string): SourceInfo => ({
      id,
      enabled: enabled[id],
      ...(configPath ? { configPath } : {}),
      files: fileInfo(id),
      ruleCount: ruleCount(fileInfo(id)),
    });
    const excludeRules = this.gitExcludeLines.filter((l) => !l.pattern.startsWith('!'));
    ev.sourceInfo = [
      fileSource('gitignore', 'ignore.useGitignore'),
      fileSource('dotignore', 'ignore.useDotIgnore'),
      fileSource('repomixignore'),
      {
        id: 'defaults',
        enabled: enabled.defaults,
        configPath: 'ignore.useDefaultPatterns',
        files: [],
        ruleCount: this.rx.defaultIgnoreList.length,
      },
      {
        id: 'gitExclude',
        enabled: enabled.gitExclude,
        configPath: 'ignore.useGitignore',
        files: this.hasGitExclude ? [{ path: '.git/info/exclude', rules: excludeRules.length }] : [],
        ruleCount: excludeRules.length,
      },
      { id: 'outputFile', enabled: true, files: [], ruleCount: ev.merged.output.splitOutput ? 2 : 1 },
    ];
  }

  /** Sets for a rule that does not exist yet, or for an existing rule with new text. Never touches the disk. */
  async preview(ev: Evaluation, params: PreviewParams): Promise<PreviewResult> {
    const { list, pattern } = params;
    const merged = ev.merged;
    const sameList = ev.rules.filter((r) => r.list === list);
    const replaced = params.replaceId ? sameList.find((r) => r.id === params.replaceId) : undefined;
    const universeRev = this.universe.rev;

    if (list === 'include') {
      const bound = replaced ? bindRules(sameList, merged.include).get(replaced.id) : undefined;
      const items = !bound
        ? [...merged.include, pattern]
        : bound.enabled
          ? replacedItem(merged.include, bound.index, pattern)
          : withItem(merged.include, bound.index, pattern);
      return { universeRev, sets: await this.includeRuleSets(ev, pattern, items) };
    }

    if (list === 'ignore') {
      const set = await this.custom(pattern);
      const excluded = new Uint8Array(ev.anyIgnore);
      if (replaced?.enabled) {
        // Entries the replaced line alone excluded come back unless the new line excludes them as well.
        const old = (await this.custom(replaced.pattern)).bits;
        bitsForEach(old, (i) => {
          if (ev.reasonCount[i] === 1) excluded[i >> 3] = (excluded[i >> 3] as number) & ~(1 << (i & 7));
        });
      }
      orInto(excluded, set.bits);
      const effect = xorBits(this.inScopeOf(ev.inc, excluded), ev.inScope);
      return {
        universeRev,
        sets: this.withFrontier({ match: set.bits, effect }, set.frontier, this.ignoreGlobs(pattern)),
      };
    }

    const patterns = merged.output.patterns ?? [];
    const bound = replaced
      ? bindRules(
          sameList,
          patterns.map((p) => p.pattern),
        ).get(replaced.id)
      : undefined;
    const next = toOutputPattern(pattern, params.level ?? replaced?.level ?? 'compress');
    const items = !bound
      ? [...patterns, next]
      : bound.enabled
        ? replacedItem(patterns, bound.index, next)
        : withItem(patterns, bound.index, next);
    const changed = replaced ? [pattern, replaced.pattern] : [pattern];
    return {
      universeRev,
      sets: {
        match: this.levelMatch(pattern),
        effect: this.levelDiff(changed, patterns, items, merged.output.compress),
      },
    };
  }

  /** The topmost ancestor of `index` that is in `bits`, as a path, when the entry itself was not matched directly. */
  private viaOf(index: number, bits: Bits): string | undefined {
    const chain: number[] = [];
    for (let p = this.universe.parent[index] as number; p >= 0; p = this.universe.parent[p] as number) chain.push(p);
    for (let k = chain.length - 1; k >= 0; k--) {
      const a = chain[k] as number;
      if (bitGet(bits, a)) return this.universe.paths[a];
    }
    return undefined;
  }

  /** First of `globs` (fast-glob ignore semantics) that matches the entry or one of its ancestors. */
  private globHit(index: number, globs: string[]): { via?: string } | undefined {
    const matchers = globs.map((g) => {
      let m = this.explainMatchers.get(g);
      if (!m) {
        m = this.rx.picomatch(g, { dot: true });
        this.explainMatchers.set(g, m);
      }
      return m;
    });
    const chain: number[] = [];
    for (let p = index; p >= 0; p = this.universe.parent[p] as number) chain.push(p);
    for (let k = chain.length - 1; k >= 0; k--) {
      const a = chain[k] as number;
      const p = this.universe.paths[a] as string;
      if (matchers.some((m) => m(p))) return a === index ? {} : { via: p };
    }
    return undefined;
  }

  /** Why an entry is in or out of scope (the engine part; the host adds actions). */
  explain(ev: Evaluation, path: string, tokenState: number, tokens: number): ExplainRaw {
    const i = this.universe.index.get(path);
    if (i === undefined) {
      return {
        path,
        found: false,
        isDir: false,
        flags: 0,
        tokenState,
        tokens,
        reasons: [],
        includedBy: [],
        siblings: {},
      };
    }
    const flags = ev.flags[i] as number;
    const reasons: ReasonDetail[] = [];
    const siblings: Record<string, number> = {};
    const add = (detail: ReasonDetail) =>
      reasons.push(Object.fromEntries(Object.entries(detail).filter(([, v]) => v !== undefined)) as ReasonDetail);

    if (flags & R_INCLUDE_MISS) add({ flag: R_INCLUDE_MISS });
    if (flags & R_CUSTOM) {
      const ignoreRules = ev.rules.filter((r) => r.list === 'ignore' && r.enabled);
      for (const pattern of new Set(ev.merged.ignore.customPatterns)) {
        const set = this.customSets.get(pattern);
        if (!set || !bitGet(set.bits, i)) continue;
        const rule = ignoreRules.find((r) => r.pattern === pattern);
        add({ flag: R_CUSTOM, ruleId: rule?.id, pattern, via: this.viaOf(i, set.bits) });
        if (rule) {
          const only = this.onlyReason(ev, set.bits);
          let count = 0;
          bitsForEach(only, () => count++);
          siblings[rule.id] = count - (bitGet(only, i) ? 1 : 0);
        }
      }
    }
    if (flags & R_DEFAULT) {
      for (const pattern of this.rx.defaultIgnoreList) {
        const hit = this.globHit(i, this.rx.expandIgnorePattern(pattern));
        if (hit) {
          add({ flag: R_DEFAULT, pattern, via: hit.via });
          break;
        }
      }
    }
    for (const source of IGNORE_FILE_SOURCES) {
      const flag = FLAG_BY_SOURCE[source];
      if (!(flags & flag)) continue;
      const line = this.ignoreFiles.lines[ev.ignoreSet.ruleOf[i] as number];
      add({
        flag,
        file: line?.file,
        line: line?.line,
        pattern: line?.pattern,
        via: this.viaOf(i, ev.ignoreSet.any),
      });
    }
    if (flags & R_GIT_EXCLUDE) {
      for (const { line, pattern } of this.gitExcludeLines) {
        if (pattern.startsWith('!')) continue;
        const hit = this.globHit(i, this.rx.expandIgnorePattern(this.rx.gitExcludePatternToGlob(pattern)));
        if (hit) {
          add({ flag: R_GIT_EXCLUDE, file: '.git/info/exclude', line, pattern, via: hit.via });
          break;
        }
      }
    }
    if (flags & R_OUTPUT_FILE) add({ flag: R_OUTPUT_FILE, pattern: ev.merged.output.filePath });
    if (flags & R_SYMLINK) add({ flag: R_SYMLINK });
    if (flags & R_SPECIAL) add({ flag: R_SPECIAL });
    if (flags & R_UNSCANNED) add({ flag: R_UNSCANNED });

    const includedBy: string[] = [];
    const includeRules = ev.rules.filter((r) => r.list === 'include' && r.enabled);
    for (const pattern of new Set(ev.merged.include)) {
      if (isNegated(pattern)) continue;
      const set = this.includeSets.get(pattern);
      if (!set || !bitGet(set.bits, i)) continue;
      includedBy.push(pattern);
      add({ flag: 0, ruleId: includeRules.find((r) => r.pattern === pattern)?.id, pattern });
    }
    const levelRules = ev.rules.filter((r) => r.list === 'level' && r.enabled);
    const decidingLevel = (ev.merged.output.patterns ?? []).find((p) => bitGet(this.levelMatch(p.pattern), i));
    if (decidingLevel) {
      add({
        flag: 0,
        ruleId: levelRules.find((r) => r.pattern === decidingLevel.pattern)?.id,
        pattern: decidingLevel.pattern,
      });
    }

    return {
      path,
      found: true,
      isDir: this.universe.kinds[i] === KIND_DIR,
      flags,
      tokenState,
      tokens,
      reasons,
      includedBy,
      siblings,
    };
  }
}
