import * as vscode from 'vscode';

/** Command line currently running in each terminal (from shell integration). */
const running = new Map<vscode.Terminal, { command: string; started: number }>();

/**
 * Track which terminals are running which command, so exports can go to the
 * terminal that runs `claude` even when it is not named "claude".
 * Needs VS Code shell integration (on by default for bash, zsh, fish, pwsh).
 */
export function trackShellExecutions(ctx: vscode.ExtensionContext): void {
  const w = vscode.window as Partial<typeof vscode.window>;
  if (w.onDidStartTerminalShellExecution) {
    ctx.subscriptions.push(
      w.onDidStartTerminalShellExecution((e) => {
        running.set(e.terminal, { command: e.execution.commandLine.value, started: Date.now() });
      }),
    );
  }
  if (w.onDidEndTerminalShellExecution) {
    ctx.subscriptions.push(w.onDidEndTerminalShellExecution((e) => running.delete(e.terminal)));
  }
  ctx.subscriptions.push(vscode.window.onDidCloseTerminal((t) => running.delete(t)));
}

function patternOf(pattern: string): RegExp {
  try {
    return new RegExp(pattern || 'claude', 'i');
  } catch {
    return /claude/i;
  }
}

/**
 * A VS Code terminal running Claude Code: one whose running command matches
 * the pattern (via shell integration), else one whose name matches.
 * Undefined when Claude Code runs elsewhere (MobaXterm, tmux, …).
 */
export function findClaudeTerminal(pattern: string): vscode.Terminal | undefined {
  const re = patternOf(pattern);
  const active = vscode.window.activeTerminal;
  const live = vscode.window.terminals.filter((t) => t.exitStatus === undefined);
  const byCommand = live
    .filter((t) => {
      const r = running.get(t);
      return !!r && re.test(r.command);
    })
    .sort((a, b) => (running.get(b)?.started ?? 0) - (running.get(a)?.started ?? 0));
  if (byCommand.length) return active && byCommand.includes(active) ? active : byCommand[0];
  if (active && re.test(active.name)) return active;
  return live.find((t) => re.test(t.name));
}

/** `visualLink.insertIntoTerminal`: "claude" (default), "claudeOrActive" or "never" (old booleans accepted). */
export function terminalMode(v: unknown): 'claude' | 'claudeOrActive' | 'never' {
  if (v === false || v === 'never') return 'never';
  if (v === 'claudeOrActive') return 'claudeOrActive';
  return 'claude';
}

/** The terminal to paste the export reference into, if any. */
export function pickTerminal(pattern: string, mode: ReturnType<typeof terminalMode>): vscode.Terminal | undefined {
  if (mode === 'never') return undefined;
  return findClaudeTerminal(pattern) ?? (mode === 'claudeOrActive' ? vscode.window.activeTerminal : undefined);
}

export function terminalCwd(t: vscode.Terminal | undefined): vscode.Uri | undefined {
  const cwd = (t as { shellIntegration?: { cwd?: vscode.Uri } } | undefined)?.shellIntegration?.cwd;
  return cwd instanceof vscode.Uri ? cwd : undefined;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Put `text` at the prompt of `t` without pressing Enter. Uses the terminal's
 * paste command (bracketed paste when the running program asked for it, as
 * Claude Code does) and falls back to typing the text.
 */
export async function insertIntoTerminal(t: vscode.Terminal, text: string): Promise<'paste' | 'type'> {
  await vscode.env.clipboard.writeText(text);
  t.show(false);
  for (let i = 0; i < 10 && vscode.window.activeTerminal !== t; i++) await sleep(30);
  if (vscode.window.activeTerminal === t) {
    try {
      await vscode.commands.executeCommand('workbench.action.terminal.focus');
      await sleep(60);
      await vscode.commands.executeCommand('workbench.action.terminal.paste');
      return 'paste';
    } catch {
      // fall through
    }
  }
  t.sendText(text, false);
  return 'type';
}
