import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, makeNonce, renderWebviewHtml } from '../../../src/host/html';
import { formatMessage } from '../../../src/host/l10n';
import { ignoreFilePath, isInside, relativeInside, resolveInside } from '../../../src/host/paths';
import { bytesOf, toWirePreview, toWireScope, toWireTokens, toWireUniverse } from '../../../src/host/wire';

describe('bytesOf', () => {
  it('passes a view over a whole buffer through', () => {
    const view = new Uint16Array([1, 2, 3]);
    expect(bytesOf(view)).toBe(view.buffer);
  });

  it('copies exactly the bytes of a view into a larger buffer', () => {
    const backing = new Uint8Array([9, 9, 1, 2, 3, 4, 9, 9]);
    const view = new Uint16Array(backing.buffer, 2, 2);
    const bytes = bytesOf(view);
    expect(bytes).not.toBe(backing.buffer);
    expect(bytes.byteLength).toBe(4);
    expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3, 4]);
    expect([...new Uint16Array(bytes)]).toEqual([...view]);
  });

  it('copies views over shared memory', () => {
    const shared = new Uint8Array(new SharedArrayBuffer(4));
    shared.set([1, 2, 3, 4]);
    const bytes = bytesOf(shared);
    expect(bytes).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3, 4]);
  });
});

describe('wire conversion', () => {
  it('converts the universe, scope, tokens and previews', () => {
    const universe = toWireUniverse({
      rev: 3,
      root: '/r',
      paths: ['a', 'b'],
      kinds: new Uint8Array([1, 0]),
      sizes: new Float64Array([0, 12]),
      truncated: false,
    });
    expect(universe).toMatchObject({ rev: 3, root: '/r', paths: ['a', 'b'], truncated: false });
    expect([...new Float64Array(universe.sizes)]).toEqual([0, 12]);

    const sets = { match: new Uint8Array([1]), effect: new Uint8Array([2]) };
    const scope = toWireScope({
      universeRev: 3,
      rev: 7,
      flags: new Uint16Array([0, 4]),
      levels: new Uint8Array([0, 1]),
      rules: { r1: sets },
      sources: { defaults: sets, gitignore: undefined },
    });
    expect(Object.keys(scope.sources)).toEqual(['defaults']);
    expect([...new Uint8Array(scope.rules.r1?.effect as ArrayBuffer)]).toEqual([2]);
    expect([...new Uint16Array(scope.flags)]).toEqual([0, 4]);

    const tokens = toWireTokens({
      universeRev: 3,
      rev: 1,
      tokens: new Uint32Array([5, 6]),
      states: new Uint8Array([2, 2]),
    });
    expect([...new Uint32Array(tokens.tokens)]).toEqual([5, 6]);

    expect(toWirePreview(4, { universeRev: 3, error: 'bad' })).toEqual({ reqId: 4, universeRev: 3, error: 'bad' });
    expect(toWirePreview(5, { universeRev: 3, sets }).sets).toBeDefined();
  });
});

describe('webview html', () => {
  const assets = {
    cspSource: 'https://webview.test',
    nonce: 'abc123',
    codiconCss: 'https://webview.test/dist/codicon.css',
    webviewCss: 'https://webview.test/dist/webview.css',
    webviewJs: 'https://webview.test/dist/webview.js',
  };

  it('builds the CSP from the webview source and the nonce', () => {
    expect(contentSecurityPolicy('https://w', 'n')).toBe(
      "default-src 'none'; style-src https://w; font-src https://w; img-src https://w data:; script-src 'nonce-n'",
    );
  });

  it('loads the three assets and marks the view', () => {
    const html = renderWebviewHtml('editor', assets, 'Scope Editor');
    expect(html).toContain('<body data-view="editor">');
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain(`<script nonce="abc123" src="${assets.webviewJs}"></script>`);
    expect(html).toContain(`href="${assets.codiconCss}"`);
    expect(html).toContain(`href="${assets.webviewCss}"`);
    expect(html).toContain("script-src 'nonce-abc123'");
  });

  it('makes 32-character alphanumeric nonces', () => {
    const nonce = makeNonce((size) => new Uint8Array(size).map((_, i) => i * 7));
    expect(nonce).toMatch(/^[A-Za-z0-9]{32}$/);
  });
});

describe('paths', () => {
  const root = path.resolve('/work/repo');

  it('resolves root-relative paths inside the root', () => {
    expect(resolveInside(root, 'src/a.ts')).toBe(path.join(root, 'src', 'a.ts'));
    expect(resolveInside(root, '')).toBe(root);
  });

  it('rejects paths that leave the root', () => {
    expect(resolveInside(root, '../x')).toBeUndefined();
    expect(resolveInside(root, 'a/../../x')).toBeUndefined();
    expect(resolveInside(root, '/etc/passwd')).toBeUndefined();
    expect(resolveInside(root, 'C:/x')).toBeUndefined();
    expect(resolveInside(root, 'a\0b')).toBeUndefined();
  });

  it('turns absolute paths into root-relative POSIX paths', () => {
    expect(relativeInside(root, path.join(root, 'a', 'b.ts'))).toBe('a/b.ts');
    expect(relativeInside(root, root)).toBe('');
    expect(relativeInside(root, path.resolve('/work/other'))).toBeUndefined();
    expect(isInside(root, path.join(root, 'x'))).toBe(true);
    expect(isInside(root, path.resolve('/work/repo-2'))).toBe(false);
  });

  it('allows ignore files above the root only when the engine reported them', () => {
    expect(ignoreFilePath(root, '../.gitignore', ['../.gitignore'])).toBe(path.resolve('/work/.gitignore'));
    expect(ignoreFilePath(root, '../.gitignore', [])).toBeUndefined();
    expect(ignoreFilePath(root, '../secret.txt', ['../secret.txt'])).toBeUndefined();
    expect(ignoreFilePath(root, 'pkg/.ignore', [])).toBe(path.join(root, 'pkg', '.ignore'));
  });
});

describe('formatMessage', () => {
  it('fills numbered placeholders', () => {
    expect(formatMessage('{0} of {1}, {0}', 'a', 2)).toBe('a of 2, a');
    expect(formatMessage('missing {3}')).toBe('missing {3}');
  });
});
