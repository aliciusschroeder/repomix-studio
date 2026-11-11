// Processed-file previews (DESIGN §5.6): `repomix-studio-preview:` documents hold what Repomix packs for a file,
// and `vscode.diff` shows them next to the real file.
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ProcessedResult, TransformVariant } from '../shared/engineProtocol';
import type { TransformId } from '../shared/model';
import { TRANSFORM_IDS } from '../shared/model';

export const PREVIEW_SCHEME = 'repomix-studio-preview';

const t = vscode.l10n.t;

const TRANSFORM_LABELS: Record<TransformId, () => string> = {
  compress: () => t('compressed'),
  removeComments: () => t('comments toggled'),
  removeEmptyLines: () => t('empty lines toggled'),
  truncateBase64: () => t('base64 shortening toggled'),
  showLineNumbers: () => t('line numbers toggled'),
};

/** Preview URI for a root-relative file. The path keeps the file's extension so syntax highlighting works. */
export function previewUri(relativePath: string, variant: TransformId | 'current'): vscode.Uri {
  return vscode.Uri.from({ scheme: PREVIEW_SCHEME, path: `/${relativePath}`, query: `variant=${variant}` });
}

const variantOf = (uri: vscode.Uri): TransformVariant => {
  const value = new URLSearchParams(uri.query).get('variant') ?? 'current';
  return (TRANSFORM_IDS as readonly string[]).includes(value) ? { toggle: value as TransformId } : 'current';
};

export class PreviewProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly processed: (relativePath: string, variant: TransformVariant) => Promise<ProcessedResult>,
  ) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const relative = uri.path.replace(/^\//, '');
    try {
      const result = await this.processed(relative, variantOf(uri));
      if (result.content !== undefined) return result.content;
      return t('Repomix packs no content for this file ({0}).', result.skipped ?? t('skipped'));
    } catch (error) {
      return t('Could not process this file: {0}', (error as Error).message);
    }
  }

  /** Re-renders every open preview, e.g. after the config changed. */
  refresh(): void {
    for (const document of vscode.workspace.textDocuments) {
      if (document.uri.scheme === PREVIEW_SCHEME) this.changed.fire(document.uri);
    }
  }

  /** Opens the native diff: the file on disk against what Repomix would pack. */
  async openDiff(root: string, relativePath: string, variant: TransformId | 'current'): Promise<void> {
    const left = vscode.Uri.file(path.join(root, ...relativePath.split('/')));
    const right = previewUri(relativePath, variant);
    const name = path.posix.basename(relativePath);
    const title =
      variant === 'current'
        ? t('{0}: original ↔ processed', name)
        : t('{0}: original ↔ {1}', name, TRANSFORM_LABELS[variant]());
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
  }

  dispose(): void {
    this.changed.dispose();
  }
}
