import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { toArrayBuffer, toBytes } from '../shared/bytes';
import type { ExportPayload, InitMessage, SavedSession, WebviewToHost } from '../shared/protocol';
import { buildNotes, ItemSource, renderTemplate, summarizeRefs, SurfaceFiles } from './notes';
import { displayPath, ensureOutputDir, rememberOutputDir, resolveOutputDir, sanitize, timestamp } from './output';
import { documentInputs, graphicsNear, isContentLine, loadSourceLines, loadSynctex, reverse, snapToContent, SourceLoc, synctexPathFor } from './synctex';
import type { Target } from './target';
import { findClaudeTerminal, insertIntoTerminal, pickTerminal, terminalCwd, terminalMode } from './terminal';
import { latestFilePath, skillInstalled, writeLatest } from './claude';
import { buildLatest, SKILL_NAME } from './handoff';

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
};

export interface LastExport {
  text: string;
  files: string[];
  md: vscode.Uri;
}

export interface PanelHost {
  ctx: vscode.ExtensionContext;
  log(s: string): void;
  setLastExport(e: LastExport): void;
}

function sessionKeyFor(target: Target): string {
  return target.kind === 'blank' ? 'visualLink.session:blank' : `visualLink.session:${target.uri.toString()}`;
}

function titleFor(target: Target): string {
  if (target.kind === 'blank') return target.expectPaste ? 'Screenshot' : 'Sketch';
  return path.posix.basename(target.uri.path);
}

export class AnnotatorPanel {
  static readonly viewType = 'visualLink.annotator';
  private static readonly panels = new Map<string, AnnotatorPanel>();
  private static blankCounter = 0;

  private readonly panel: vscode.WebviewPanel;
  private readonly key: string;
  private pastedBase = false;
  /** The pasted base and placed images of this panel's last full save (saves without them reuse these). */
  private lastBlobs?: { key: string; blankBase?: string; images?: Record<string, string> };

  static open(host: PanelHost, target: Target): void {
    const key = target.kind === 'blank' ? `blank:${++AnnotatorPanel.blankCounter}` : target.uri.toString();
    const existing = AnnotatorPanel.panels.get(key);
    if (existing) {
      existing.panel.reveal();
      if (target.kind === 'pdf' && (target.page || target.viewer)) {
        void existing.panel.webview.postMessage({ type: 'goto', page: target.page, viewer: target.viewer, focus: target.focus });
      }
      return;
    }
    AnnotatorPanel.panels.set(key, new AnnotatorPanel(host, target, key));
  }

  /** For tests: the panel showing a URI. */
  static forUri(uri: vscode.Uri): AnnotatorPanel | undefined {
    return AnnotatorPanel.panels.get(uri.toString());
  }

  private constructor(
    private readonly host: PanelHost,
    private readonly target: Target,
    key: string,
  ) {
    this.key = key;
    const cfg = vscode.workspace.getConfiguration('visualLink');
    const media = vscode.Uri.joinPath(host.ctx.extensionUri, 'media');
    this.panel = vscode.window.createWebviewPanel(
      AnnotatorPanel.viewType,
      `✎ ${titleFor(target)}`,
      { viewColumn: cfg.get<boolean>('openBeside') ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] },
    );
    this.panel.iconPath = {
      light: vscode.Uri.joinPath(media, 'toolbar-light.svg'),
      dark: vscode.Uri.joinPath(media, 'toolbar-dark.svg'),
    };
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: WebviewToHost) => void this.onMessage(m));
    this.panel.onDidDispose(() => AnnotatorPanel.panels.delete(this.key));
  }

  private html(): string {
    const w = this.panel.webview;
    const media = vscode.Uri.joinPath(this.host.ctx.extensionUri, 'media');
    const script = w.asWebviewUri(vscode.Uri.joinPath(media, 'webview.js'));
    const style = w.asWebviewUri(vscode.Uri.joinPath(media, 'webview.css'));
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = [
      "default-src 'none'",
      `img-src ${w.cspSource} blob: data:`,
      `style-src ${w.cspSource} 'unsafe-inline'`,
      `font-src ${w.cspSource} data:`,
      `script-src 'nonce-${nonce}' ${w.cspSource} 'wasm-unsafe-eval'`,
      `worker-src blob: ${w.cspSource}`,
      `connect-src ${w.cspSource} blob: data:`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>Visual Link</title>
</head>
<body>
<script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  private async onMessage(m: WebviewToHost): Promise<void> {
    try {
      switch (m.type) {
        case 'ready':
          await this.sendInit();
          return;
        case 'export':
          await this.handleExport(m.payload);
          return;
        case 'saveSession':
          await this.saveSession(m.sessionKey, m.session, m.sameBlobs);
          return;
        case 'pickImage':
          await this.pickImage();
          return;
        case 'log':
          this.host.log(`[webview ${m.level}] ${m.message}`);
          return;
        case 'openSettings':
          await vscode.commands.executeCommand('workbench.action.openSettings', 'visualLink');
          return;
        case 'page':
          this.panel.title = `✎ ${titleFor(this.target)}${m.single ? ` · p. ${m.page}` : ''}`;
          return;
      }
    } catch (e) {
      this.host.log(`message ${m.type} failed: ${(e as Error).stack ?? e}`);
      if (m.type === 'export') {
        void this.panel.webview.postMessage({ type: 'exportResult', ok: false, message: `Export failed: ${(e as Error).message}` });
      }
    }
  }

  private async sendInit(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('visualLink');
    const w = this.panel.webview;
    const pdfjs = vscode.Uri.joinPath(this.host.ctx.extensionUri, 'media', 'pdfjs');
    const t = this.target;
    const sessionKey = sessionKeyFor(t);
    const sizeSetting = /^(\d{2,5})x(\d{2,5})$/.exec(cfg.get<string>('blankCanvasSize', '1600x1000') ?? '');
    const detail = cfg.get<string>('detailCrops', 'auto');
    const msg: InitMessage = {
      type: 'init',
      sessionKey,
      kind: t.kind,
      title: titleFor(t),
      settings: {
        maxExportSize: cfg.get<number>('maxExportSize', 2000),
        legend: cfg.get<boolean>('legend', true),
        includeCleanCopy: cfg.get<boolean>('includeCleanCopy', false),
        detailCrops: detail === 'always' || detail === 'never' ? detail : 'auto',
      },
      assets: {
        workerUrl: w.asWebviewUri(vscode.Uri.joinPath(pdfjs, 'pdf.worker.min.mjs')).toString(),
        cMapUrl: w.asWebviewUri(vscode.Uri.joinPath(pdfjs, 'cmaps')).toString() + '/',
        standardFontDataUrl: w.asWebviewUri(vscode.Uri.joinPath(pdfjs, 'standard_fonts')).toString() + '/',
        wasmUrl: w.asWebviewUri(vscode.Uri.joinPath(pdfjs, 'wasm')).toString() + '/',
        iccUrl: w.asWebviewUri(vscode.Uri.joinPath(pdfjs, 'iccs')).toString() + '/',
      },
      restore: this.host.ctx.workspaceState.get<SavedSession>(sessionKey),
    };
    if (t.kind === 'blank') {
      msg.canvasSize = sizeSetting ? { width: Number(sizeSetting[1]), height: Number(sizeSetting[2]) } : { width: 1600, height: 1000 };
      msg.expectPaste = t.expectPaste;
    } else {
      msg.source = { name: path.posix.basename(t.uri.path), path: t.uri.scheme === 'file' ? t.uri.fsPath : t.uri.toString() };
      const bytes = await vscode.workspace.fs.readFile(t.uri);
      msg.bytes = toArrayBuffer(bytes);
      if (t.kind === 'image') msg.mime = MIME[path.extname(t.uri.path).toLowerCase()] ?? 'image/png';
      if (t.kind === 'pdf') {
        msg.page = t.page;
        msg.viewer = t.viewer;
        msg.focus = t.focus;
      }
      this.host.log(`Opened ${msg.source.path} (${(bytes.byteLength / 1e6).toFixed(1)} MB)`);
    }
    await w.postMessage(msg);
  }

  /**
   * `sameBlobs`: the webview left out the pasted base and the placed images (often
   * megabytes) because they didn't change; they are the ones it sent last.
   */
  private async saveSession(key: string, session: SavedSession, sameBlobs?: boolean): Promise<void> {
    if (sameBlobs) {
      const last = this.lastBlobs?.key === key ? this.lastBlobs : this.host.ctx.workspaceState.get<SavedSession>(key);
      session = { ...session, blankBase: last?.blankBase, images: last?.images };
    } else {
      this.lastBlobs = { key, blankBase: session.blankBase, images: session.images };
    }
    const json = JSON.stringify(session);
    if (json.length > 25_000_000) {
      this.host.log(`Session for ${key} too large to keep (${(json.length / 1e6).toFixed(1)} MB); not saved.`);
      return;
    }
    this.pastedBase = !!session.blankBase;
    await this.host.ctx.workspaceState.update(key, session);
  }

  private async pickImage(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      defaultUri: this.target.kind !== 'blank' ? vscode.Uri.joinPath(this.target.uri, '..') : vscode.workspace.workspaceFolders?.[0]?.uri,
      filters: { Images: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'] },
      title: 'Place an image on the canvas',
    });
    const u = uris?.[0];
    if (!u) return;
    const bytes = await vscode.workspace.fs.readFile(u);
    await this.panel.webview.postMessage({
      type: 'insertImage',
      bytes: toArrayBuffer(bytes),
      mime: MIME[path.extname(u.path).toLowerCase()] ?? 'image/png',
      name: path.posix.basename(u.path),
    });
  }

  // ------------------------------------------------------------------ export

  private async handleExport(payload: ExportPayload): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('visualLink');
    const t = this.target;
    const pattern = cfg.get<string>('terminalNamePattern', 'claude');
    const mode = terminalMode(cfg.get<unknown>('insertIntoTerminal', 'claude'));
    const claudeTerm = findClaudeTerminal(pattern);
    const term = pickTerminal(pattern, mode);
    // Paths are relative only to a terminal known to run Claude Code (or the
    // one we paste into). Otherwise Claude runs elsewhere: absolute paths.
    const cwd = terminalCwd(term ?? claudeTerm);
    this.host.log(
      `Export: Claude terminal ${claudeTerm ? `“${claudeTerm.name}”` : '(none in VS Code)'}, paste into ${term ? `“${term.name}”` : '(clipboard only)'}, cwd ${cwd ? cwd.fsPath : '(unknown → absolute paths)'}`,
    );
    const source = t.kind === 'blank' ? undefined : t.uri;
    const { dir } = await resolveOutputDir(cfg.get<string>('outputDirectory', '.visual-link'), source, cwd);
    await ensureOutputDir(dir);
    await rememberOutputDir(this.host.ctx, dir);
    const style = cfg.get<string>('pathStyle', 'auto');
    const show = (u: vscode.Uri) => displayPath(u, cwd, style);
    const abs = (u: vscode.Uri) => displayPath(u, undefined, 'absolute');

    const now = new Date();
    const stem = t.kind === 'blank' ? (this.pastedBase ? 'screenshot' : 'sketch') : path.posix.basename(t.uri.path).replace(/\.[^.]+$/, '');
    const base = `${sanitize(stem)}${payload.label ? `_${sanitize(payload.label)}` : ''}_${timestamp(now)}`;
    const written: vscode.Uri[] = [];
    const extras: vscode.Uri[] = [];
    const pngUris: vscode.Uri[] = [];
    const surfaceUris: { png: vscode.Uri; clean?: vscode.Uri; crops: vscode.Uri[] }[] = [];
    for (const s of payload.surfaces) {
      const sbase = s.page && t.kind === 'pdf' ? `${base}_p${s.page}` : base;
      const png = vscode.Uri.joinPath(dir, `${sbase}.png`);
      await vscode.workspace.fs.writeFile(png, toBytes(s.png));
      written.push(png);
      pngUris.push(png);
      const entry: { png: vscode.Uri; clean?: vscode.Uri; crops: vscode.Uri[] } = { png, crops: [] };
      if (s.clean) {
        const clean = vscode.Uri.joinPath(dir, `${sbase}_clean.png`);
        await vscode.workspace.fs.writeFile(clean, toBytes(s.clean));
        written.push(clean);
        extras.push(clean);
        entry.clean = clean;
      }
      for (let i = 0; i < s.crops.length; i++) {
        const c = vscode.Uri.joinPath(dir, `${sbase}_d${i + 1}.png`);
        await vscode.workspace.fs.writeFile(c, toBytes(s.crops[i].png));
        written.push(c);
        extras.push(c);
        entry.crops.push(c);
      }
      surfaceUris.push(entry);
    }
    const filesFor = (f: (u: vscode.Uri) => string): SurfaceFiles[] =>
      surfaceUris.map((e) => ({ png: f(e.png), clean: e.clean && f(e.clean), crops: e.crops.map(f) }));

    const md = vscode.Uri.joinPath(dir, `${base}.md`);
    const notesFor = async (f: (u: vscode.Uri) => string, c: vscode.Uri | undefined, st: string) =>
      buildNotes(payload, {
        title: titleFor(t),
        sourcePath: source ? f(source) : undefined,
        createdAt: now,
        files: filesFor(f),
        sources: await this.lookupSources(payload, c, st),
        pastedBase: t.kind === 'blank' && this.pastedBase,
      });
    const notes = await notesFor(show, cwd, style);
    await vscode.workspace.fs.writeFile(md, Buffer.from(notes, 'utf8'));
    written.push(md);

    // Pointer for Claude Code sessions outside VS Code (the /vl skill reads it).
    const latest = latestFilePath();
    if (latest) {
      try {
        const notesAbs = cwd ? await notesFor(abs, undefined, 'absolute') : notes;
        await writeLatest(latest, buildLatest({ createdAt: now, notes: abs(md), images: pngUris.map(abs), extras: extras.map(abs), notesText: notesAbs }));
      } catch (e) {
        this.host.log(`Could not write ${latest}: ${(e as Error).message}`);
      }
    }

    const at = cfg.get<boolean>('useAtMentions', true);
    const ref = (u: vscode.Uri) => {
      const p = show(u);
      if (/\s/.test(p)) return `"${p}"`;
      // "@" works with relative and absolute paths; not with Windows drive paths.
      return at && (!path.isAbsolute(p) || p.startsWith('/')) ? `@${p}` : p;
    };
    const text = renderTemplate(cfg.get<string>('insertTemplate', '${pngs} ${md} '), {
      pngs: pngUris.map(ref).join(' '),
      png: ref(pngUris[0]),
      md: ref(md),
      source: source ? show(source) : '',
      pages: payload.surfaces.map((s) => s.page ?? '').filter(Boolean).join(','),
    });
    await vscode.env.clipboard.writeText(text);
    let how: string;
    const vl = latest !== undefined && (await skillInstalled());
    if (term) {
      const how2 = await insertIntoTerminal(term, text);
      how = `Inserted into terminal “${term.name}”${how2 === 'type' ? ' (typed)' : ''} and copied to the clipboard`;
    } else {
      how = `Copied to the clipboard: paste it into Claude Code${vl ? `, or type /${SKILL_NAME} there` : ''}`;
      if (latest && !vl && mode !== 'never') this.offerSkill();
    }
    const shown = written.map(show);
    this.host.setLastExport({ text, files: shown, md });
    this.host.log(`Exported ${shown.join(', ')}\n  reference: ${text}`);
    await this.panel.webview.postMessage({
      type: 'exportResult',
      ok: true,
      message: `Saved ${pngUris.length} image${pngUris.length > 1 ? 's' : ''} + notes. ${how}.`,
      files: shown,
    });
  }

  /** Once: Claude Code is not running in a VS Code terminal, so suggest the /vl skill. */
  private offerSkill(): void {
    const key = 'visualLink.skillOffered';
    if (this.host.ctx.globalState.get<boolean>(key)) return;
    void this.host.ctx.globalState.update(key, true);
    void vscode.window
      .showInformationMessage(
        `Visual Link: the reference is on the clipboard; paste it into Claude Code. If Claude Code runs in MobaXterm, tmux or another terminal, add a /${SKILL_NAME} skill: then typing /${SKILL_NAME} there opens your latest export.`,
        `Add /${SKILL_NAME} Skill`,
      )
      .then((c) => {
        if (c) void vscode.commands.executeCommand('visualLink.installClaudeSkill');
      });
  }

  /** SyncTeX: map each mark on a LaTeX-compiled PDF to its source line (and \includegraphics). */
  private async lookupSources(payload: ExportPayload, cwd: vscode.Uri | undefined, style: string): Promise<Map<string, ItemSource>> {
    const out = new Map<string, ItemSource>();
    const t = this.target;
    const cfg = vscode.workspace.getConfiguration('visualLink');
    if (t.kind !== 'pdf' || t.uri.scheme !== 'file' || !cfg.get<boolean>('synctex', true)) return out;
    const syncFile = synctexPathFor(t.uri.fsPath);
    if (!syncFile) return out;
    let data;
    try {
      data = await loadSynctex(syncFile);
    } catch (e) {
      this.host.log(`SyncTeX unreadable (${syncFile}): ${e}`);
      return out;
    }
    const rel = (f: string) => displayPath(vscode.Uri.file(f), cwd, style);
    // Source text, to skip records that point at blank lines (paragraph ends).
    const texts = new Map<string, string[]>();
    for (const f of documentInputs(data)) {
      const lines = await loadSourceLines(f);
      if (lines) texts.set(f, lines);
    }
    const lineOk = (file: string, line: number) => {
      const lines = texts.get(file);
      return !lines || isContentLine(lines, line);
    };
    for (let si = 0; si < payload.surfaces.length; si++) {
      const s = payload.surfaces[si];
      if (!s.page) continue;
      for (let ii = 0; ii < s.items.length; ii++) {
        const it = s.items[ii];
        if (!it.probes?.length) continue;
        const locs: SourceLoc[] = [];
        for (const p of it.probes) {
          const loc = reverse(data, s.page, p.x, p.y, { lineOk });
          if (!loc) continue;
          const lines = texts.get(loc.file);
          if (lines) loc.line = snapToContent(lines, loc.line);
          locs.push(loc);
        }
        if (!locs.length) continue;
        const entry: ItemSource = {
          ref: summarizeRefs(locs.map((l) => ({ file: rel(l.file), line: l.line }))),
          approx: locs.every((l) => l.approx),
        };
        if (!it.textUnder || it.kind === 'rect' || it.kind === 'move' || it.kind === 'ellipse' || it.kind === 'pen') {
          const g = await graphicsNear(locs[0].file, locs[0].line);
          if (g) entry.graphics = g.resolved ? rel(g.resolved) : g.written;
        }
        out.set(`${si}:${ii}`, entry);
      }
    }
    return out;
  }
}
