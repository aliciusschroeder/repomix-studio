// Turns Repomix's config errors into ConfigIssue[] for the panel.
import type { ConfigIssue } from '../shared/model';
import { errorMessage } from './util';

/**
 * Repomix reports schema problems as one message with one line per issue, `[output.style] Invalid type...`
 * (see `rethrowValidationErrorIfSchemaError` in `lib/shared/errorHandle.js`). Lines without a path become
 * file-level issues; the heading and the closing hint are dropped.
 */
export function configIssues(error: unknown): ConfigIssue[] {
  const message = errorMessage(error);
  const isValidation = (error as { name?: string } | undefined)?.name === 'RepomixConfigValidationError';
  if (!isValidation) return [{ path: '', message, severity: 'error' }];
  const lines = message.split('\n').map((l) => l.trim());
  const issues: ConfigIssue[] = [];
  // The issue lines sit between the heading and the closing hint, separated from both by blank lines.
  const firstBlank = lines.indexOf('');
  const body = firstBlank >= 0 ? lines.slice(firstBlank + 1) : lines.slice(1);
  const seen = new Set<string>();
  for (const line of body) {
    // valibot can report the same problem once per schema branch it tried.
    if (!line || line.startsWith('Please check the config') || seen.has(line)) continue;
    seen.add(line);
    const match = /^\[([^\]]*)\]\s+(.*)$/.exec(line);
    issues.push(
      match
        ? { path: match[1] ?? '', message: match[2] ?? '', severity: 'error' }
        : { path: '', message: line, severity: 'error' },
    );
  }
  return issues.length > 0 ? issues : [{ path: '', message, severity: 'error' }];
}
