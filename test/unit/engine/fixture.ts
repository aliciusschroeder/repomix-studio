// The hand-built fixture shared by the parity, rule-effect and explain tests.
//
//   <outer>/            a Git repository (has .git/info/exclude and a .gitignore)
//   <outer>/proj/       the usual root: a subfolder of the repository, so <outer>/.gitignore is a parent ignore file
import fs from 'node:fs';
import path from 'node:path';
import type { RepomixConfig } from '../../../src/shared/model';
import { portableTree, type TreeSpec, tempDir, writeTree } from './helpers';

const ts = (name: string) => `export const ${name.replace(/\W/g, '_')} = 1;\n`;

// `proj/star*name.ts` cannot exist on Windows; `portableTree` leaves it out there.
export const FIXTURE: TreeSpec = portableTree({
  '.git/HEAD': 'ref: refs/heads/main\n',
  '.git/info/exclude': '# local excludes\nsecret.txt\n/local-only/\n*.tmp\n!keep.tmp\nproj/excluded-by-git.ts\n',
  '.gitignore': '*.log\n!important.log\nbuild/\nproj/generated/\n',
  'README.md': '# outer\n',
  'secret.txt': 'secret\n',
  'local-only/x.ts': ts('x'),
  'a.tmp': 'tmp\n',
  'keep.tmp': 'tmp\n',
  'proj/.gitignore': 'a/\nnode_modules\n*.bak\nsrc/ignored-dir/\nvendor-gi/**\n!vendor-gi/keep.js\n',
  'proj/.repomixignore': '!/a/\n/a/*\n!/a/b/\n/a/b/*\n!/a/b/file\n!debug.log\nnotes/\n',
  'proj/.ignore': 'tmp-cache/\n*.cache.json\n',
  'proj/excluded-by-git.ts': ts('g'),
  'proj/a/b/file': 'file\n',
  'proj/a/b/other': 'other\n',
  'proj/a/c.ts': ts('c'),
  'proj/a/d/e.ts': ts('e'),
  'proj/src/index.ts': ts('index'),
  'proj/src/b.ts': ts('b'),
  'proj/src/util/helpers.ts': ts('helpers'),
  'proj/src/util/.gitignore': '*.gen.ts\n!keep.gen.ts\n',
  'proj/src/util/x.gen.ts': ts('xgen'),
  'proj/src/util/keep.gen.ts': ts('keepgen'),
  'proj/src/ignored-dir/z.ts': ts('z'),
  'proj/src/.repomixignore': 'secret-*.ts\n',
  'proj/src/secret-key.ts': ts('secret'),
  'proj/app/(site)/[id]/page.tsx': 'export default function Page() { return null; }\n',
  'proj/app/(site)/layout.tsx': 'export default function Layout() { return null; }\n',
  'proj/app/[slug]/page.tsx': 'export default function Slug() { return null; }\n',
  'proj/docs/guide.md': '# guide\n',
  'proj/docs/api/ref.md': '# ref\n',
  'proj/packages/docs/readme.md': '# readme\n',
  'proj/packages/core/main.ts': ts('main'),
  'proj/debug.log': 'debug\n',
  'proj/error.log': 'error\n',
  'proj/important.log': 'important\n',
  'proj/logs/x.log': 'x\n',
  'proj/nested/deep/trace.log': 'trace\n',
  'proj/generated/out.ts': ts('out'),
  'proj/node_modules/pkg/index.js': 'module.exports = 1;\n',
  'proj/dist/bundle.js': 'bundle\n',
  'proj/tmp-cache/a.txt': 'a\n',
  'proj/data.cache.json': '{}\n',
  'proj/vendor-gi/a.js': 'a\n',
  'proj/vendor-gi/keep.js': 'keep\n',
  'proj/notes/n.md': '# n\n',
  'proj/file.bak': 'bak\n',
  'proj/build/x.js': 'x\n',
  'proj/link-to-file.ts': { link: 'src/index.ts' },
  'proj/link-to-dir': { link: 'src' },
  'proj/custom-out/pack.xml': '<old/>\n',
  'proj/custom-out/pack.1.xml': '<old/>\n',
  'proj/custom-out/pack.2.xml': '<old/>\n',
  'proj/custom-out/pack.notes.xml': '<keep/>\n',
  'proj/repomix-output.xml': '<old/>\n',
  'proj/space dir/my file.ts': ts('space'),
  'proj/weird{brace}.ts': ts('weird'),
  'proj/star*name.ts': ts('star'),
  'proj/!bang.ts': ts('bang'),
  'proj/.github/workflows/ci.yml': 'on: push\n',
  'proj/.env': 'X=1\n',
  'proj/tests/a.test.ts': ts('test'),
  'proj/tests/fixtures/data.json': '{}\n',
  'proj/empty-dir': { dir: true },
});

/** Creates the fixture and returns `{ outer, proj }`. */
export function makeFixture(): { outer: string; proj: string } {
  const outer = tempDir('rs-fixture');
  writeTree(outer, FIXTURE);
  return { outer, proj: path.join(outer, 'proj') };
}

/** Configs the parity test runs on both roots. */
export const PARITY_CONFIGS: Record<string, RepomixConfig> = {
  defaults: {},
  includeLists: { include: ['src/**', '**/*.md'] },
  includeBraces: { include: ['{src,app}/**/*.{ts,tsx}'] },
  includeBracketPath: { include: ['app/(site)/[id]/page.tsx', 'app/[slug]/page.tsx'] },
  includeNegation: { include: ['src/**', '!src/b.ts'] },
  includeNegationOnly: { include: ['!**/*.md'] },
  includeMixed: { include: ['**/*.ts', '!src/**', 'src/index.ts', '!**/*.gen.ts'] },
  includeDirName: { include: ['src', 'docs/'] },
  includeLeadingNegation: { include: ['!src/b.ts', 'src/**'] },
  rootOnly: { ignore: { customPatterns: ['docs', '*.log'] } },
  everywhere: { ignore: { customPatterns: ['**/docs', '**/*.log'] } },
  trailingSlash: { ignore: { customPatterns: ['src/util/', 'tests/'] } },
  controlFile: { ignore: { customPatterns: ['**/.gitignore', '.repomixignore'] } },
  controlFileNested: { ignore: { customPatterns: ['src/util/.gitignore'] } },
  customMixed: { ignore: { customPatterns: ['tests/**', 'space dir', '**/*.tsx', 'weird{brace}.ts'] } },
  customNegation: { ignore: { customPatterns: ['!src/b.ts', 'src/b.ts'] } },
  customWildcardDir: { ignore: { customPatterns: ['**/docs*', 'src/u*'] } },
  noDefaults: { ignore: { useDefaultPatterns: false } },
  noGitignore: { ignore: { useGitignore: false } },
  noDotIgnore: { ignore: { useDotIgnore: false } },
  allOff: { ignore: { useGitignore: false, useDotIgnore: false, useDefaultPatterns: false } },
  noDefaultsWithCustom: { ignore: { useDefaultPatterns: false, customPatterns: ['node_modules/**', '**/*.js'] } },
  customOutput: { output: { filePath: 'custom-out/pack.xml' } },
  splitOutput: { output: { filePath: 'custom-out/pack.xml', splitOutput: 100_000 } },
  styleMarkdown: { output: { style: 'markdown' } },
  includeAndIgnore: { include: ['src/**', 'app/**', 'a/**'], ignore: { customPatterns: ['**/page.tsx'] } },
  levels: {
    output: {
      patterns: [
        { pattern: 'src/**', compress: true },
        { pattern: '**/*.md', directoryStructureOnly: true },
      ],
    },
  },
};

/** Removes the fixture folder. */
export const removeFixture = (outer: string): void => fs.rmSync(outer, { recursive: true, force: true });
