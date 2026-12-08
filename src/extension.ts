import * as vscode from 'vscode';
import { cleanupOldExports } from './output';
import { AnnotatorPanel, LastExport, PanelHost } from './panel';
import { chooseFile, pdfAtCursor, resolveTarget, Target } from './target';
import { installSkill } from './claude';
import { insertIntoTerminal, pickTerminal, terminalMode, trackShellExecutions } from './terminal';

let lastExport: LastExport | undefined;

export function activate(ctx: vscode.ExtensionContext): { openTarget(t: Target): void; lastExport(): LastExport | undefined } {
  const channel = vscode.window.createOutputChannel('Visual Link');
  ctx.subscriptions.push(channel);
  trackShellExecutions(ctx);
  const log = (s: string) => channel.appendLine(`[${new Date().toLocaleTimeString()}] ${s}`);
  const host: PanelHost = {
    ctx,
    log,
    setLastExport: (e) => {
      lastExport = e;
    },
  };
  const open = (t: Target | undefined) => {
    if (t) AnnotatorPanel.open(host, t);
  };

  ctx.subscriptions.push(
    vscode.commands.registerCommand('visualLink.annotate', async (arg?: unknown) => {
      open(await resolveTarget(arg, log));
    }),
    vscode.commands.registerCommand('visualLink.newSketch', () => open({ kind: 'blank' })),
    vscode.commands.registerCommand('visualLink.annotateClipboard', () => open({ kind: 'blank', expectPaste: true })),
    vscode.commands.registerCommand('visualLink.openFile', async () => open(await chooseFile())),
    vscode.commands.registerCommand('visualLink.annotatePdfAtCursor', async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed) {
        vscode.window.showInformationMessage('Visual Link: open a .tex file and place the cursor first.');
        return;
      }
      open(await pdfAtCursor(ed, log));
    }),
    vscode.commands.registerCommand('visualLink.revealOutputFolder', async () => {
      if (!lastExport) {
        vscode.window.showInformationMessage('Visual Link: nothing exported in this window yet.');
        return;
      }
      if (vscode.workspace.getWorkspaceFolder(lastExport.md)) {
        await vscode.commands.executeCommand('revealInExplorer', lastExport.md);
      } else {
        await vscode.window.showTextDocument(lastExport.md);
      }
    }),
    vscode.commands.registerCommand('visualLink.insertLastExport', async () => {
      if (!lastExport) {
        vscode.window.showInformationMessage('Visual Link: nothing exported in this window yet.');
        return;
      }
      const cfg = vscode.workspace.getConfiguration('visualLink');
      const mode = terminalMode(cfg.get<unknown>('insertIntoTerminal', 'claude'));
      // Explicit request: fall back to the active terminal even in "claude" mode.
      const t = pickTerminal(cfg.get<string>('terminalNamePattern', 'claude'), mode === 'never' ? 'never' : 'claudeOrActive');
      if (!t) {
        await vscode.env.clipboard.writeText(lastExport.text);
        vscode.window.showInformationMessage('Visual Link: no VS Code terminal to insert into; the reference is on the clipboard.');
        return;
      }
      await insertIntoTerminal(t, lastExport.text);
    }),
    vscode.commands.registerCommand('visualLink.installClaudeSkill', () => installSkill(log)),
  );

  // Retention cleanup, off the activation path.
  const days = vscode.workspace.getConfiguration('visualLink').get<number>('retentionDays', 30);
  const timer = setTimeout(() => void cleanupOldExports(ctx, days, log).catch((e) => log(`cleanup failed: ${e}`)), 15_000);
  ctx.subscriptions.push({ dispose: () => clearTimeout(timer) });

  log(`Visual Link activated (${vscode.env.remoteName ? `remote: ${vscode.env.remoteName}` : 'local'})`);
  return { openTarget: (t) => open(t), lastExport: () => lastExport };
}

export function deactivate(): void {
  // nothing to clean up
}
