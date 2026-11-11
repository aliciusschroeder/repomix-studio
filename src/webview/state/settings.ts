// Which settings a section shows: the filter, the Changed toggle, tiers and `Show n more`.
import { SECTIONS, SETTINGS, type SectionDef, type SectionId, type SettingDef, type Tier } from '../../shared/catalog';
import { isModified } from '../../shared/configOps';
import type { ConfigIssue, RepomixConfig } from '../../shared/model';

const TIER_ORDER: Record<Tier, number> = { essential: 0, common: 1, advanced: 2 };

const haystack = new WeakMap<SettingDef, string>();
const textOf = (def: SettingDef): string => {
  let text = haystack.get(def);
  if (text === undefined) {
    text = [def.label, def.path, def.help, ...(def.keywords ?? []), ...(def.options ?? []).map((o) => o.label)]
      .join('\n')
      .toLowerCase();
    haystack.set(def, text);
  }
  return text;
};

/** Every word of the query must occur in the label, key, help, keywords or option labels. */
export function matchesFilter(def: SettingDef, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = textOf(def);
  return words.every((w) => text.includes(w));
}

export const isChanged = (config: RepomixConfig, def: SettingDef): boolean => isModified(config, def.path);

export interface FilterOptions {
  query: string;
  changedOnly: boolean;
}

export const filterActive = (f: FilterOptions): boolean => f.query.trim() !== '' || f.changedOnly;

export interface SectionRows {
  def: SectionDef;
  /** Settings to render, in tier order. */
  rows: SettingDef[];
  /** Advanced settings folded behind `Show n more`. */
  folded: SettingDef[];
  /** Settings of this section that differ from the default. */
  changed: number;
  /** Whether the section has anything to show under the active filter. */
  visible: boolean;
}

export interface RowOptions {
  filter: FilterOptions;
  showAdvanced: boolean;
  /** The user unfolded advanced settings in this section. */
  expanded: boolean;
}

export function sectionRows(def: SectionDef, config: RepomixConfig, opts: RowOptions): SectionRows {
  const all = SETTINGS.filter((s) => s.section === def.id).sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier]);
  const changed = all.filter((s) => isChanged(config, s)).length;
  const relevant = all.filter((s) => !s.relevant || s.relevant(config));
  if (filterActive(opts.filter)) {
    const rows = relevant.filter(
      (s) => matchesFilter(s, opts.filter.query) && (!opts.filter.changedOnly || isChanged(config, s)),
    );
    return { def, rows, folded: [], changed, visible: rows.length > 0 };
  }
  const rows: SettingDef[] = [];
  const folded: SettingDef[] = [];
  for (const s of relevant) {
    // A changed advanced setting always stays visible, so nothing that differs from the default is hidden.
    if (s.tier !== 'advanced' || opts.showAdvanced || opts.expanded || isChanged(config, s)) rows.push(s);
    else folded.push(s);
  }
  return { def, rows, folded, changed, visible: true };
}

export function allSections(
  config: RepomixConfig,
  filter: FilterOptions,
  showAdvanced: boolean,
  expanded: ReadonlySet<SectionId> | readonly string[],
): SectionRows[] {
  const has = (id: SectionId) => (Array.isArray(expanded) ? expanded.includes(id) : (expanded as Set<string>).has(id));
  return SECTIONS.map((def) => sectionRows(def, config, { filter, showAdvanced, expanded: has(def.id) }));
}

/** Issues that belong to a setting: its own path or anything below it. */
export const issuesFor = (issues: readonly ConfigIssue[], path: string): ConfigIssue[] =>
  issues.filter((i) => i.path === path || i.path.startsWith(`${path}.`) || i.path.startsWith(`${path}[`));

/** Issues no setting row will show (file-level problems and unknown keys). */
export const looseIssues = (issues: readonly ConfigIssue[]): ConfigIssue[] =>
  issues.filter((i) => !SETTINGS.some((s) => i.path === s.path || i.path.startsWith(`${s.path}.`)));
