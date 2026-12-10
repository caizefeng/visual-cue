// Claude Code outside VS Code: the "latest export" pointer file and the /cue
// skill. Both live on the machine where this extension runs, which in a
// Remote-SSH window is the remote host (where Claude Code runs too).

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { settings } from './config';
import { buildSkill, emptyLatest, SKILL_MARKER, SKILL_NAME } from './handoff';

/** Before 0.2.0 (Visual Link) the skill was /vl and read ~/.visual-link/latest.md, which no
 *  longer changes. Adding /cue removes ours, so /vl can't open a stale export. */
const OLD_SKILL_NAME = 'vl';
const OLD_SKILL_MARKER = 'Written by Visual Link';

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(1)) : p;
}

/** Absolute path of the pointer file, or undefined when disabled. */
export function latestFilePath(): string | undefined {
  const raw = settings().get<string>('latestFile', '~/.visual-cue/latest.md').trim();
  return raw ? path.resolve(expandHome(raw)) : undefined;
}

/** Claude Code's config folder ($CLAUDE_CONFIG_DIR or ~/.claude). */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ? path.resolve(expandHome(process.env.CLAUDE_CONFIG_DIR)) : path.join(os.homedir(), '.claude');
}

export function skillFile(): string {
  return path.join(claudeConfigDir(), 'skills', SKILL_NAME, 'SKILL.md');
}

/** SKILL.md of the old /vl skill, if Visual Link wrote it (someone else's /vl is left alone). */
async function oldSkillFile(): Promise<string | undefined> {
  const file = path.join(claudeConfigDir(), 'skills', OLD_SKILL_NAME, 'SKILL.md');
  try {
    return (await fs.promises.readFile(file, 'utf8')).includes(OLD_SKILL_MARKER) ? file : undefined;
  } catch {
    return undefined;
  }
}

/** Our /cue skill is installed (a different skill named cue does not count). */
export async function skillInstalled(): Promise<boolean> {
  try {
    return (await fs.promises.readFile(skillFile(), 'utf8')).includes(SKILL_MARKER);
  } catch {
    return false;
  }
}

export async function writeLatest(file: string, text: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, text, 'utf8');
  await fs.promises.rename(tmp, file); // atomic: /cue never reads half a file
}

/** Command "Add /cue Skill to Claude Code". */
export async function installSkill(log: (s: string) => void): Promise<boolean> {
  const latest = latestFilePath();
  if (!latest) {
    void vscode.window.showWarningMessage('Visual Cue: set "visualCue.latestFile" first; the /cue skill reads that file.');
    return false;
  }
  const target = skillFile();
  let existing: string | undefined;
  try {
    existing = await fs.promises.readFile(target, 'utf8');
  } catch {
    existing = undefined;
  }
  if (existing !== undefined && !existing.includes(SKILL_MARKER)) {
    void vscode.window.showWarningMessage(`Visual Cue: ${target} already exists and was not created by Visual Cue, so it was left alone.`);
    return false;
  }
  const old = await oldSkillFile();
  // No host name: a remote extension host sees file: URIs (no ssh alias), and
  // os.hostname() is one login node of a cluster whose home folder they all share.
  const choice = await vscode.window.showInformationMessage(
    `Add a /${SKILL_NAME} skill to Claude Code${vscode.env.remoteName ? ' on the remote host' : ''}?`,
    {
      modal: true,
      detail:
        `Writes ${target}.\n\nThen typing /${SKILL_NAME} in Claude Code opens your latest Visual Cue export, ` +
        `e.g. "/${SKILL_NAME} apply these changes to the figure script". This works in every Claude Code session ` +
        `that uses this home folder: MobaXterm, tmux, VS Code's terminal, and on a cluster any login node that shares it.` +
        (old ? `\n\nIt replaces /${OLD_SKILL_NAME}, the skill from Visual Link (the old name of this extension): ${old} is removed.` : ''),
    },
    existing === undefined ? 'Add' : 'Update',
  );
  if (!choice) return false;
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, buildSkill(latest, os.homedir(), process.platform !== 'win32'), 'utf8');
  if (!fs.existsSync(latest)) await writeLatest(latest, emptyLatest());
  log(`Wrote ${target}`);
  if (old) {
    await fs.promises.rm(old, { force: true });
    await fs.promises.rmdir(path.dirname(old)).catch(() => undefined); // only if nothing else is in it
    log(`Removed the old /${OLD_SKILL_NAME} skill (${old})`);
  }
  await vscode.window.showTextDocument(vscode.Uri.file(target), { preview: true });
  void vscode.window.showInformationMessage(
    `Visual Cue: /${SKILL_NAME} is ready: type /${SKILL_NAME} in Claude Code${old ? ` (it replaces /${OLD_SKILL_NAME})` : ''}. If a session that was already running doesn't offer it, restart that session.`,
  );
  return true;
}
