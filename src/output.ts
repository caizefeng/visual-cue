import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { isInsidePath, relativePath } from './paths';

const ROOT_MARKERS = ['.git', 'CLAUDE.md', '.claude'];
/** Matches files written by Visual Link (used for retention cleanup). */
export const EXPORT_FILE = /_\d{8}-\d{6}(_p\d+)?(_d\d+|_clean)?\.(png|md)$/;

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** Local Windows paths compare case-insensitively. */
function caseInsensitive(u: vscode.Uri): boolean {
  return u.scheme === 'file' && process.platform === 'win32';
}

function sameAuthority(a: vscode.Uri, b: vscode.Uri): boolean {
  return a.scheme === b.scheme && a.authority.toLowerCase() === b.authority.toLowerCase();
}

export function isInside(child: vscode.Uri, parent: vscode.Uri): boolean {
  return sameAuthority(child, parent) && isInsidePath(child.path, parent.path, caseInsensitive(child));
}

/** Nearest folder above `start` (inclusive) holding .git / CLAUDE.md / .claude, bounded by `stop`. */
export async function findProjectRoot(start: vscode.Uri, stop?: vscode.Uri): Promise<vscode.Uri | undefined> {
  let dir = start;
  for (let i = 0; i < 12; i++) {
    for (const m of ROOT_MARKERS) {
      if (await exists(vscode.Uri.joinPath(dir, m))) return dir;
    }
    if (stop && dir.path === stop.path) return undefined;
    const parent = vscode.Uri.joinPath(dir, '..');
    if (parent.path === dir.path) return undefined;
    if (stop && !isInside(parent, stop)) return undefined;
    dir = parent;
  }
  return undefined;
}

export interface OutputResolution {
  dir: vscode.Uri;
  /** Directory paths are shown relative to (the Claude Code terminal's cwd), when known. */
  cwd?: vscode.Uri;
}

/**
 * Resolve the export directory. Relative settings are anchored at, in order:
 * the Claude terminal's cwd (if the source lies inside it or there is no
 * source), the nearest project root above the source, the source's
 * workspace folder, the first workspace folder, the OS temp dir.
 */
export async function resolveOutputDir(setting: string, source: vscode.Uri | undefined, cwd: vscode.Uri | undefined): Promise<OutputResolution> {
  const raw = (setting || '.visual-link').trim();
  const expanded = raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : raw;
  const scheme = source?.scheme ?? vscode.workspace.workspaceFolders?.[0]?.uri.scheme ?? 'file';
  if (path.isAbsolute(expanded) || /^[A-Za-z]:[\\/]/.test(expanded)) {
    const dir = scheme === 'file' ? vscode.Uri.file(expanded) : (source ?? vscode.workspace.workspaceFolders![0].uri).with({ path: expanded.replace(/\\/g, '/') });
    return { dir, cwd };
  }
  const usableCwd = cwd && (!source || (cwd.scheme === source.scheme && isInside(source, cwd))) ? cwd : undefined;
  let anchor: vscode.Uri | undefined = usableCwd;
  if (!anchor && source && source.scheme !== 'untitled') {
    const wf = vscode.workspace.getWorkspaceFolder(source);
    anchor = await findProjectRoot(vscode.Uri.joinPath(source, '..'), wf?.uri);
    if (!anchor) anchor = wf?.uri;
    if (!anchor) anchor = vscode.Uri.joinPath(source, '..');
  }
  if (!anchor) anchor = cwd ?? vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!anchor) anchor = vscode.Uri.file(path.join(os.tmpdir(), 'visual-link-root'));
  return { dir: vscode.Uri.joinPath(anchor, expanded.replace(/\\/g, '/')), cwd };
}

export async function ensureOutputDir(dir: vscode.Uri): Promise<void> {
  await vscode.workspace.fs.createDirectory(dir);
  const gi = vscode.Uri.joinPath(dir, '.gitignore');
  if (!(await exists(gi))) {
    await vscode.workspace.fs.writeFile(gi, Buffer.from('# Visual Link exports (temporary annotated images for Claude Code)\n*\n'));
  }
}

export function timestamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function sanitize(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.]+|_+$/g, '');
  return (s || 'figure').slice(0, 60);
}

/**
 * Symlinks resolved (~/WORK/... → /global/cfs/...): Claude Code records its
 * working directory as the physical path, and reads inside it need no prompt.
 */
function realPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

/** Path as written for Claude: relative to the terminal cwd when possible. */
export function displayPath(uri: vscode.Uri, cwd: vscode.Uri | undefined, style: string): string {
  const full = uri.scheme === 'file' ? realPath(uri.fsPath) : uri.path;
  if (style === 'absolute' || !cwd || !sameAuthority(uri, cwd)) return full;
  return relativePath(uri.path, cwd.path, caseInsensitive(uri), style === 'relative') ?? full;
}

/** Remember an output dir so retention cleanup can visit it later. */
export async function rememberOutputDir(ctx: vscode.ExtensionContext, dir: vscode.Uri): Promise<void> {
  const list = ctx.globalState.get<string[]>('visualLink.outputDirs', []);
  const s = dir.toString();
  if (!list.includes(s)) {
    list.push(s);
    await ctx.globalState.update('visualLink.outputDirs', list.slice(-50));
  }
}

/** Delete exports older than `days` in the folders Visual Link wrote to. */
export async function cleanupOldExports(ctx: vscode.ExtensionContext, days: number, log: (s: string) => void): Promise<void> {
  if (!days || days <= 0) return;
  const cutoff = Date.now() - days * 86_400_000;
  const dirs = ctx.globalState.get<string[]>('visualLink.outputDirs', []);
  const keep: string[] = [];
  for (const d of dirs) {
    const dir = vscode.Uri.parse(d);
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      // Folder from another machine/remote or deleted: keep the record unless it is a local missing dir.
      if (dir.scheme !== 'file') keep.push(d);
      continue;
    }
    keep.push(d);
    let removed = 0;
    for (const [name, type] of entries) {
      if (type !== vscode.FileType.File || !EXPORT_FILE.test(name)) continue;
      const f = vscode.Uri.joinPath(dir, name);
      try {
        const st = await vscode.workspace.fs.stat(f);
        if (st.mtime < cutoff) {
          await vscode.workspace.fs.delete(f);
          removed++;
        }
      } catch {
        // ignore
      }
    }
    if (removed) log(`Retention: removed ${removed} old export file(s) from ${dir.fsPath}`);
  }
  await ctx.globalState.update('visualLink.outputDirs', keep);
}
