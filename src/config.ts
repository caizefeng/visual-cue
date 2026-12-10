// Settings live under `visualCue.*`. Until 0.2.0 the extension was called Visual Link and its
// settings were `visualLink.*`: a value set only under the old name still applies.

import * as vscode from 'vscode';

export const SECTION = 'visualCue';
const OLD_SECTION = 'visualLink';

export interface Settings {
  get<T>(key: string): T | undefined;
  get<T>(key: string, fallback: T): T;
}

export function settings(): Settings {
  const cfg = vscode.workspace.getConfiguration(SECTION);
  const old = vscode.workspace.getConfiguration(OLD_SECTION);
  function get<T>(key: string, fallback?: T): T | undefined {
    const now = cfg.inspect<T>(key);
    const setNow = now !== undefined && (now.globalValue !== undefined || now.workspaceValue !== undefined || now.workspaceFolderValue !== undefined);
    if (!setNow) {
      // No longer contributed, so this is undefined unless the user set it.
      const legacy = old.get<T>(key);
      if (legacy !== undefined) return legacy;
    }
    return fallback === undefined ? cfg.get<T>(key) : cfg.get<T>(key, fallback);
  }
  return { get } as Settings;
}
