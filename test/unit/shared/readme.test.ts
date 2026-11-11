// README.md is what users see in the Extensions view: its settings table follows package.json, and its text
// follows the copy rules in docs/DESIGN.md.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { README, renderReadme } from '../../../scripts/gen-readme-settings.mjs';

const ROOT = path.resolve(__dirname, '../../..');
const readme = fs.readFileSync(README, 'utf8');
const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
  contributes: { configuration: { properties: Record<string, unknown> }[] };
};

// Names that keep their capitals in a sentence-case heading.
const PROPER_NAMES = new Set(['Repomix', 'Studio', 'Scope', 'Editor', 'Restricted', 'Mode', 'Code']);

describe('README.md', () => {
  it('has an up-to-date settings table (node scripts/gen-readme-settings.mjs)', () => {
    expect(renderReadme(readme)).toBe(readme);
    for (const category of pkg.contributes.configuration) {
      for (const id of Object.keys(category.properties)) expect(readme).toContain(`| \`${id}\` |`);
    }
  });

  it('links images over https or as relative PNG files', () => {
    const images = [...readme.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map((m) => m[1] as string);
    expect(images.length).toBeGreaterThanOrEqual(3);
    for (const src of images) expect(src, src).toMatch(/^(https:\/\/\S+|(?!\/)(?!\.\.)[\w./-]+\.png)$/);
    for (const shot of ['sidebar', 'scope-editor', 'processing']) {
      expect(images).toContain(`media/screenshots/${shot}.png`);
    }
  });

  it('follows the copy rules: no emoji, middle dots or trailing arrows, sentence-case headings', () => {
    for (const text of [readme, changelog]) {
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toContain('·');
      expect(text).not.toMatch(/(→|(?<!-)->|»)\s*$/m);
      for (const heading of text.match(/^#{1,6} .+$/gm) ?? []) {
        const words = heading.replace(/^#+ /, '').split(' ').slice(1);
        for (const word of words.filter((w) => !PROPER_NAMES.has(w)))
          expect(word, heading).not.toMatch(/^[A-Z][a-z]+$/);
      }
    }
  });

  it('has a changelog entry for the current version', () => {
    expect(changelog).toContain(`## ${pkg.version}`);
  });
});
