// Settings live under `visualCue.*`.

import * as vscode from 'vscode';

export const SECTION = 'visualCue';

export function settings(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration(SECTION);
}
