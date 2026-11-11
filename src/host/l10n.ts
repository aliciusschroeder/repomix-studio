// Pure modules produce user-facing labels through an injected translator, so they stay free of `vscode`.
// The host passes `vscode.l10n.t`; tests use `formatMessage`.

export type Translate = (message: string, ...args: Array<string | number | boolean>) => string;

/** Same placeholder syntax as `vscode.l10n.t`: `{0}`, `{1}`, … */
export const formatMessage: Translate = (message, ...args) =>
  message.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? match : String(value);
  });
