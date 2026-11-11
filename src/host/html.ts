// The webview document shared by the sidebar view and the Scope Editor tab (DESIGN §5.4). Pure.
import type { ViewKind } from '../shared/protocol';

export interface HtmlAssets {
  /** `webview.cspSource`. */
  cspSource: string;
  nonce: string;
  codiconCss: string;
  webviewCss: string;
  webviewJs: string;
}

const escapeAttr = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 32 characters from [A-Za-z0-9], from the given random bytes. */
export function makeNonce(random: (size: number) => Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(random(32), (byte) => alphabet[byte % alphabet.length]).join('');
}

export function contentSecurityPolicy(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `style-src ${cspSource}`,
    `font-src ${cspSource}`,
    `img-src ${cspSource} data:`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
}

export function renderWebviewHtml(view: ViewKind, assets: HtmlAssets, title: string): string {
  const csp = contentSecurityPolicy(assets.cspSource, assets.nonce);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${escapeAttr(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeAttr(title)}</title>
<link rel="stylesheet" href="${escapeAttr(assets.codiconCss)}" id="vscode-codicon-stylesheet">
<link rel="stylesheet" href="${escapeAttr(assets.webviewCss)}">
</head>
<body data-view="${view}">
<div id="root"></div>
<script nonce="${assets.nonce}" src="${escapeAttr(assets.webviewJs)}"></script>
</body>
</html>`;
}
