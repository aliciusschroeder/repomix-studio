// Root candidates (DESIGN §5.1): every workspace folder and every folder that holds a Repomix config. Pure.
import * as path from 'node:path';
import { CONFIG_FILE_NAMES, type RootCandidate } from '../shared/model';
import { isInside, relativeInside } from './paths';

export interface FolderInfo {
  name: string;
  path: string;
}

const priority = (name: string): number => {
  const index = (CONFIG_FILE_NAMES as readonly string[]).indexOf(name);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
};

/** Config file Repomix would use among the names found in one folder. */
export const winningConfig = (names: readonly string[]): string | undefined =>
  [...names].sort((a, b) => priority(a) - priority(b))[0];

/** Label of a folder: the workspace folder's name, plus the path below it for nested folders. */
export function labelFor(folders: readonly FolderInfo[], folder: string): string {
  const owner = [...folders].filter((f) => isInside(f.path, folder)).sort((a, b) => b.path.length - a.path.length)[0];
  if (!owner) return path.basename(folder);
  const rel = relativeInside(owner.path, folder);
  return rel ? `${owner.name}/${rel}` : owner.name;
}

/**
 * Workspace folders first (in workspace order), then folders with a config file below them, sorted by label.
 * `configFiles` are absolute paths of `repomix.config.*` files; `extra` are folders chosen by hand.
 */
export function buildCandidates(
  folders: readonly FolderInfo[],
  configFiles: readonly string[],
  extra: readonly string[] = [],
): RootCandidate[] {
  const namesByFolder = new Map<string, string[]>();
  for (const file of configFiles) {
    const name = path.basename(file);
    if (priority(name) === Number.MAX_SAFE_INTEGER) continue;
    const folder = path.dirname(file);
    namesByFolder.set(folder, [...(namesByFolder.get(folder) ?? []), name]);
  }
  const make = (folder: string): RootCandidate => {
    const configFile = winningConfig(namesByFolder.get(folder) ?? []);
    return { path: folder, label: labelFor(folders, folder), ...(configFile ? { configFile } : {}) };
  };
  const seen = new Set<string>();
  const out: RootCandidate[] = [];
  for (const folder of folders) {
    if (seen.has(folder.path)) continue;
    seen.add(folder.path);
    out.push(make(folder.path));
  }
  const nested = [...namesByFolder.keys(), ...extra]
    .filter((folder) => !seen.has(folder))
    .filter((folder, i, all) => all.indexOf(folder) === i)
    .map(make)
    .sort((a, b) => a.label.localeCompare(b.label));
  return [...out, ...nested];
}

/** The deepest candidate that contains `file` (a root that would see it). */
export const candidateContaining = (candidates: readonly RootCandidate[], file: string): RootCandidate | undefined =>
  [...candidates].filter((c) => isInside(c.path, file)).sort((a, b) => b.path.length - a.path.length)[0];
