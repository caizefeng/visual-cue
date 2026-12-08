import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Pt, ViewerHint } from '../shared/protocol';
import { lwViewerState } from './lwviewer';
import { documentInputs, forward, loadSynctex } from './synctex';

/**
 * A PDF with `page` or `viewer` opens on that one page (the page the user is looking
 * at); without either, the annotator shows all pages.
 */
export type Target =
  | { kind: 'image'; uri: vscode.Uri }
  | { kind: 'pdf'; uri: vscode.Uri; page?: number; focus?: Pt; viewer?: ViewerHint }
  | { kind: 'blank'; expectPaste?: boolean };

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i;
export const PDF_EXT = /\.pdf$/i;

export function targetFromUri(uri: vscode.Uri): Target | undefined {
  if (PDF_EXT.test(uri.path)) return { kind: 'pdf', uri };
  if (IMAGE_EXT.test(uri.path)) return { kind: 'image', uri };
  return undefined;
}

function isLatexDoc(doc: vscode.TextDocument): boolean {
  return doc.languageId === 'latex' || doc.languageId === 'tex' || /\.tex$/i.test(doc.uri.path);
}

/**
 * A PDF shown in LaTeX Workshop's viewer opens on the page in view there. The viewer
 * reports its scroll state only after it has scrolled; before that it shows page 1.
 */
function withViewerPage(t: Target, log: (s: string) => void): Target {
  if (t.kind !== 'pdf' || t.page) return t;
  const v = lwViewerState(t.uri, log);
  if (!v) return t;
  if (!v.hint) {
    log('LaTeX Workshop viewer: not scrolled yet, page 1');
    return { ...t, page: 1 };
  }
  log(`LaTeX Workshop viewer: zoom ${v.hint.scale}, scrollTop ${Math.round(v.hint.scrollTop)}${v.hint.sidebarOpen ? ', sidebar open' : ''}`);
  return { ...t, viewer: v.hint };
}

/** Work out what the user wants to annotate from the command argument and the active tab. */
export async function resolveTarget(arg: unknown, log: (s: string) => void): Promise<Target | undefined> {
  if (arg instanceof vscode.Uri) {
    // The ✎ button of an editor passes its file, as does the Explorer's context menu.
    const t = targetFromUri(arg);
    if (t) return withViewerPage(t, log);
  }
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const input = tab?.input;
  // Already in an annotator: nothing to resolve.
  if (input instanceof vscode.TabInputWebview && input.viewType.includes('visualLink.annotator')) return undefined;
  if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText || input instanceof vscode.TabInputNotebook) {
    const t = targetFromUri(input.uri);
    if (t) return withViewerPage(t, log);
  }
  if (input instanceof vscode.TabInputWebview && /latex-workshop-pdf/.test(input.viewType)) {
    const uri = await findPdfForViewerTab(tab!.label, log);
    if (uri) return withViewerPage({ kind: 'pdf', uri }, log);
  }
  const ed = vscode.window.activeTextEditor;
  if (ed && isLatexDoc(ed.document) && (!input || input instanceof vscode.TabInputText)) {
    const t = await pdfAtCursor(ed, log);
    if (t) return t;
  }
  return pickSomething();
}

async function pickSomething(): Promise<Target | undefined> {
  const items: (vscode.QuickPickItem & { id: string })[] = [
    { id: 'blank', label: '$(new-file) New sketch on a blank canvas', description: 'draw a new figure layout' },
    { id: 'paste', label: '$(clippy) Annotate a screenshot from the clipboard', description: 'paste with Ctrl+V in the annotator' },
    { id: 'file', label: '$(file-media) Choose an image or PDF…' },
  ];
  const pick = await vscode.window.showQuickPick(items, { title: 'Visual Link: what do you want to annotate?' });
  if (!pick) return undefined;
  if (pick.id === 'blank') return { kind: 'blank' };
  if (pick.id === 'paste') return { kind: 'blank', expectPaste: true };
  return chooseFile();
}

export async function chooseFile(): Promise<Target | undefined> {
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: false,
    defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    filters: { 'Images and PDFs': ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'pdf'] },
    title: 'Annotate with Visual Link',
  });
  return uris?.[0] ? targetFromUri(uris[0]) : undefined;
}

/**
 * LaTeX Workshop's viewer tab is a webview titled with the PDF's file name.
 * Find that PDF: next to open .tex files first (cheap), then in the workspace.
 */
async function findPdfForViewerTab(label: string, log: (s: string) => void): Promise<vscode.Uri | undefined> {
  const name = label.replace(/^\s*(View:|Preview)\s*/i, '').trim();
  if (!PDF_EXT.test(name)) return undefined;
  const candidates = new Map<string, vscode.Uri>();
  const dirs = new Set<string>();
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.uri.scheme !== 'file' || !isLatexDoc(doc)) continue;
    let d = path.dirname(doc.uri.fsPath);
    for (let i = 0; i < 4; i++) {
      dirs.add(d);
      dirs.add(path.join(d, 'build'));
      dirs.add(path.join(d, 'out'));
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  // Other tabs that already show a PDF with that name.
  for (const g of vscode.window.tabGroups.all) {
    for (const t of g.tabs) {
      const inp = t.input;
      if ((inp instanceof vscode.TabInputCustom || inp instanceof vscode.TabInputText) && path.basename(inp.uri.path) === name) {
        candidates.set(inp.uri.toString(), inp.uri);
      }
    }
  }
  for (const d of dirs) {
    const p = path.join(d, name);
    if (fs.existsSync(p)) candidates.set(vscode.Uri.file(p).toString(), vscode.Uri.file(p));
  }
  if (!candidates.size) {
    const cts = new vscode.CancellationTokenSource();
    const timer = setTimeout(() => cts.cancel(), 8000);
    try {
      const found = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: `Visual Link: looking for ${name}` },
        () => vscode.workspace.findFiles(`**/${name.replace(/[[\]{}*?]/g, '?')}`, '**/{node_modules,.git}/**', 20, cts.token),
      );
      for (const u of found) candidates.set(u.toString(), u);
    } catch (e) {
      log(`findFiles failed: ${e}`);
    } finally {
      clearTimeout(timer);
    }
  }
  const list = [...candidates.values()];
  if (list.length <= 1) return list[0];
  const withTimes = await Promise.all(
    list.map(async (u) => {
      try {
        return { u, t: (await vscode.workspace.fs.stat(u)).mtime };
      } catch {
        return { u, t: 0 };
      }
    }),
  );
  withTimes.sort((a, b) => b.t - a.t);
  const pick = await vscode.window.showQuickPick(
    withTimes.map((w) => ({ label: vscode.workspace.asRelativePath(w.u), description: w.t ? new Date(w.t).toLocaleString() : '', uri: w.u })),
    { title: `Which ${name}?` },
  );
  return pick?.uri;
}

/** Find the compiled PDF that contains the cursor line of a .tex file (SyncTeX forward search). */
export async function pdfAtCursor(ed: vscode.TextEditor, log: (s: string) => void): Promise<Target | undefined> {
  if (ed.document.uri.scheme !== 'file') return undefined;
  const tex = ed.document.uri.fsPath;
  const line = ed.selection.active.line + 1;
  const synctexFiles: { file: string; mtime: number }[] = [];
  const seen = new Set<string>();
  let d = path.dirname(tex);
  for (let i = 0; i < 5; i++) {
    for (const sub of ['', 'build', 'out', 'output', '_build', '.build']) {
      const dir = sub ? path.join(d, sub) : d;
      let names: string[] = [];
      try {
        names = await fs.promises.readdir(dir);
      } catch {
        continue;
      }
      for (const n of names) {
        if (!/\.synctex(\.gz)?$/.test(n)) continue;
        const f = path.join(dir, n);
        if (seen.has(f)) continue;
        seen.add(f);
        try {
          synctexFiles.push({ file: f, mtime: (await fs.promises.stat(f)).mtimeMs });
        } catch {
          // ignore
        }
      }
    }
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  synctexFiles.sort((a, b) => b.mtime - a.mtime);
  const texNorm = path.normalize(tex);
  for (const { file } of synctexFiles) {
    try {
      const data = await loadSynctex(file);
      if (!documentInputs(data).some((f) => f === texNorm || path.basename(f) === path.basename(texNorm))) continue;
      const pdf = file.replace(/\.synctex(\.gz)?$/, '.pdf');
      if (!fs.existsSync(pdf)) continue;
      const hit = forward(data, texNorm, line);
      log(`SyncTeX forward ${path.basename(tex)}:${line} -> ${path.basename(pdf)} ${hit ? `page ${hit.page}` : '(no hit)'}`);
      if (!hit) return withViewerPage({ kind: 'pdf', uri: vscode.Uri.file(pdf) }, log);
      return { kind: 'pdf', uri: vscode.Uri.file(pdf), page: hit.page, focus: { x: hit.x, y: hit.y } };
    } catch (e) {
      log(`SyncTeX read failed for ${file}: ${e}`);
    }
  }
  const sibling = tex.replace(/\.tex$/i, '.pdf');
  if (fs.existsSync(sibling)) return withViewerPage({ kind: 'pdf', uri: vscode.Uri.file(sibling) }, log);
  vscode.window.showWarningMessage('Visual Link: no compiled PDF (with SyncTeX) found for this .tex file.');
  return undefined;
}
