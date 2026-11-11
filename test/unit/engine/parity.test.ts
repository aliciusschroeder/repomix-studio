// Parity: the composed scope must equal Repomix's own `searchFiles` on the real disk, config by config.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeFixture, PARITY_CONFIGS, removeFixture } from './fixture';
import { evaluate, inScopeFiles, pipeline, realFiles, repomix } from './helpers';

let fixture: { outer: string; proj: string };

beforeAll(() => {
  fixture = makeFixture();
});
afterAll(() => removeFixture(fixture.outer));

describe.each(['proj', 'outer'] as const)('parity with searchFiles (root = %s)', (which) => {
  it.each(Object.keys(PARITY_CONFIGS))('%s', async (name) => {
    const root = fixture[which];
    const config = PARITY_CONFIGS[name] ?? {};
    const rx = await repomix();
    const p = await pipeline(root, config);
    const ev = await evaluate(p, config);
    expect(inScopeFiles(p.universe, ev.flags)).toEqual(await realFiles(rx, root, config));
  });
});

describe('composition from a scan with other settings', () => {
  it('serves every config from one scan when only patterns change', async () => {
    const rx = await repomix();
    const root = fixture.proj;
    const p = await pipeline(root, {});
    const reads = p.snap.diskReads;
    for (const [name, config] of Object.entries(PARITY_CONFIGS)) {
      const bulk = rx.mergeConfigs(root, config, {});
      const base = rx.mergeConfigs(root, {}, {});
      const sameBulk =
        bulk.ignore.useGitignore === base.ignore.useGitignore &&
        bulk.ignore.useDotIgnore === base.ignore.useDotIgnore &&
        bulk.ignore.useDefaultPatterns === base.ignore.useDefaultPatterns &&
        bulk.output.filePath === base.output.filePath &&
        bulk.output.splitOutput === base.output.splitOutput;
      if (!sameBulk) continue;
      const ev = await evaluate(p, config);
      expect(inScopeFiles(p.universe, ev.flags), name).toEqual(await realFiles(rx, root, config));
    }
    expect(p.snap.diskReads).toBe(reads);
  });
});
