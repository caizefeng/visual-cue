import type {
  Annotation,
  ExportPayload,
  ExportResultMessage,
  ExportSurface,
  HostToWebview,
  InitMessage,
  Pt,
  SavedSession,
  ViewerHint,
  WebviewToHost,
} from '../../shared/protocol';
import { toArrayBuffer, toBytes } from '../../shared/bytes';
import { mostVisiblePage, PAGE_GAP, pageHeightPx, viewerLayout } from '../../shared/viewerpage';
import { DEFAULT_SIZES, Editor, EditorHost, kindLabel, SIZE_NAMES, SizeKind, sizeKindOf, sizeKindOfTool, Tool } from './editor';
import { BaseSource, exportSurface, ExportEnv } from './exporter';
import { ICONS } from './icons';
import { DocModel, History, Surface } from './model';
import { PdfSource } from './pdf';
import { annBounds, isNumbered, surfaceUnit } from './render';

export interface VsCodeApi {
  postMessage(msg: WebviewToHost): void;
  setState(s: unknown): void;
  getState(): unknown;
}

/** Default width of the sidebar of LaTeX Workshop's pdf.js (`--sidebar-width` of #viewsManager). */
const LW_SIDEBAR_WIDTH = 230;

/**
 * Width of a native scrollbar, as in LaTeX Workshop's viewer (its own document, no
 * VS Code styles). A non-auto scrollbar-color turns off VS Code's ::-webkit-scrollbar
 * styling here and leaves the native width.
 */
function nativeScrollbarWidth(): number {
  const d = document.createElement('div');
  d.style.cssText = 'position:absolute;left:-2000px;top:0;width:120px;height:120px;overflow:scroll;visibility:hidden;scrollbar-color:#999 #eee';
  document.body.appendChild(d);
  const w = d.offsetWidth - d.clientWidth;
  d.remove();
  return w >= 0 && w <= 30 ? w : 15;
}

const COLORS = ['#E53935', '#FB8C00', '#FDD835', '#43A047', '#1E88E5', '#8E24AA', '#212121', '#FFFFFF'];
const COLOR_NAMES = ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Black', 'White'];

const TOOLS: { id: Tool; key?: string; label: string; sep?: boolean }[] = [
  { id: 'select', key: 'v', label: 'Select / move marks' },
  { id: 'pan', label: 'Pan (or hold Space)' },
  { id: 'rect', key: 'r', label: 'Box', sep: true },
  { id: 'arrow', key: 'a', label: 'Arrow' },
  { id: 'move', key: 'm', label: 'Move: box something, then click where it should go' },
  { id: 'line', key: 'l', label: 'Line / alignment guide (use dashed style)' },
  { id: 'darrow', key: 'd', label: 'Double arrow (spacing / dimension)' },
  { id: 'pen', key: 'p', label: 'Freehand pen', sep: true },
  { id: 'highlighter', key: 'h', label: 'Highlighter' },
  { id: 'ellipse', key: 'o', label: 'Ellipse' },
  { id: 'text', key: 't', label: 'Text label', sep: true },
  { id: 'callout', key: 'c', label: 'Comment box with pointer' },
  { id: 'pin', key: 'n', label: 'Numbered pin with note' },
  { id: 'crop', key: 'x', label: 'Export region (crop)', sep: true },
];

const CANVAS_PRESETS: { label: string; w: number; h: number }[] = [
  { label: '16:10 (1600×1000)', w: 1600, h: 1000 },
  { label: '16:9 (1600×900)', w: 1600, h: 900 },
  { label: '4:3 (1600×1200)', w: 1600, h: 1200 },
  { label: 'Square (1200×1200)', w: 1200, h: 1200 },
  { label: 'Wide figure (2000×800)', w: 2000, h: 800 },
  { label: 'A4 portrait (1240×1754)', w: 1240, h: 1754 },
  { label: 'A4 landscape (1754×1240)', w: 1754, h: 1240 },
];

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}

function ago(t: number): string {
  const s = Math.max(1, Math.round((Date.now() - t) / 1000));
  if (s < 90) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const hr = Math.round(m / 60);
  if (hr < 36) return `${hr} h ago`;
  return `${Math.round(hr / 24)} days ago`;
}

function isCancel(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: string }).name === 'RenderingCancelledException';
}

async function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

async function loadImg(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

export class App implements EditorHost {
  doc = new DocModel('blank');
  editor: Editor;
  private history = new History();
  private pendingSnap: string | null = null;
  private numCache: Map<string, number> | null = null;
  private init?: InitMessage;
  private pdf?: PdfSource;
  private baseEl: HTMLImageElement | HTMLCanvasElement | null = null;
  private blankBaseEl: HTMLImageElement | null = null;
  private page = 1;
  private renderedScale = 0;
  private renderTimer = 0;
  private saveTimer = 0;
  private saveDirty = false;
  private busy = false;
  private colorIdx = 0;
  private sizes: Record<SizeKind, number> = { ...DEFAULT_SIZES };
  private dash = false;
  /**
   * Opened on the page the user was looking at (PDF viewer, SyncTeX): only that page
   * is listed, numbered and exported. Otherwise all pages, with thumbnails.
   */
  private singlePage = false;
  private canvasSize?: { width: number; height: number };
  private thumbQueue: number[] = [];
  private thumbBusy = false;
  private thumbsDone = new Set<number>();
  private ui!: {
    root: HTMLDivElement;
    toolbar: HTMLElement;
    viewport: HTMLDivElement;
    thumbs: HTMLElement;
    sidebar: HTMLElement;
    banner: HTMLDivElement;
    instruction: HTMLTextAreaElement;
    marks: HTMLOListElement;
    count: HTMLSpanElement;
    empty: HTMLParagraphElement;
    label: HTMLInputElement;
    lastExport: HTMLDivElement;
    zoom: HTMLSpanElement;
    pager: HTMLDivElement;
    pageInput: HTMLInputElement;
    pageCount: HTMLSpanElement;
    canvasSel: HTMLSelectElement;
    canvasGroup: HTMLDivElement;
    statusSrc: HTMLSpanElement;
    statusHint: HTMLSpanElement;
    statusRight: HTMLSpanElement;
    toasts: HTMLDivElement;
    loading: HTMLDivElement;
    exportButtons: HTMLButtonElement[];
    pasteHint: HTMLDivElement;
  };

  constructor(private readonly vscode: VsCodeApi) {
    this.buildUi();
    this.editor = new Editor(this.ui.viewport, this);
    this.bindKeys();
    window.addEventListener('paste', (e) => this.onPaste(e));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.saveNow();
    });
    window.addEventListener('pagehide', () => this.saveNow());
    this.ui.viewport.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    });
    this.ui.viewport.addEventListener('drop', (e) => this.onDrop(e));
    this.selectTool('rect');
  }

  // ================================================================ messages

  async onMessage(msg: HostToWebview): Promise<void> {
    switch (msg.type) {
      case 'init':
        await this.start(msg);
        break;
      case 'exportResult':
        this.onExportResult(msg);
        break;
      case 'insertImage':
        await this.addImageFromBlob(new Blob([toBytes(msg.bytes) as BlobPart], { type: msg.mime }), msg.name);
        break;
      case 'goto': {
        if (!this.pdf) break;
        const n = msg.page ?? (msg.viewer ? await this.pageFromViewer(msg.viewer) : undefined);
        if (n) await this.gotoPage(n, msg.focus);
        break;
      }
    }
  }

  private post(msg: WebviewToHost): void {
    this.vscode.postMessage(msg);
  }

  // ================================================================ start-up

  private async start(init: InitMessage): Promise<void> {
    this.init = init;
    this.doc = new DocModel(init.kind);
    this.history = new History();
    this.ui.statusSrc.textContent = init.title;
    document.title = init.title;
    try {
      if (init.kind === 'image' && init.bytes) {
        const { el, w, h: hh } = await this.decodeImage(toBytes(init.bytes), init.mime ?? 'image/png');
        this.baseEl = el;
        const s = this.doc.ensure('main', w, hh);
        this.doc.currentKey = s.key;
        this.editor.setSurface(s, el);
        this.editor.fit();
      } else if (init.kind === 'pdf' && init.bytes) {
        this.pdf = await PdfSource.load(toBytes(init.bytes), init.assets);
        const n = this.pdf.numPages;
        const page = init.page ?? (init.viewer ? await this.pageFromViewer(init.viewer) : undefined);
        // Opened from a viewer or a .tex line: just that page. The page box stays, to
        // correct a wrong guess. From the Explorer: all pages, with thumbnails.
        this.singlePage = page !== undefined || n === 1;
        this.ui.pager.hidden = n === 1;
        this.ui.pageCount.textContent = String(n);
        if (this.singlePage) this.ui.pageInput.title = 'Page shown; only this page is exported (PageUp / PageDown)';
        this.ui.thumbs.hidden = this.singlePage;
        if (!this.singlePage) this.buildThumbs();
        await this.gotoPage(Math.min(Math.max(1, page ?? 1), n), init.focus);
      } else {
        const size = init.canvasSize ?? { width: 1600, height: 1000 };
        this.canvasSize = { ...size };
        const s = this.doc.ensure('main', size.width, size.height);
        this.doc.currentKey = s.key;
        this.editor.setSurface(s, null, true);
        this.editor.fit();
        this.ui.canvasGroup.hidden = false;
        this.syncCanvasSelect();
        this.ui.pasteHint.hidden = !init.expectPaste;
        if (init.expectPaste) this.status('Paste a screenshot (Ctrl+V) to annotate it, or start sketching on the blank canvas.');
      }
    } catch (e) {
      this.toast(`Could not open ${init.title}: ${(e as Error).message}`, 'error', 12000);
      this.post({ type: 'log', level: 'error', message: `load failed: ${(e as Error).stack ?? e}` });
    } finally {
      this.ui.loading.hidden = true;
    }
    if (init.restore) this.offerRestore(init.restore);
    this.refreshList(true);
    this.ui.viewport.focus({ preventScroll: true });
  }

  private async decodeImage(bytes: Uint8Array, mime: string): Promise<{ el: HTMLImageElement | HTMLCanvasElement; w: number; h: number }> {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    const img = await loadImg(url);
    if (mime === 'image/svg+xml') {
      // Rasterise SVGs; document units are the raster's pixels.
      const w0 = img.naturalWidth || 1000;
      const h0 = img.naturalHeight || 750;
      const k = Math.max(1, Math.min(4, 2000 / Math.max(w0, h0)));
      const c = document.createElement('canvas');
      c.width = Math.round(w0 * k);
      c.height = Math.round(h0 * k);
      const g = c.getContext('2d')!;
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      return { el: c, w: c.width, h: c.height };
    }
    return { el: img, w: img.naturalWidth, h: img.naturalHeight };
  }

  private offerRestore(session: SavedSession): void {
    let n = 0;
    for (const s of Object.values(session.surfaces)) n += s.annotations.length;
    if (n === 0 && !session.instruction && !session.blankBase) return;
    const b = this.ui.banner;
    b.hidden = false;
    b.replaceChildren();
    const pages = Object.entries(session.surfaces)
      .filter(([k, s]) => /^p\d+$/.test(k) && (s.annotations.length > 0 || !!s.crop))
      .map(([k]) => Number(k.slice(1)))
      .sort((x, y) => x - y);
    const where = pages.length ? ` on page${pages.length > 1 ? 's' : ''} ${pages.join(', ')}` : '';
    const text = h('span', '', `You marked up this file before (${n} mark${n === 1 ? '' : 's'}${where}, ${ago(session.savedAt)}).`);
    const yes = h('button', 'small primary', 'Restore');
    const no = h('button', 'small', 'Dismiss');
    yes.onclick = async () => {
      b.hidden = true;
      this.beginChange();
      this.doc.loadSession(session);
      if (session.blankBase && this.init?.kind === 'blank') {
        const img = await loadImg(session.blankBase);
        this.blankBaseEl = img;
        if (session.canvasSize) this.canvasSize = { ...session.canvasSize };
        const s = this.doc.ensure('main', img.naturalWidth, img.naturalHeight);
        this.editor.setSurface(s, img);
        this.editor.fit();
        this.ui.pasteHint.hidden = true;
      } else if (session.canvasSize && this.init?.kind === 'blank') {
        this.setCanvasSize(session.canvasSize.width, session.canvasSize.height);
      }
      this.ui.instruction.value = this.doc.instruction;
      this.ui.label.value = this.doc.label;
      this.commitChange();
      this.editor.render();
      this.refreshList(true);
      this.markThumbs();
      const pages = this.doc.annotatedPages();
      this.toast(`Restored ${n} mark${n === 1 ? '' : 's'}${pages.length ? ` on page${pages.length > 1 ? 's' : ''} ${pages.join(', ')}` : ''}.`, 'ok');
    };
    no.onclick = () => {
      b.hidden = true;
    };
    b.append(text, yes, no);
  }

  // ================================================================ UI

  private buildUi(): void {
    const root = h('div', 'app');
    const toolbar = h('header', 'toolbar');
    const tools = h('div', 'group tools');
    for (const t of TOOLS) {
      if (t.sep) tools.appendChild(h('span', 'mini-sep'));
      const b = h('button', 'tool', ICONS[t.id === 'darrow' ? 'darrow' : t.id]);
      b.dataset.tool = t.id;
      b.title = t.key ? `${t.label} (${t.key.toUpperCase()})` : t.label;
      b.onclick = () => this.selectTool(t.id);
      tools.appendChild(b);
    }
    toolbar.appendChild(tools);
    toolbar.appendChild(h('div', 'sep'));

    const colors = h('div', 'group colors');
    COLORS.forEach((c, i) => {
      const b = h('button', 'swatch');
      b.style.setProperty('--c', c);
      b.title = `${COLOR_NAMES[i]} (${i + 1})`;
      b.dataset.color = String(i);
      b.onclick = () => this.setColor(i);
      colors.appendChild(b);
    });
    toolbar.appendChild(colors);

    const sizes = h('div', 'group sizes');
    SIZE_NAMES.forEach((n, i) => {
      const b = h('button', 'size', n);
      b.dataset.size = String(i);
      b.title = `Stroke / text size ${n} ([ and ] to change)`;
      b.onclick = () => this.setSize(i);
      sizes.appendChild(b);
    });
    toolbar.appendChild(sizes);
    const dashBtn = h('button', 'toggle dash', ICONS.dash);
    dashBtn.title = 'Dashed lines (guides)';
    dashBtn.onclick = () => this.toggleDash();
    toolbar.appendChild(dashBtn);
    toolbar.appendChild(h('div', 'sep'));

    const edit = h('div', 'group');
    const mk = (icon: string, title: string, fn: () => void, cls = '') => {
      const b = h('button', `icon ${cls}`, ICONS[icon]);
      b.title = title;
      b.onclick = fn;
      return b;
    };
    edit.append(
      mk('undo', 'Undo (Ctrl+Z)', () => this.undo()),
      mk('redo', 'Redo (Ctrl+Shift+Z)', () => this.redo()),
      mk('trash', 'Delete selected mark (Del)', () => this.editor.deleteSelected()),
      mk('clear', 'Clear all marks on this page', () => this.clearPage()),
    );
    toolbar.appendChild(edit);
    toolbar.appendChild(h('div', 'sep'));

    const view = h('div', 'group');
    const zoom = h('span', 'zoom', '100%');
    view.append(
      mk('zoomOut', 'Zoom out (-)', () => this.editor.zoomAt(1 / 1.25)),
      zoom,
      mk('zoomIn', 'Zoom in (+)', () => this.editor.zoomAt(1.25)),
      mk('fit', 'Fit (0)', () => this.editor.fit()),
    );
    toolbar.appendChild(view);

    const pager = h('div', 'group pager');
    pager.hidden = true;
    const pageInput = h('input', 'page-input');
    pageInput.type = 'text';
    pageInput.title = 'Page (PageUp / PageDown)';
    pageInput.onchange = () => {
      const n = parseInt(pageInput.value, 10);
      if (Number.isFinite(n)) void this.gotoPage(n);
    };
    const pageCount = h('span', 'page-count');
    pager.append(
      mk('prev', 'Previous page (PageUp)', () => void this.gotoPage(this.page - 1)),
      pageInput,
      h('span', 'muted', '/'),
      pageCount,
      mk('next', 'Next page (PageDown)', () => void this.gotoPage(this.page + 1)),
    );
    toolbar.appendChild(pager);

    const canvasGroup = h('div', 'group canvas-size');
    canvasGroup.hidden = true;
    const canvasSel = h('select', 'canvas-select');
    canvasSel.title = 'Canvas size';
    canvasSel.onchange = () => {
      const p = CANVAS_PRESETS[Number(canvasSel.value)];
      if (p) this.setCanvasSize(p.w, p.h);
    };
    canvasGroup.appendChild(canvasSel);
    toolbar.appendChild(canvasGroup);

    toolbar.appendChild(mk('image', 'Place an image from the workspace (or paste / drop one)', () => this.post({ type: 'pickImage' })));
    toolbar.appendChild(h('div', 'spacer'));
    const exportTop = h('button', 'primary export', `${ICONS.send}<span>Export for Claude</span>`);
    exportTop.title = 'Export annotated image + notes and hand them to Claude Code (Ctrl+Enter)';
    exportTop.onclick = () => void this.export();
    toolbar.appendChild(exportTop);
    root.appendChild(toolbar);

    const main = h('div', 'main');
    const thumbs = h('aside', 'thumbs');
    thumbs.hidden = true;
    const viewport = h('div', 'viewport');
    viewport.tabIndex = 0;
    const loading = h('div', 'loading', '<div class="spinner"></div><span>Loading…</span>');
    const toasts = h('div', 'toasts');
    const pasteHint = h(
      'div',
      'paste-hint',
      '<b>Paste a screenshot</b> with <kbd>Ctrl</kbd>+<kbd>V</kbd> to annotate it<br><span>(take one with Win+Shift+S / Cmd+Shift+4), or just sketch on the blank canvas.</span>',
    );
    pasteHint.hidden = true;
    viewport.append(loading, toasts, pasteHint);

    const sidebar = h('aside', 'sidebar');
    const banner = h('div', 'banner');
    banner.hidden = true;
    const reqSec = h('section', 'req');
    reqSec.appendChild(h('h3', '', 'Request <span class="muted">(optional)</span>'));
    const instruction = h('textarea', 'instruction');
    instruction.rows = 3;
    instruction.placeholder = 'Overall instruction, e.g. "Fig. 5: align panels b and d; keep font sizes consistent".';
    instruction.addEventListener('input', () => {
      this.doc.instruction = instruction.value;
      this.scheduleSave();
    });
    reqSec.appendChild(instruction);

    const marksSec = h('section', 'marks-section');
    const marksHead = h('h3', '', 'Marks ');
    const count = h('span', 'muted count');
    marksHead.appendChild(count);
    marksSec.appendChild(marksHead);
    const marks = h('ol', 'marks');
    const empty = h(
      'p',
      'empty',
      'Draw on the figure. Give a mark a note (Enter, double-click, or type below) and it gets a number that appears in the image legend and the notes file.',
    );
    marksSec.append(marks, empty);

    const expSec = h('section', 'export-section');
    const label = h('input', 'label-input');
    label.placeholder = 'Export name (optional), e.g. round3';
    label.addEventListener('input', () => {
      this.doc.label = label.value;
      this.scheduleSave();
    });
    const exportSide = h('button', 'primary wide export', `${ICONS.send}<span>Export for Claude</span><kbd>Ctrl+Enter</kbd>`);
    exportSide.onclick = () => void this.export();
    const lastExport = h('div', 'last-export');
    expSec.append(label, exportSide, lastExport);
    sidebar.append(banner, reqSec, marksSec, expSec);
    main.append(thumbs, viewport, sidebar);
    root.appendChild(main);

    const status = h('footer', 'statusbar');
    const statusSrc = h('span', 'src');
    const statusHint = h('span', 'hint');
    const statusRight = h('span', 'right');
    status.append(statusSrc, statusHint, statusRight);
    root.appendChild(status);
    document.body.appendChild(root);

    this.ui = {
      root,
      toolbar,
      viewport,
      thumbs,
      sidebar,
      banner,
      instruction,
      marks,
      count,
      empty,
      label,
      lastExport,
      zoom,
      pager,
      pageInput,
      pageCount,
      canvasSel,
      canvasGroup,
      statusSrc,
      statusHint,
      statusRight,
      toasts,
      loading,
      exportButtons: [exportTop, exportSide],
      pasteHint,
    };
    this.setColor(0);
    this.syncSizeButtons();
  }

  private syncCanvasSelect(): void {
    const sel = this.ui.canvasSel;
    sel.replaceChildren();
    const cur = this.canvasSize;
    let found = false;
    CANVAS_PRESETS.forEach((p, i) => {
      const o = h('option', '', p.label);
      o.value = String(i);
      if (cur && cur.width === p.w && cur.height === p.h) {
        o.selected = true;
        found = true;
      }
      sel.appendChild(o);
    });
    if (!found && cur) {
      const o = h('option', '', `Custom (${cur.width}×${cur.height})`);
      o.value = '-1';
      o.selected = true;
      sel.appendChild(o);
    }
  }

  private setCanvasSize(w: number, hh: number): void {
    if (this.blankBaseEl) {
      this.toast('The canvas size follows the pasted screenshot.', 'info');
      return;
    }
    this.canvasSize = { width: w, height: hh };
    const s = this.doc.ensure('main', w, hh);
    this.editor.setSurface(s, null, true);
    this.editor.fit();
    this.syncCanvasSelect();
    this.scheduleSave();
  }

  selectTool(t: Tool): void {
    this.editor.closeOverlays();
    this.editor.setTool(t);
    for (const b of this.ui.toolbar.querySelectorAll<HTMLButtonElement>('button.tool')) {
      b.classList.toggle('active', b.dataset.tool === t);
    }
    this.syncSizeButtons();
  }

  private setColor(i: number): void {
    this.colorIdx = i;
    for (const b of this.ui.toolbar.querySelectorAll<HTMLButtonElement>('button.swatch')) {
      b.classList.toggle('active', b.dataset.color === String(i));
    }
    this.editor?.applyStyleToSelection('color');
  }

  /** What the size buttons set: the current tool's kind, else the selected mark's. */
  private sizeKind(): SizeKind {
    const fromTool = this.editor ? sizeKindOfTool(this.editor.tool) : 'stroke';
    if (fromTool) return fromTool;
    const id = this.editor.selectedId;
    const a = id ? this.doc.find(id)?.ann : undefined;
    return (a && sizeKindOf(a)) || 'stroke';
  }

  private setSize(i: number): void {
    this.sizes[this.sizeKind()] = Math.max(0, Math.min(SIZE_NAMES.length - 1, i));
    this.syncSizeButtons();
    this.editor?.applyStyleToSelection('size');
  }

  private syncSizeButtons(): void {
    const kind = this.sizeKind();
    const what = kind === 'text' ? 'Text size' : kind === 'highlight' ? 'Highlighter width' : 'Line width';
    for (const b of this.ui.toolbar.querySelectorAll<HTMLButtonElement>('button.size')) {
      const i = Number(b.dataset.size);
      b.classList.toggle('active', i === this.sizes[kind]);
      b.title = `${what} ${SIZE_NAMES[i]} ([ and ] to change)`;
    }
  }

  private toggleDash(): void {
    this.dash = !this.dash;
    this.ui.toolbar.querySelector('button.dash')!.classList.toggle('active', this.dash);
    this.editor.applyStyleToSelection('dash');
  }

  style(): { color: string; size: Record<SizeKind, number>; dash: boolean } {
    return { color: COLORS[this.colorIdx], size: this.sizes, dash: this.dash };
  }

  status(msg: string): void {
    this.ui.statusHint.textContent = msg;
  }

  toast(msg: string, kind: 'info' | 'ok' | 'error' = 'info', ms = 4000): void {
    const t = h('div', `toast ${kind}`);
    t.textContent = msg;
    this.ui.toasts.appendChild(t);
    setTimeout(() => t.classList.add('fade'), ms);
    setTimeout(() => t.remove(), ms + 600);
  }

  // ================================================================ EditorHost

  numbers(): Map<string, number> {
    if (!this.numCache) this.numCache = this.doc.numbering(this.scope());
    return this.numCache;
  }

  /** The one surface listed and exported in single-page mode. */
  private scope(): string | undefined {
    return this.singlePage ? this.doc.currentKey : undefined;
  }

  beginChange(): void {
    if (this.pendingSnap === null) this.pendingSnap = this.doc.snapshot();
  }

  commitChange(): void {
    if (this.pendingSnap !== null) {
      if (this.doc.snapshot() !== this.pendingSnap) this.history.push(this.pendingSnap);
      this.pendingSnap = null;
    }
    this.numCache = null;
    this.editor.render();
    this.refreshList();
    this.markThumbs();
    this.scheduleSave();
  }

  liveChanged(): void {
    this.numCache = null;
    this.syncListValues();
  }

  selectionChanged(id: string | null): void {
    for (const li of this.ui.marks.querySelectorAll<HTMLLIElement>('li.mark')) {
      const on = li.dataset.id === id;
      li.classList.toggle('selected', on);
      if (on && !li.contains(document.activeElement)) li.scrollIntoView({ block: 'nearest' });
    }
    this.syncSizeButtons();
    const a = id ? this.doc.find(id)?.ann : undefined;
    if (a) {
      const adjust = this.editor.tool === 'select' ? 'drag it or its handles to adjust' : 'V (or hold Ctrl) to drag/resize';
      this.status(`${kindLabel(a)} selected. Enter: ${a.kind === 'text' || a.kind === 'callout' ? 'edit text' : 'add a note'} · Del: delete · arrows: nudge · ${adjust}.`);
    }
  }

  resolveImage(src: string): string | undefined {
    return this.doc.images.get(src);
  }

  viewChanged(): void {
    this.ui.zoom.textContent = `${Math.round(this.editor.z * 100)}%`;
    if (this.pdf && this.editor.surface && this.editor.surface.page === this.page) {
      const want = this.desiredScale();
      if (this.renderedScale > 0 && (want > this.renderedScale * 1.25 || want < this.renderedScale * 0.5)) {
        clearTimeout(this.renderTimer);
        this.renderTimer = window.setTimeout(() => void this.renderPdfPage(), 160);
      }
    }
  }

  // ================================================================ undo

  private undo(): void {
    this.editor.closeOverlays();
    const prev = this.history.undo(this.doc.snapshot());
    if (prev === undefined) return this.status('Nothing to undo.');
    this.afterRestore(prev);
  }

  private redo(): void {
    this.editor.closeOverlays();
    const next = this.history.redo(this.doc.snapshot());
    if (next === undefined) return this.status('Nothing to redo.');
    this.afterRestore(next);
  }

  private afterRestore(snap: string): void {
    this.doc.restoreSnapshot(snap);
    this.numCache = null;
    this.editor.select(null);
    this.editor.render();
    this.refreshList(true);
    this.markThumbs();
    this.scheduleSave();
  }

  private clearPage(): void {
    const s = this.editor.surface;
    if (!s || (!s.annotations.length && !s.crop)) return;
    this.editor.closeOverlays();
    this.beginChange();
    s.annotations = [];
    s.crop = undefined;
    this.commitChange();
    this.editor.select(null);
    this.toast('Cleared this page (Ctrl+Z to undo).');
  }

  // ================================================================ keys

  private bindKeys(): void {
    const toolKeys = new Map<string, Tool>();
    for (const t of TOOLS) if (t.key) toolKeys.set(t.key, t.id);
    window.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === 'Enter' || e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        void this.export();
        return;
      }
      if (typing) return;
      const k = e.key.toLowerCase();
      if (mod && k === 'z' && !e.shiftKey) {
        e.preventDefault();
        this.undo();
        return;
      }
      if (mod && ((k === 'z' && e.shiftKey) || k === 'y')) {
        e.preventDefault();
        this.redo();
        return;
      }
      if (e.key === ' ') {
        e.preventDefault();
        this.editor.setModifier('space', true);
        return;
      }
      if (e.key === 'Control' || e.key === 'Meta') {
        this.editor.setModifier('ctrl', true);
        return;
      }
      if (mod || e.altKey) return;
      switch (e.key) {
        case 'Delete':
        case 'Backspace':
          e.preventDefault();
          this.editor.deleteSelected();
          return;
        case 'Enter':
          e.preventDefault();
          this.editor.activateSelection();
          return;
        case 'Escape':
          this.editor.escape();
          return;
        case 'ArrowLeft':
        case 'ArrowRight':
        case 'ArrowUp':
        case 'ArrowDown': {
          if (!this.editor.selectedId) return;
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          this.editor.nudge(dx, dy);
          return;
        }
        case 'PageDown':
          e.preventDefault();
          void this.gotoPage(this.page + 1);
          return;
        case 'PageUp':
          e.preventDefault();
          void this.gotoPage(this.page - 1);
          return;
        case '+':
        case '=':
          this.editor.zoomAt(1.25);
          return;
        case '-':
        case '_':
          this.editor.zoomAt(1 / 1.25);
          return;
        case '0':
          this.editor.fit();
          return;
        case '[':
          this.setSize(this.sizes[this.sizeKind()] - 1);
          return;
        case ']':
          this.setSize(this.sizes[this.sizeKind()] + 1);
          return;
      }
      if (/^[1-8]$/.test(e.key)) {
        this.setColor(Number(e.key) - 1);
        return;
      }
      const tool = toolKeys.get(k);
      if (tool) {
        e.preventDefault();
        this.selectTool(tool);
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === ' ') this.editor.setModifier('space', false);
      if (e.key === 'Control' || e.key === 'Meta') this.editor.setModifier('ctrl', false);
    });
    window.addEventListener('blur', () => {
      this.editor.setModifier('space', false);
      this.editor.setModifier('ctrl', false);
    });
  }

  // ================================================================ PDF

  private desiredScale(): number {
    const s = this.editor.surface;
    if (!s) return 1;
    const dpr = window.devicePixelRatio || 1;
    let sc = Math.max(1, Math.min(this.editor.z * dpr * 1.05, 10));
    const maxPixels = 40e6;
    if (s.width * s.height * sc * sc > maxPixels) sc = Math.sqrt(maxPixels / (s.width * s.height));
    return sc;
  }

  private async renderPdfPage(): Promise<void> {
    if (!this.pdf) return;
    const page = this.page;
    const scale = this.desiredScale();
    try {
      const c = await this.pdf.render(page, scale, undefined, 'display');
      if (page !== this.page) return;
      this.renderedScale = scale;
      this.editor.swapBase(c);
    } catch (e) {
      if (!isCancel(e)) this.toast(`Page ${page} failed to render: ${(e as Error).message}`, 'error');
    }
  }

  async gotoPage(n: number, focus?: Pt): Promise<void> {
    if (!this.pdf) return;
    n = Math.min(Math.max(1, n), this.pdf.numPages);
    if (n === this.page && this.editor.surface?.page === n && !focus) return;
    this.editor.closeOverlays();
    const size = await this.pdf.pageSize(n);
    this.page = n;
    const s = this.doc.ensure(`p${n}`, size.width, size.height, n);
    this.doc.currentKey = s.key;
    this.numCache = null; // single-page numbering follows the page
    const placeholder = document.createElement('canvas');
    placeholder.width = 4;
    placeholder.height = 4;
    const pg = placeholder.getContext('2d')!;
    pg.fillStyle = '#ffffff';
    pg.fillRect(0, 0, 4, 4);
    this.editor.setSurface(s, placeholder);
    this.editor.fit();
    if (focus) {
      this.editor.fitWidth();
      this.editor.centerOn({ x: s.width / 2, y: focus.y });
      this.flashAt(focus);
    }
    this.renderedScale = 0;
    this.ui.pageInput.value = String(n);
    this.ui.statusSrc.textContent = `${this.init?.title ?? ''} · page ${n}/${this.pdf.numPages}`;
    for (const t of this.ui.thumbs.querySelectorAll<HTMLElement>('.thumb')) {
      const on = t.dataset.page === String(n);
      t.classList.toggle('active', on);
      if (on) t.scrollIntoView({ block: 'nearest' });
    }
    this.refreshList(this.singlePage);
    this.vscode.setState({ page: n });
    this.post({ type: 'page', page: n, single: this.singlePage });
    await this.renderPdfPage();
  }

  /**
   * The page a pdf.js viewer showed (LaTeX Workshop's, which reports only zoom and
   * scroll offset). It sat in the same editor group as this panel, so its page column
   * is this panel's size, less its sidebar and scrollbar. Zoom presets depend on that
   * width; a numeric zoom does not.
   */
  private async pageFromViewer(hint: ViewerHint): Promise<number | undefined> {
    const pdf = this.pdf;
    if (!pdf) return undefined;
    try {
      const sb = nativeScrollbarWidth();
      // pdf.js overlays its sidebar instead of narrowing the pages below 840 px.
      const sidebar = hint.sidebarOpen && window.innerWidth > 840 ? LW_SIDEBAR_WIDTH : 0;
      const area = { width: Math.max(100, window.innerWidth - sidebar - sb), height: window.innerHeight };
      const first = await pdf.pageSize(1);
      const layout = viewerLayout(hint, area, first);
      if (!layout) {
        this.post({ type: 'log', level: 'info', message: `viewer layout not followed (zoom ${hint.scale}, scroll mode ${hint.scrollMode}, spread ${hint.spreadMode})` });
        return undefined;
      }
      // Zoomed wider than the column: a horizontal scrollbar shortens it.
      if (Math.floor(first.width * layout.k) > area.width) layout.bottom -= sb;
      const heights: number[] = [];
      let y = 0;
      for (let i = 1; i <= pdf.numPages && y < layout.bottom; i++) {
        const hPt = (await pdf.pageSize(i)).height;
        heights.push(hPt);
        y += pageHeightPx(layout, hPt) + PAGE_GAP;
      }
      const n = mostVisiblePage(layout, heights);
      this.post({
        type: 'log',
        level: 'info',
        message: `viewer zoom ${hint.scale} (${(layout.k * 0.75).toFixed(3)}), scrollTop ${Math.round(hint.scrollTop)}, column ${area.width}x${area.height} -> page ${n ?? '?'}`,
      });
      return n;
    } catch (e) {
      this.post({ type: 'log', level: 'warn', message: `page from viewer failed: ${(e as Error).message}` });
      return undefined;
    }
  }

  private flashAt(p: Pt): void {
    const ring = h('div', 'flash-ring');
    const r = this.ui.viewport.getBoundingClientRect();
    void r;
    const x = this.editor.tx + p.x * this.editor.z;
    const y = this.editor.ty + p.y * this.editor.z;
    ring.style.left = `${x}px`;
    ring.style.top = `${y}px`;
    this.ui.viewport.appendChild(ring);
    setTimeout(() => ring.remove(), 2600);
  }

  private buildThumbs(): void {
    if (!this.pdf) return;
    const box = this.ui.thumbs;
    box.replaceChildren();
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          const n = Number((en.target as HTMLElement).dataset.page);
          if (!this.thumbsDone.has(n) && !this.thumbQueue.includes(n)) this.thumbQueue.push(n);
        }
        void this.pumpThumbs();
      },
      { root: box, rootMargin: '200px' },
    );
    for (let i = 1; i <= this.pdf.numPages; i++) {
      const t = h('div', 'thumb');
      t.dataset.page = String(i);
      const img = h('div', 'thumb-img');
      const lab = h('span', 'thumb-label', String(i));
      t.append(img, lab);
      t.onclick = () => void this.gotoPage(i);
      box.appendChild(t);
      io.observe(t);
    }
  }

  private async pumpThumbs(): Promise<void> {
    if (this.thumbBusy || !this.pdf) return;
    this.thumbBusy = true;
    try {
      while (this.thumbQueue.length) {
        const n = this.thumbQueue.shift()!;
        if (this.thumbsDone.has(n)) continue;
        const size = await this.pdf.pageSize(n);
        const c = await this.pdf.render(n, 104 / size.width);
        const slot = this.ui.thumbs.querySelector(`.thumb[data-page="${n}"] .thumb-img`);
        if (slot) slot.replaceChildren(c);
        this.thumbsDone.add(n);
      }
    } catch {
      // Thumbnails are best effort.
    } finally {
      this.thumbBusy = false;
    }
  }

  private markThumbs(): void {
    if (!this.pdf) return;
    const pages = new Set(this.doc.annotatedPages());
    for (const t of this.ui.thumbs.querySelectorAll<HTMLElement>('.thumb')) {
      t.classList.toggle('has-marks', pages.has(Number(t.dataset.page)));
    }
  }

  // ================================================================ marks list

  refreshList(force = false): void {
    const list = this.ui.marks;
    if (!force && list.contains(document.activeElement)) {
      this.syncListValues();
      return;
    }
    list.replaceChildren();
    const numbers = this.numbers();
    const scope = this.scope();
    let total = 0;
    for (const s of this.doc.ordered()) {
      if (scope !== undefined && s.key !== scope) continue;
      for (const a of s.annotations) {
        list.appendChild(this.markItem(s, a, numbers));
        total++;
      }
    }
    if (scope !== undefined) {
      const others = this.doc.annotatedPages().filter((p) => `p${p}` !== scope);
      if (others.length) {
        const pl = others.length > 1 ? 's' : '';
        list.appendChild(h('li', 'pending', `Page${pl} ${others.join(', ')} also ha${others.length > 1 ? 've' : 's'} marks. Only page ${this.page} is exported; type a page number above to switch.`));
      }
    } else {
      const pending = this.doc.pendingKeys().filter((k) => k !== this.doc.currentKey);
      if (pending.length) {
        const li = h('li', 'pending', `Restored marks on page${pending.length > 1 ? 's' : ''} ${pending.map((k) => k.slice(1)).join(', ')} (open the page to see them).`);
        list.appendChild(li);
      }
      total = this.doc.count();
    }
    this.ui.count.textContent = total ? `(${total})` : '';
    this.ui.empty.hidden = total > 0;
  }

  private markItem(s: Surface, a: Annotation, numbers: Map<string, number>): HTMLLIElement {
    const li = h('li', 'mark');
    li.dataset.id = a.id;
    li.dataset.key = s.key;
    if (a.id === this.editor.selectedId) li.classList.add('selected');
    const head = h('div', 'mark-head');
    const badge = h('span', 'badge-slot');
    const kind = h('span', 'kind', kindLabel(a));
    head.append(badge, kind);
    if (s.page && !this.singlePage) head.appendChild(h('span', 'where', `p. ${s.page}`));
    const del = h('button', 'del', '×');
    del.title = 'Delete mark';
    del.onclick = (ev) => {
      ev.stopPropagation();
      void this.focusMark(s, a.id, false).then(() => this.editor.deleteSelected());
    };
    head.appendChild(del);
    head.onclick = () => void this.focusMark(s, a.id, true);
    const ta = h('textarea', 'mark-note');
    ta.rows = 1;
    const isText = a.kind === 'text' || a.kind === 'callout';
    ta.value = isText ? (a as { text: string }).text : a.note ?? '';
    ta.placeholder = isText ? 'Text' : a.kind === 'pin' ? 'Note for this pin' : 'Add a note (numbers the mark)…';
    ta.addEventListener('focus', () => {
      void this.focusMark(s, a.id, false);
      this.beginChange();
    });
    ta.addEventListener('input', () => {
      if (isText) (a as { text: string }).text = ta.value;
      else a.note = ta.value;
      this.numCache = null;
      this.editor.render();
      this.syncListValues();
      this.autoGrow(ta);
    });
    ta.addEventListener('blur', () => this.commitChange());
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') ta.blur();
    });
    li.append(head, ta);
    this.paintBadge(badge, a, numbers);
    requestAnimationFrame(() => this.autoGrow(ta));
    return li;
  }

  private autoGrow(ta: HTMLTextAreaElement): void {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight + 2, 180)}px`;
  }

  private paintBadge(slot: HTMLElement, a: Annotation, numbers: Map<string, number>): void {
    const num = numbers.get(a.id);
    slot.replaceChildren(Editor.badgeSvg(num ?? '', a.color));
    slot.classList.toggle('unnumbered', num === undefined);
  }

  private syncListValues(): void {
    const numbers = this.numbers();
    for (const li of this.ui.marks.querySelectorAll<HTMLLIElement>('li.mark')) {
      const found = this.doc.find(li.dataset.id ?? '');
      if (!found) continue;
      const a = found.ann;
      const slot = li.querySelector<HTMLElement>('.badge-slot');
      if (slot) this.paintBadge(slot, a, numbers);
      const kind = li.querySelector('.kind');
      if (kind) kind.textContent = kindLabel(a);
      const ta = li.querySelector('textarea');
      if (ta && ta !== document.activeElement) {
        const v = a.kind === 'text' || a.kind === 'callout' ? a.text : a.note ?? '';
        if (ta.value !== v) {
          ta.value = v;
          this.autoGrow(ta);
        }
      }
    }
  }

  private async focusMark(s: Surface, id: string, center: boolean): Promise<void> {
    if (s.key !== this.doc.currentKey && s.page) await this.gotoPage(s.page);
    this.editor.select(id);
    if (center) {
      const a = this.doc.find(id)?.ann;
      if (a) {
        const b = annBounds(a, surfaceUnit(s.width, s.height));
        const vr = this.ui.viewport.getBoundingClientRect();
        const x = this.editor.tx + (b.x + b.w / 2) * this.editor.z;
        const y = this.editor.ty + (b.y + b.h / 2) * this.editor.z;
        if (x < 0 || y < 0 || x > vr.width || y > vr.height) this.editor.centerOn({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
      }
    }
  }

  // ================================================================ images

  private onPaste(e: ClipboardEvent): void {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const it of items) {
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) {
          e.preventDefault();
          void this.addImageFromBlob(f, 'pasted image');
          return;
        }
      }
    }
    this.toast('The clipboard has no image. Copy a screenshot first (Win+Shift+S / Cmd+Ctrl+Shift+4).');
  }

  private onDrop(e: DragEvent): void {
    const files = e.dataTransfer?.files;
    if (!files || !files.length) return;
    e.preventDefault();
    for (const f of files) {
      if (f.type.startsWith('image/')) {
        void this.addImageFromBlob(f, f.name);
        return;
      }
    }
    this.toast('Drop an image file (hold Shift while dragging into VS Code).');
  }

  private async addImageFromBlob(blob: Blob, name: string): Promise<void> {
    try {
      const dataUrl = await blobToDataUrl(blob);
      const img = await loadImg(dataUrl);
      const s = this.editor.surface;
      const blankEmpty = this.init?.kind === 'blank' && !this.blankBaseEl && s && s.annotations.length === 0;
      if (blankEmpty) {
        this.doc.blankBase = dataUrl;
        this.blankBaseEl = img;
        const ns = this.doc.ensure('main', img.naturalWidth, img.naturalHeight);
        this.editor.setSurface(ns, img);
        this.editor.fit();
        this.ui.pasteHint.hidden = true;
        this.ui.canvasGroup.hidden = true;
        this.toast(`Using ${name} (${img.naturalWidth}×${img.naturalHeight}) as the canvas. Start annotating.`, 'ok');
        this.scheduleSave();
        return;
      }
      const key = this.doc.addImage(dataUrl);
      this.editor.insertImageMark(key, img.naturalWidth, img.naturalHeight);
      this.toast(`Placed ${name}. Drag to move, corner handles to resize.`, 'ok');
    } catch (e) {
      this.toast(`Could not read the image: ${(e as Error).message}`, 'error');
    }
  }

  // ================================================================ persistence

  private scheduleSave(): void {
    if (!this.init) return;
    clearTimeout(this.saveTimer);
    this.saveDirty = true;
    this.saveTimer = window.setTimeout(() => this.saveNow(), 500);
  }

  /** Persist the marks now (export, tab hidden, page unload). */
  saveNow(): void {
    clearTimeout(this.saveTimer);
    if (!this.init || !this.saveDirty) return;
    this.saveDirty = false;
    const session = this.doc.toSession(this.canvasSize);
    if (session.blankBase && session.blankBase.length > 12_000_000) session.blankBase = undefined;
    this.post({ type: 'saveSession', sessionKey: this.init.sessionKey, session });
  }

  // ================================================================ export

  private baseFor(s: Surface): BaseSource {
    if (this.pdf && s.page) return { type: 'pdf', page: s.page };
    if (this.init?.kind === 'image' && this.baseEl) return { type: 'image', el: this.baseEl };
    return { type: 'blank', el: this.blankBaseEl ?? undefined };
  }

  private setBusy(on: boolean, label?: string): void {
    this.busy = on;
    for (const b of this.ui.exportButtons) {
      b.disabled = on;
      const span = b.querySelector('span');
      if (span) span.textContent = on ? label ?? 'Exporting…' : 'Export for Claude';
    }
  }

  async export(): Promise<void> {
    if (this.busy || !this.init || !this.editor.surface) return;
    this.editor.closeOverlays();
    this.setBusy(true, 'Rendering…');
    try {
      let surfaces: Surface[];
      if (this.singlePage) {
        surfaces = [this.doc.current()];
      } else {
        if (this.pdf) {
          for (const key of this.doc.pendingKeys()) {
            const n = Number(key.slice(1));
            const sz = await this.pdf.pageSize(n);
            this.doc.ensure(key, sz.width, sz.height, n);
          }
        }
        surfaces = this.doc.ordered().filter((s) => s.annotations.length > 0 || s.crop);
        if (!surfaces.length) surfaces = [this.doc.current()];
      }
      const numbers = this.doc.numbering(this.scope());
      const env: ExportEnv = {
        kind: this.init.kind,
        settings: this.init.settings,
        numbers,
        resolveImage: (src) => this.doc.images.get(src),
        baseFor: (s) => this.baseFor(s),
        pdf: this.pdf,
      };
      const out: ExportSurface[] = [];
      for (const s of surfaces) {
        this.setBusy(true, s.page ? `Rendering page ${s.page}…` : 'Rendering…');
        out.push(await exportSurface(s, env));
      }
      const payload: ExportPayload = {
        kind: this.init.kind,
        instruction: this.doc.instruction.trim(),
        label: this.doc.label.trim(),
        pageCount: this.pdf?.numPages,
        canvasSize: this.init.kind === 'blank' && !this.blankBaseEl ? this.canvasSize : undefined,
        surfaces: out,
      };
      this.setBusy(true, 'Saving…');
      // ArrayBuffers are the most reliable binary type on the webview wire.
      for (const s of payload.surfaces) {
        s.png = toArrayBuffer(toBytes(s.png));
        if (s.clean) s.clean = toArrayBuffer(toBytes(s.clean));
        for (const c of s.crops) c.png = toArrayBuffer(toBytes(c.png));
      }
      this.post({ type: 'export', payload });
      this.saveDirty = true;
      this.saveNow();
    } catch (e) {
      this.setBusy(false);
      this.toast(`Export failed: ${(e as Error).message}`, 'error', 10000);
      this.post({ type: 'log', level: 'error', message: `export failed: ${(e as Error).stack ?? e}` });
    }
  }

  private onExportResult(msg: ExportResultMessage): void {
    this.setBusy(false);
    if (!msg.ok) {
      this.toast(msg.message, 'error', 10000);
      return;
    }
    this.toast(msg.message, 'ok', 6000);
    const box = this.ui.lastExport;
    box.replaceChildren();
    box.appendChild(h('div', 'muted', `Last export · ${new Date().toLocaleTimeString()}`));
    for (const f of msg.files ?? []) {
      const d = h('div', 'file');
      d.textContent = f;
      d.title = f;
      box.appendChild(d);
    }
  }
}

export function countNumbered(anns: Annotation[]): number {
  return anns.filter(isNumbered).length;
}
