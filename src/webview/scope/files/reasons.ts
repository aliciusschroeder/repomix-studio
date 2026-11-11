// Short words for why an entry is out of scope, and for files whose content Repomix skips.
import {
  EXCLUDE_MASK,
  IGNORE_MASK,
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
  type SourceId,
  T_SKIP_BINARY,
  T_SKIP_ENCODING,
  T_SKIP_SIZE,
} from '../../../shared/model';

/** Reason bits in the order a row names them: the most specific and actionable first. */
export const REASON_ORDER: readonly { bit: number; tag: string; label: string }[] = [
  { bit: R_SYMLINK, tag: 'symlink', label: 'Symbolic link: Repomix never follows or packs links' },
  { bit: R_SPECIAL, tag: 'special', label: 'Not a regular file' },
  { bit: R_OUTPUT_FILE, tag: 'output', label: "Repomix's own output file" },
  { bit: R_CUSTOM, tag: 'ignore', label: 'Ignore pattern in the config' },
  { bit: R_REPOMIXIGNORE, tag: '.repomixignore', label: 'Rule in a .repomixignore file' },
  { bit: R_GITIGNORE, tag: '.gitignore', label: 'Rule in a .gitignore file' },
  { bit: R_DOTIGNORE, tag: '.ignore', label: 'Rule in an .ignore file' },
  { bit: R_GIT_EXCLUDE, tag: 'git exclude', label: 'Line in .git/info/exclude' },
  { bit: R_DEFAULT, tag: 'default', label: "One of Repomix's default patterns" },
  { bit: R_INCLUDE_MISS, tag: 'not included', label: 'No include pattern matches' },
];

/** The first reason bit of `flags` in display order, or 0 when the entry is in scope. */
export function primaryReason(flags: number): number {
  if ((flags & EXCLUDE_MASK) === 0) return 0;
  for (const r of REASON_ORDER) if (flags & r.bit) return r.bit;
  return 0;
}

export function reasonTag(flags: number): string | undefined {
  const bit = primaryReason(flags);
  return REASON_ORDER.find((r) => r.bit === bit)?.tag;
}

/** Every reason of `flags` in plain words. */
export function reasonLabels(flags: number): string[] {
  return REASON_ORDER.filter((r) => flags & r.bit).map((r) => r.label);
}

export const isUnscanned = (flags: number) => (flags & R_UNSCANNED) !== 0;

/** Ignore source that owns a reason bit, for "hidden by" texts. */
export const SOURCE_OF_BIT: Partial<Record<number, SourceId>> = {
  [R_DEFAULT]: 'defaults',
  [R_GITIGNORE]: 'gitignore',
  [R_DOTIGNORE]: 'dotignore',
  [R_REPOMIXIGNORE]: 'repomixignore',
  [R_GIT_EXCLUDE]: 'gitExclude',
  [R_OUTPUT_FILE]: 'outputFile',
};

export const SOURCE_LABEL: Record<SourceId, string> = {
  gitignore: '.gitignore',
  dotignore: '.ignore',
  repomixignore: '.repomixignore',
  defaults: 'Default patterns',
  gitExclude: '.git/info/exclude',
  outputFile: 'Output file',
};

/** Ignore bits only (an unscanned folder is always hidden by one of these). */
export const ignoreBits = (flags: number) => flags & IGNORE_MASK;

export function skipLabel(state: number): string | undefined {
  switch (state) {
    case T_SKIP_BINARY:
      return 'binary';
    case T_SKIP_SIZE:
      return 'too large';
    case T_SKIP_ENCODING:
      return 'undecodable';
    default:
      return undefined;
  }
}

export function skipSentence(state: number): string | undefined {
  switch (state) {
    case T_SKIP_BINARY:
      return 'Binary file: Repomix lists it in the directory tree but packs no content.';
    case T_SKIP_SIZE:
      return 'Larger than the maximum file size: listed in the directory tree, no content packed.';
    case T_SKIP_ENCODING:
      return 'Could not be decoded as text: listed in the directory tree, no content packed.';
    default:
      return undefined;
  }
}
