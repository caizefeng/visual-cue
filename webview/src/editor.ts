// Interactive canvas: zoom/pan, drawing tools, selection, handles, inline
// text editing and note pop-ups.

import type { Annotation, CalloutAnn, LineAnn, MoveAnn, Pt, Rect, RectAnn, TextAnn } from '../../shared/protocol';
import {
  distToPolyline,
  distToRectEdge,
  distToSegment,
  normRect,
  rectContains,
  simplify,
  snapAngle,
  squareEnd,
  translate,
} from './geom';
import type { DocModel, Surface } from './model';
import {
  annBounds,
  calloutLayout,
  el,
  renderAnnotation,
  renderBadge,
  surfaceUnit,
  textLayout,
  RenderCtx,
  SVG_NS,
  CALLOUT_WEIGHT,
  TEXT_WEIGHT,
} from './render';
import { FONT_FAMILY, fontMetrics } from './text';

export type Tool =
  | 'select'
  | 'pan'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'darrow'
  | 'line'
  | 'move'
  | 'pen'
  | 'highlighter'
  | 'text'
  | 'callout'
  | 'pin'
  | 'crop';

export const SIZE_NAMES = ['S', 'M', 'L', 'XL'];
const STROKE = [2, 4, 7, 12];
const HIGHLIGHT = [8, 14, 22, 34];
const FONT = [14, 20, 28, 40];

/** Line width, highlighter width and text size are chosen separately (S/M/L/XL each). */
export type SizeKind = 'stroke' | 'highlight' | 'text';
/** Thin lines, but a highlighter that covers a line of text and readable text. */
export const DEFAULT_SIZES: Readonly<Record<SizeKind, number>> = { stroke: 0, highlight: 1, text: 1 };

export function sizeKindOfTool(t: Tool): SizeKind | undefined {
  switch (t) {
    case 'highlighter':
      return 'highlight';
    case 'text':
    case 'callout':
    case 'pin':
      return 'text';
    case 'rect':
    case 'ellipse':
    case 'arrow':
    case 'darrow':
    case 'line':
    case 'move':
    case 'pen':
      return 'stroke';
    default:
      return undefined;
  }
}

/** The S/M/L/XL step closest to a mark's own size (`unit`: its surface's), if it has one. */
export function sizeIndexOf(a: Annotation, unit: number): number | undefined {
  let v: number;
  let steps: number[];
  switch (a.kind) {
    case 'image':
      return undefined;
    case 'highlighter':
      [v, steps] = [a.width, HIGHLIGHT];
      break;
    case 'text':
    case 'callout':
      [v, steps] = [a.fontSize, FONT];
      break;
    case 'pin':
      [v, steps] = [a.r / 0.62, FONT];
      break;
    default:
      [v, steps] = [a.width, STROKE];
  }
  const x = v / unit;
  let best = 0;
  for (let i = 1; i < steps.length; i++) if (Math.abs(steps[i] - x) < Math.abs(steps[best] - x)) best = i;
  return best;
}

/** Marks with a dashed style option. */
export function isDashable(a: Annotation): a is RectAnn | LineAnn {
  return a.kind === 'rect' || a.kind === 'ellipse' || a.kind === 'line' || a.kind === 'arrow';
}

export function sizeKindOf(a: Annotation): SizeKind | undefined {
  switch (a.kind) {
    case 'highlighter':
      return 'highlight';
    case 'text':
    case 'callout':
    case 'pin':
      return 'text';
    case 'image':
      return undefined;
    default:
      return 'stroke';
  }
}

export interface EditorHost {
  readonly doc: DocModel;
  numbers(): Map<string, number>;
  beginChange(): void;
  /** `mergeKey`: repeats of one action (nudges of a mark) within a second make one undo step. */
  commitChange(mergeKey?: string): void;
  /** Something changed while dragging/typing (cheap refresh of side panels). */
  liveChanged(): void;
  selectionChanged(id: string | null): void;
  resolveImage(src: string): string | undefined;
  status(msg: string): void;
  viewChanged(): void;
  style(): { color: string; size: Record<SizeKind, number>; dash: boolean };
}

type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'p1' | 'p2' | 'anchor' | 'cw' | 'dest';

/** Selection id of the export region (crop). */
export const CROP_ID = '__crop__';

/** `dismiss`: the press also closed a note or the text being typed; as a plain click it does nothing more. */
type Drag =
  | { mode: 'pan'; sx: number; sy: number; tx0: number; ty0: number }
  | { mode: 'draw'; ann: Annotation; start: Pt; moved: boolean; sx: number; sy: number; dismiss: boolean }
  | { mode: 'move'; id: string; start: Pt; orig: Annotation; moved: boolean; sx: number; sy: number }
  | { mode: 'handle'; id: string; handle: HandleId; start: Pt; orig: Annotation | Rect; moved: boolean }
  | { mode: 'crop'; start: Pt; moved: boolean; sx: number; sy: number; orig?: Rect; dismiss: boolean }
  | { mode: 'moveCrop'; start: Pt; orig: Rect };

export class Editor {
  z = 1;
  tx = 0;
  ty = 0;
  tool: Tool = 'rect';
  selectedId: string | null = null;
  surface: Surface | null = null;
  /** True once the user zoomed/panned manually (resize then keeps the view). */
  userView = false;

  private readonly stage: HTMLDivElement;
  private readonly baseHost: HTMLDivElement;
  private readonly svg: SVGSVGElement;
  private readonly gAnn: SVGGElement;
  private readonly gCrop: SVGGElement;
  private readonly gDraft: SVGGElement;
  private readonly gSel: SVGGElement;
  private readonly textEditor: HTMLTextAreaElement;
  private readonly notePopup: HTMLDivElement;
  private readonly noteText: HTMLTextAreaElement;
  private readonly noteTitle: HTMLSpanElement;
  private readonly noteBadge: HTMLSpanElement;

  private drag: Drag | null = null;
  private spaceDown = false;
  private ctrlDown = false;
  private editing: { id: string; isNew: boolean } | null = null;
  private noteFor: string | null = null;
  private pendingMove: { id: string; shift: boolean } | null = null;
  private lastPointer: Pt | null = null;

  constructor(
    private readonly vp: HTMLDivElement,
    private readonly host: EditorHost,
  ) {
    this.stage = document.createElement('div');
    this.stage.className = 'stage';
    this.baseHost = document.createElement('div');
    this.baseHost.className = 'base';
    this.stage.appendChild(this.baseHost);
    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.classList.add('overlay');
    this.gAnn = el('g', { class: 'anns' }, this.svg);
    this.gCrop = el('g', { class: 'crop' }, this.svg);
    this.gDraft = el('g', { class: 'draft' }, this.svg);
    this.gSel = el('g', { class: 'sel' }, this.svg);
    this.stage.appendChild(this.svg);
    vp.appendChild(this.stage);

    this.textEditor = document.createElement('textarea');
    this.textEditor.className = 'inline-editor';
    this.textEditor.spellcheck = true;
    this.textEditor.hidden = true;
    vp.appendChild(this.textEditor);

    this.notePopup = document.createElement('div');
    this.notePopup.className = 'note-popup';
    this.notePopup.hidden = true;
    this.notePopup.innerHTML =
      '<div class="note-head"><span class="note-badge"></span><span class="note-title"></span>' +
      '<button class="note-done" title="Done (Ctrl+Enter)">Done</button></div>' +
      '<textarea rows="3" placeholder="What should change here? (Ctrl+Enter to finish)"></textarea>';
    vp.appendChild(this.notePopup);
    this.noteText = this.notePopup.querySelector('textarea')!;
    this.noteTitle = this.notePopup.querySelector('.note-title')!;
    this.noteBadge = this.notePopup.querySelector('.note-badge')!;

    vp.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    vp.addEventListener('pointermove', (e) => this.onPointerMove(e));
    vp.addEventListener('pointerup', (e) => this.onPointerUp(e));
    vp.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    vp.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    vp.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    vp.addEventListener('contextmenu', (e) => e.preventDefault());

    this.textEditor.addEventListener('input', () => this.onTextInput());
    this.textEditor.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        e.stopPropagation();
        this.commitTextEdit();
      }
    });
    // Clicking elsewhere finishes the text; the focus stays where the user clicked.
    this.textEditor.addEventListener('blur', (e) => this.commitTextEdit(e.relatedTarget));
    this.textEditor.addEventListener('pointerdown', (e) => e.stopPropagation());

    this.noteText.addEventListener('input', () => this.onNoteInput());
    this.noteText.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        e.stopPropagation();
        this.closeNote();
      }
    });
    // Focus moved to another control (a card's note, the Request box, the toolbar): the
    // note is done. Not when the window merely lost focus (relatedTarget null).
    this.notePopup.addEventListener('focusout', (e) => {
      const next = e.relatedTarget;
      if (this.noteFor && next instanceof Node && !this.notePopup.contains(next)) this.closeNote(next);
    });
    // A click on the pop-up's own frame would hand the focus to the canvas (the nearest
    // focusable ancestor) and close it: keep the focus in the note instead.
    this.notePopup.addEventListener('mousedown', (e) => {
      if (e.target !== this.noteText && !(e.target as Element).closest('button')) e.preventDefault();
    });
    this.notePopup.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.notePopup.querySelector('.note-done')!.addEventListener('click', () => this.closeNote());

    new ResizeObserver(() => {
      if (!this.userView) this.fit();
      else this.applyTransform();
    }).observe(vp);
  }

  // ---------------------------------------------------------------- surface

  get unit(): number {
    return this.surface ? surfaceUnit(this.surface.width, this.surface.height) : 1;
  }

  setSurface(surface: Surface, base: HTMLCanvasElement | HTMLImageElement | null, grid = false): void {
    this.closeOverlays();
    this.surface = surface;
    this.selectedId = null;
    this.pendingMove = null;
    this.stage.style.width = `${surface.width}px`;
    this.stage.style.height = `${surface.height}px`;
    this.svg.setAttribute('viewBox', `0 0 ${surface.width} ${surface.height}`);
    this.svg.setAttribute('width', String(surface.width));
    this.svg.setAttribute('height', String(surface.height));
    this.setBase(base, grid);
    this.render();
    this.host.selectionChanged(null);
  }

  setBase(base: HTMLCanvasElement | HTMLImageElement | null, grid = false): void {
    this.baseHost.replaceChildren();
    this.baseHost.classList.toggle('grid', grid);
    this.baseHost.classList.toggle('blank', !base);
    if (base) {
      base.classList.add('base-el');
      this.baseHost.appendChild(base);
    }
  }

  /** Replace the base element without resetting the view (PDF re-render at a new zoom). */
  swapBase(base: HTMLCanvasElement): void {
    base.classList.add('base-el');
    this.baseHost.replaceChildren(base);
  }

  // ---------------------------------------------------------------- view

  fit(): void {
    if (!this.surface) return;
    const r = this.vp.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    const pad = 24;
    const z = Math.min((r.width - 2 * pad) / this.surface.width, (r.height - 2 * pad) / this.surface.height);
    this.z = Math.max(0.02, Math.min(z, 8));
    this.tx = (r.width - this.surface.width * this.z) / 2;
    this.ty = (r.height - this.surface.height * this.z) / 2;
    this.userView = false;
    this.applyTransform();
  }

  fitWidth(): void {
    if (!this.surface) return;
    const r = this.vp.getBoundingClientRect();
    this.z = Math.max(0.02, (r.width - 48) / this.surface.width);
    this.tx = 24;
    this.ty = 24;
    this.userView = true;
    this.applyTransform();
  }

  zoomAt(factor: number, cx?: number, cy?: number): void {
    const r = this.vp.getBoundingClientRect();
    const px = cx === undefined ? r.width / 2 : cx - r.left;
    const py = cy === undefined ? r.height / 2 : cy - r.top;
    const nz = Math.max(0.02, Math.min(this.z * factor, 40));
    this.tx = px - ((px - this.tx) * nz) / this.z;
    this.ty = py - ((py - this.ty) * nz) / this.z;
    this.z = nz;
    this.userView = true;
    this.applyTransform();
  }

  /** Centre the view on a document point at a given zoom. */
  centerOn(p: Pt, z?: number): void {
    const r = this.vp.getBoundingClientRect();
    if (z) this.z = z;
    this.tx = r.width / 2 - p.x * this.z;
    this.ty = r.height / 2 - p.y * this.z;
    this.userView = true;
    this.applyTransform();
  }

  private applyTransform(): void {
    this.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.z})`;
    this.renderSelection();
    this.renderCrop();
    if (this.editing) this.positionTextEditor();
    if (this.noteFor) this.positionNote();
    this.host.viewChanged();
  }

  toDoc(clientX: number, clientY: number): Pt {
    const r = this.vp.getBoundingClientRect();
    return { x: (clientX - r.left - this.tx) / this.z, y: (clientY - r.top - this.ty) / this.z };
  }

  private toScreen(p: Pt): Pt {
    return { x: this.tx + p.x * this.z, y: this.ty + p.y * this.z };
  }

  // ---------------------------------------------------------------- style

  private strokeWidth(sizeIdx = this.host.style().size.stroke): number {
    return STROKE[sizeIdx] * this.unit;
  }

  private highlightWidth(): number {
    return HIGHLIGHT[this.host.style().size.highlight] * this.unit;
  }

  fontSize(sizeIdx = this.host.style().size.text): number {
    return FONT[sizeIdx] * this.unit;
  }

  /** Border of a comment box: follows its text size. */
  private calloutBorder(): number {
    return Math.max(this.strokeWidth(this.host.style().size.text) * 0.6, this.unit);
  }

  /** Apply the current colour/size/dash to the selected annotation. */
  applyStyleToSelection(what: 'color' | 'size' | 'dash'): void {
    const a = this.selected();
    if (!a) return;
    // While drawing, style buttons prepare the next mark; they restyle the
    // selected mark only in Select mode (or with Ctrl held).
    if (!this.handlesLive()) {
      this.host.status('Style set for new marks. To restyle an existing mark, select it in Select mode (V) first.');
      return;
    }
    const st = this.host.style();
    this.host.beginChange();
    if (what === 'color') a.color = st.color;
    if (what === 'size') {
      if ('fontSize' in a) {
        const ratio = this.fontSize() / a.fontSize;
        a.fontSize = this.fontSize();
        if (a.kind === 'callout') {
          a.w *= ratio;
          a.width = this.calloutBorder();
        }
      } else if (a.kind === 'pin') {
        a.r = this.fontSize() * 0.62;
      } else if (a.kind === 'highlighter') {
        a.width = this.highlightWidth();
      } else if ('width' in a) {
        a.width = this.strokeWidth();
      }
    }
    if (what === 'dash' && isDashable(a)) a.dash = st.dash;
    this.host.commitChange();
  }

  // ---------------------------------------------------------------- tools

  setTool(t: Tool): void {
    if (this.pendingMove) this.cancelPendingMove();
    this.tool = t;
    this.updateCursor();
    this.renderCrop();
    this.renderSelection();
    this.host.status(this.toolHint());
  }

  /** What the current tool does (the status line when nothing is selected). */
  toolHint(): string {
    const hints: Record<Tool, string> = {
      select: 'Click a mark to select it, drag to move it. Enter adds a note, Delete removes it.',
      pan: 'Drag to pan. Ctrl+wheel zooms.',
      rect: 'Drag to draw a box. Shift: square. Enter on the new box adds a note.',
      ellipse: 'Drag to draw an ellipse. Shift: circle.',
      arrow: 'Drag to draw an arrow. Shift snaps to 15°.',
      darrow: 'Drag to draw a double-headed (dimension/spacing) arrow. Shift snaps to 15°.',
      line: 'Drag to draw a line (use dashed style for alignment guides). Shift snaps to 15°.',
      move: 'Drag a box around what should move, then click where it should go (Shift: straight).',
      pen: 'Draw freehand. Shift: straight stroke.',
      highlighter: 'Highlight freehand. Shift: straight stroke.',
      text: 'Click to place text. Ctrl+Enter or Esc to finish.',
      callout: 'Press on the point of interest and drag to where the comment box should sit.',
      pin: 'Click to drop a numbered pin and type its note.',
      crop: 'Drag to choose the exported region. Drag inside it to move it.',
    };
    return hints[this.tool];
  }

  setModifier(key: 'space' | 'ctrl', down: boolean): void {
    if (key === 'space') this.spaceDown = down;
    else if (this.ctrlDown !== down) {
      this.ctrlDown = down;
      this.renderSelection();
    }
    this.updateCursor();
  }

  /** Resize handles respond only in Select mode (or with Ctrl held), so drawing next to a mark never grabs it. */
  private handlesLive(e?: { ctrlKey: boolean; metaKey: boolean }): boolean {
    return this.tool === 'select' || this.ctrlDown || !!e?.ctrlKey || !!e?.metaKey;
  }

  private updateCursor(): void {
    let c = 'crosshair';
    if (this.spaceDown || this.tool === 'pan') c = this.drag?.mode === 'pan' ? 'grabbing' : 'grab';
    else if (this.tool === 'select' || this.ctrlDown) c = 'default';
    else if (this.tool === 'text') c = 'text';
    this.vp.style.cursor = c;
  }

  // ---------------------------------------------------------------- selection

  selected(): Annotation | undefined {
    if (!this.surface || !this.selectedId) return undefined;
    return this.surface.annotations.find((a) => a.id === this.selectedId);
  }

  select(id: string | null): void {
    // A note pop-up belongs to one mark: selecting another one finishes it.
    if (this.noteFor && this.noteFor !== id) this.closeNote();
    this.selectedId = id;
    this.renderSelection();
    this.renderCrop();
    this.host.selectionChanged(id);
  }

  deleteSelected(): void {
    if (!this.surface) return;
    // First: closing an editor can remove marks (an empty text, an unfinished move),
    // so the index is looked up afterwards.
    this.closeOverlays();
    if (this.selectedId === CROP_ID) {
      if (!this.surface.crop) return;
      this.host.beginChange();
      this.surface.crop = undefined;
      this.host.commitChange();
      this.select(null);
      this.host.status('Export region removed (Ctrl+Z to undo).');
      return;
    }
    const idx = this.surface.annotations.findIndex((a) => a.id === this.selectedId);
    if (idx < 0) return;
    this.host.beginChange();
    const [gone] = this.surface.annotations.splice(idx, 1);
    this.host.commitChange();
    this.select(null);
    this.host.status(`${kindLabel(gone)} deleted (Ctrl+Z to undo).`);
  }

  nudge(dx: number, dy: number): void {
    const a = this.selected();
    if (!a) return;
    this.host.beginChange();
    translate(a, dx / this.z, dy / this.z);
    this.host.commitChange(`nudge:${a.id}`); // a held arrow key: one undo step
  }

  /** Enter on a selection: edit text, or open the note pop-up. */
  activateSelection(): void {
    const a = this.selected();
    if (!a) return;
    if (a.kind === 'text' || a.kind === 'callout') this.startTextEdit(a, false);
    else this.openNote(a.id);
  }

  // ---------------------------------------------------------------- rendering

  render(): void {
    if (!this.surface) return;
    const ctx = this.renderCtx();
    this.gAnn.replaceChildren();
    for (const a of this.surface.annotations) renderAnnotation(this.gAnn, a, ctx);
    this.renderSelection();
    this.renderCrop();
  }

  private renderCtx(): RenderCtx {
    return {
      unit: this.unit,
      numbers: this.host.numbers(),
      editingId: this.editing?.id,
      resolveImage: (s) => this.host.resolveImage(s),
    };
  }

  private renderDraft(a: Annotation | null): void {
    this.gDraft.replaceChildren();
    if (a) renderAnnotation(this.gDraft, a, { ...this.renderCtx(), numbers: new Map() });
  }

  private renderSelection(): void {
    this.gSel.replaceChildren();
    const a = this.selected();
    if (!a || !this.surface) return;
    const b = annBounds(a, this.unit);
    const pad = 4 / this.z;
    el(
      'rect',
      {
        x: b.x - pad,
        y: b.y - pad,
        width: b.w + 2 * pad,
        height: b.h + 2 * pad,
        fill: 'none',
        stroke: '#1E88E5',
        'stroke-width': 1.5 / this.z,
        'stroke-dasharray': `${5 / this.z} ${4 / this.z}`,
        'pointer-events': 'none',
      },
      this.gSel,
    );
    if (!this.handlesLive()) return;
    for (const h of this.handlesFor(a)) this.drawHandle(h.x, h.y, h.id === 'dest' || h.id === 'anchor');
  }

  private drawHandle(x: number, y: number, round: boolean): void {
    const r = 5 / this.z;
    if (round) {
      el('circle', { cx: x, cy: y, r: r * 1.1, fill: '#ffffff', stroke: '#1E88E5', 'stroke-width': 1.5 / this.z }, this.gSel);
    } else {
      el('rect', { x: x - r, y: y - r, width: 2 * r, height: 2 * r, fill: '#ffffff', stroke: '#1E88E5', 'stroke-width': 1.5 / this.z }, this.gSel);
    }
  }

  private renderCrop(): void {
    this.gCrop.replaceChildren();
    const s = this.surface;
    if (!s || !s.crop) return;
    const c = s.crop;
    el(
      'path',
      {
        d: `M0 0H${s.width}V${s.height}H0Z M${c.x} ${c.y}v${c.h}h${c.w}v${-c.h}Z`,
        fill: 'rgba(20,20,20,0.45)',
        'fill-rule': 'evenodd',
        'pointer-events': 'none',
      },
      this.gCrop,
    );
    const sw = 1.5 / this.z;
    el('rect', { x: c.x, y: c.y, width: c.w, height: c.h, fill: 'none', stroke: '#ffffff', 'stroke-width': sw }, this.gCrop);
    el(
      'rect',
      { x: c.x, y: c.y, width: c.w, height: c.h, fill: 'none', stroke: '#000000', 'stroke-width': sw, 'stroke-dasharray': `${6 / this.z} ${6 / this.z}` },
      this.gCrop,
    );
    if (this.tool === 'crop' || this.selectedId === CROP_ID) {
      for (const h of rectHandles(c)) {
        const r = 5 / this.z;
        el('rect', { x: h.x - r, y: h.y - r, width: 2 * r, height: 2 * r, fill: '#ffffff', stroke: '#000000', 'stroke-width': sw }, this.gCrop);
      }
    }
  }

  // ---------------------------------------------------------------- hit testing

  private hitTest(p: Pt): Annotation | undefined {
    if (!this.surface) return undefined;
    const tol = 6 / this.z;
    const anns = this.surface.annotations;
    for (let i = anns.length - 1; i >= 0; i--) {
      const a = anns[i];
      if (this.hits(a, p, tol)) return a;
    }
    return undefined;
  }

  private hits(a: Annotation, p: Pt, tol: number): boolean {
    switch (a.kind) {
      case 'rect': {
        const r = { x: a.x, y: a.y, w: a.w, h: a.h };
        if (a.w < tol * 4 || a.h < tol * 4) return rectContains(r, p, tol);
        return distToRectEdge(p, r) <= tol + a.width / 2;
      }
      case 'ellipse': {
        const rx = a.w / 2;
        const ry = a.h / 2;
        if (rx < tol * 2 || ry < tol * 2) return rectContains({ x: a.x, y: a.y, w: a.w, h: a.h }, p, tol);
        const d = Math.hypot((p.x - a.x - rx) / rx, (p.y - a.y - ry) / ry);
        return Math.abs(d - 1) * Math.min(rx, ry) <= tol + a.width / 2;
      }
      case 'move': {
        const src = { x: a.x, y: a.y, w: a.w, h: a.h };
        const dst = { x: a.x + a.dx, y: a.y + a.dy, w: a.w, h: a.h };
        return distToRectEdge(p, src) <= tol + a.width / 2 || rectContains(dst, p, tol);
      }
      case 'line':
      case 'arrow':
        return distToSegment(p, { x: a.x1, y: a.y1 }, { x: a.x2, y: a.y2 }) <= tol + a.width / 2;
      case 'pen':
      case 'highlighter':
        return distToPolyline(p, a.pts) <= tol + a.width / 2;
      case 'text':
      case 'image':
        return rectContains(annBounds(a, this.unit), p, tol);
      case 'callout': {
        const l = calloutLayout(a);
        if (rectContains(l.box, p, tol)) return true;
        if (Math.hypot(p.x - a.ax, p.y - a.ay) <= tol + a.width * 2) return true;
        return !!l.leader && distToSegment(p, { x: a.ax, y: a.ay }, l.leader) <= tol + a.width / 2;
      }
      case 'pin':
        return Math.hypot(p.x - a.x, p.y - a.y) <= a.r + tol;
    }
  }

  private handlesFor(a: Annotation): { id: HandleId; x: number; y: number }[] {
    switch (a.kind) {
      case 'rect':
      case 'ellipse':
      case 'image':
        return rectHandles({ x: a.x, y: a.y, w: a.w, h: a.h });
      case 'move':
        return [
          ...rectHandles({ x: a.x, y: a.y, w: a.w, h: a.h }),
          { id: 'dest', x: a.x + a.dx + a.w / 2, y: a.y + a.dy + a.h / 2 },
        ];
      case 'line':
      case 'arrow':
        return [
          { id: 'p1', x: a.x1, y: a.y1 },
          { id: 'p2', x: a.x2, y: a.y2 },
        ];
      case 'callout': {
        const l = calloutLayout(a);
        return [
          { id: 'anchor', x: a.ax, y: a.ay },
          { id: 'cw', x: l.box.x + l.box.w, y: l.box.y + l.box.h / 2 },
        ];
      }
      default:
        return [];
    }
  }

  private hitHandle(p: Pt, live: boolean): { id: string; handle: HandleId } | undefined {
    if (!this.surface) return undefined;
    const tol = 8 / this.z;
    if (this.surface.crop && (this.tool === 'crop' || this.selectedId === CROP_ID)) {
      for (const h of rectHandles(this.surface.crop)) {
        if (Math.abs(p.x - h.x) <= tol && Math.abs(p.y - h.y) <= tol) return { id: CROP_ID, handle: h.id };
      }
    }
    const a = this.selected();
    if (!a || !live) return undefined;
    for (const h of this.handlesFor(a)) {
      if (Math.abs(p.x - h.x) <= tol && Math.abs(p.y - h.y) <= tol) return { id: a.id, handle: h.id };
    }
    return undefined;
  }

  // ---------------------------------------------------------------- pointer

  private onPointerDown(e: PointerEvent): void {
    if (!this.surface) return;
    // A press while text or a note is open finishes it. As a drag it then does what it
    // does (draws, moves, pans): the first drag after a note isn't lost. As a plain
    // click it only closes (`dismiss`), so no stray mark appears.
    const dismiss = !!this.editing || !!this.noteFor;
    if (this.editing) this.commitTextEdit();
    if (this.noteFor) this.closeNote();
    this.vp.focus({ preventScroll: true });
    const panning = e.button === 1 || (e.button === 0 && (this.spaceDown || this.tool === 'pan'));
    if (panning) {
      e.preventDefault();
      this.vp.setPointerCapture(e.pointerId);
      this.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, tx0: this.tx, ty0: this.ty };
      this.updateCursor();
      return;
    }
    if (e.button !== 0) return;
    this.vp.setPointerCapture(e.pointerId);
    const p = this.toDoc(e.clientX, e.clientY);

    if (this.pendingMove) {
      this.finishPendingMove(p, e.shiftKey);
      return;
    }

    const h = this.hitHandle(p, this.handlesLive(e));
    if (h) {
      const orig = h.id === CROP_ID ? { ...this.surface.crop! } : structuredClone(this.selected()!);
      this.host.beginChange();
      this.drag = { mode: 'handle', id: h.id, handle: h.handle, start: p, orig, moved: false };
      return;
    }

    const tool = this.ctrlDown || e.ctrlKey || e.metaKey ? 'select' : this.tool;
    switch (tool) {
      case 'select': {
        const hit = this.hitTest(p);
        if (hit) {
          this.select(hit.id);
          this.host.beginChange();
          this.drag = { mode: 'move', id: hit.id, start: p, orig: structuredClone(hit), moved: false, sx: e.clientX, sy: e.clientY };
        } else if (this.surface.crop && rectContains(this.surface.crop, p)) {
          this.select(CROP_ID);
        } else if (!dismiss) {
          this.select(null);
        }
        return;
      }
      case 'crop': {
        if (this.surface.crop && rectContains(this.surface.crop, p)) {
          this.host.beginChange();
          this.drag = { mode: 'moveCrop', start: p, orig: { ...this.surface.crop } };
        } else {
          this.host.beginChange();
          const orig = this.surface.crop ? { ...this.surface.crop } : undefined;
          this.drag = { mode: 'crop', start: p, moved: false, sx: e.clientX, sy: e.clientY, orig, dismiss };
        }
        return;
      }
      case 'text': {
        const hit = this.hitTest(p);
        if (hit && (hit.kind === 'text' || hit.kind === 'callout')) {
          this.select(hit.id);
          this.startTextEdit(hit, false);
          return;
        }
        if (dismiss) return;
        const fs = this.fontSize();
        const m = fontMetrics(fs, TEXT_WEIGHT);
        const a: TextAnn = {
          id: this.host.doc.newId(),
          kind: 'text',
          x: p.x,
          y: p.y - m.lineHeight / 2,
          text: '',
          fontSize: fs,
          color: this.host.style().color,
        };
        this.host.beginChange();
        this.surface.annotations.push(a);
        this.select(a.id);
        this.startTextEdit(a, true);
        return;
      }
      case 'pin': {
        const hit = this.hitTest(p);
        if (hit && hit.kind === 'pin') {
          this.select(hit.id);
          this.host.beginChange();
          this.drag = { mode: 'move', id: hit.id, start: p, orig: structuredClone(hit), moved: false, sx: e.clientX, sy: e.clientY };
          return;
        }
        if (dismiss) return;
        const a: Annotation = {
          id: this.host.doc.newId(),
          kind: 'pin',
          x: p.x,
          y: p.y,
          r: this.fontSize() * 0.62,
          color: this.host.style().color,
          note: '',
        };
        this.host.beginChange();
        this.surface.annotations.push(a);
        this.host.commitChange();
        this.select(a.id);
        this.openNote(a.id);
        return;
      }
      default: {
        const a = this.newDraft(tool, p);
        if (!a) return;
        this.drag = { mode: 'draw', ann: a, start: p, moved: false, sx: e.clientX, sy: e.clientY, dismiss };
        this.renderDraft(a);
      }
    }
  }

  private newDraft(tool: Tool, p: Pt): Annotation | null {
    const id = this.host.doc.newId();
    const color = this.host.style().color;
    const width = this.strokeWidth();
    const dash = this.host.style().dash;
    switch (tool) {
      case 'rect':
      case 'ellipse':
        return { id, kind: tool, x: p.x, y: p.y, w: 0, h: 0, width, color, dash };
      case 'move':
        return { id, kind: 'move', x: p.x, y: p.y, w: 0, h: 0, dx: 0, dy: 0, width, color };
      case 'line':
        return { id, kind: 'line', x1: p.x, y1: p.y, x2: p.x, y2: p.y, width, color, dash };
      case 'arrow':
      case 'darrow':
        return { id, kind: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y, width, color, dash, heads: tool === 'darrow' ? 'both' : 'end' };
      case 'pen':
        return { id, kind: 'pen', pts: [p.x, p.y], width, color };
      case 'highlighter':
        return { id, kind: 'highlighter', pts: [p.x, p.y], width: this.highlightWidth(), color: color === '#E53935' ? '#FDD835' : color };
      case 'callout': {
        const fs = this.fontSize();
        const w = Math.min(this.surface!.width * 0.4, fs * 16);
        return { id, kind: 'callout', ax: p.x, ay: p.y, x: p.x, y: p.y, w, text: '', fontSize: fs, width: this.calloutBorder(), color };
      }
      default:
        return null;
    }
  }

  private onPointerMove(e: PointerEvent): void {
    const p = this.toDoc(e.clientX, e.clientY);
    this.lastPointer = p;
    if (this.pendingMove && !this.drag) {
      this.updatePendingMove(p, e.shiftKey);
      return;
    }
    const d = this.drag;
    if (!d || !this.surface) return;
    switch (d.mode) {
      case 'pan':
        this.tx = d.tx0 + (e.clientX - d.sx);
        this.ty = d.ty0 + (e.clientY - d.sy);
        this.userView = true;
        this.applyTransform();
        return;
      case 'draw': {
        if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
        d.moved = true;
        this.updateDraft(d.ann, d.start, p, e);
        this.renderDraft(d.ann);
        return;
      }
      case 'move': {
        if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
        d.moved = true;
        const a = this.surface.annotations.find((x) => x.id === d.id);
        if (!a) return;
        let dx = p.x - d.start.x;
        let dy = p.y - d.start.y;
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const fresh = structuredClone(d.orig);
        translate(fresh, dx, dy);
        Object.assign(a, fresh);
        this.render();
        this.host.liveChanged();
        return;
      }
      case 'handle': {
        d.moved = true;
        if (d.id === CROP_ID) {
          this.surface.crop = this.clampToSurface(resizeRect(d.orig as Rect, d.handle, p, e.shiftKey));
          this.renderCrop();
          return;
        }
        const a = this.surface.annotations.find((x) => x.id === d.id);
        if (!a) return;
        applyHandle(a, d.orig as Annotation, d.handle, p, d.start, e.shiftKey);
        this.render();
        this.host.liveChanged();
        return;
      }
      case 'crop': {
        if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
        d.moved = true;
        const end = e.shiftKey ? squareEnd(d.start, p) : p;
        this.surface.crop = this.clampToSurface(normRect(d.start.x, d.start.y, end.x, end.y));
        this.renderCrop();
        return;
      }
      case 'moveCrop': {
        const o = d.orig;
        const s = this.surface;
        const nx = Math.max(0, Math.min(s.width - o.w, o.x + p.x - d.start.x));
        const ny = Math.max(0, Math.min(s.height - o.h, o.y + p.y - d.start.y));
        s.crop = { x: nx, y: ny, w: o.w, h: o.h };
        this.renderCrop();
        return;
      }
    }
  }

  private updateDraft(a: Annotation, start: Pt, p: Pt, e: PointerEvent): void {
    switch (a.kind) {
      case 'rect':
      case 'ellipse':
      case 'move': {
        const end = e.shiftKey ? squareEnd(start, p) : p;
        Object.assign(a, normRect(start.x, start.y, end.x, end.y));
        break;
      }
      case 'line':
      case 'arrow': {
        const end = e.shiftKey ? snapAngle(start, p) : p;
        a.x2 = end.x;
        a.y2 = end.y;
        break;
      }
      case 'pen':
      case 'highlighter': {
        if (e.shiftKey) {
          a.pts = [start.x, start.y, p.x, p.y];
          break;
        }
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        const list = events.length ? events : [e];
        const minStep = 1.2 / this.z;
        for (const ev of list) {
          const q = this.toDoc(ev.clientX, ev.clientY);
          const n = a.pts.length;
          if (Math.hypot(q.x - a.pts[n - 2], q.y - a.pts[n - 1]) >= minStep) a.pts.push(q.x, q.y);
        }
        break;
      }
      case 'callout':
        a.x = p.x;
        a.y = p.y;
        break;
      default:
        break;
    }
  }

  private onPointerUp(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (this.vp.hasPointerCapture(e.pointerId)) this.vp.releasePointerCapture(e.pointerId);
    this.updateCursor();
    if (!d || !this.surface) return;
    switch (d.mode) {
      case 'pan':
        return;
      case 'draw':
        this.finishDraw(d.ann, d.moved, d.start, d.dismiss);
        return;
      case 'move':
      case 'handle':
      case 'moveCrop':
        this.host.commitChange();
        // The crop just moved or resized is the selection: Delete removes it, not a mark.
        if (d.mode === 'moveCrop' || d.id === CROP_ID) this.select(this.surface.crop ? CROP_ID : null);
        return;
      case 'crop': {
        if (d.moved) {
          const c = this.surface.crop;
          // Too small to be meant (a slip of a few pixels): keep the crop there was.
          if (c && (c.w * this.z < 4 || c.h * this.z < 4)) this.surface.crop = d.orig;
        }
        this.host.commitChange();
        if (d.moved) this.select(this.surface.crop ? CROP_ID : null);
        else if (!d.dismiss) this.select(null); // plain click: clear a selection, keep the crop
        this.renderCrop();
        return;
      }
    }
  }

  private finishDraw(a: Annotation, moved: boolean, start: Pt, dismiss = false): void {
    this.renderDraft(null);
    if (!this.surface) return;
    if (!moved && dismiss) return; // the click closed a note or text: that was all
    if (!moved && a.kind !== 'pen' && a.kind !== 'callout') {
      // A click with a drawing tool selects whatever is under the pointer.
      const hit = this.hitTest(start);
      this.select(hit ? hit.id : null);
      return;
    }
    if (a.kind === 'pen' || a.kind === 'highlighter') {
      if (!moved) {
        this.select(this.hitTest(start)?.id ?? null);
        return;
      }
      a.pts = simplify(a.pts, 0.6 / this.z).map((v) => Math.round(v * 100) / 100);
    }
    if (a.kind === 'callout') {
      if (!moved) {
        const hit = this.hitTest(start);
        if (hit && hit.kind === 'callout') {
          this.select(hit.id);
          this.startTextEdit(hit, false);
          return;
        }
        const s = this.surface;
        a.x = Math.min(start.x + a.fontSize * 1.5, s.width - a.w * 0.6);
        a.y = Math.max(start.y - a.fontSize * 3.5, 0);
      }
      this.host.beginChange();
      this.surface.annotations.push(a);
      this.select(a.id);
      this.startTextEdit(a, true);
      return;
    }
    this.host.beginChange();
    this.surface.annotations.push(a);
    if (a.kind === 'move') {
      // Second step: the target position follows the pointer until a click.
      this.pendingMove = { id: a.id, shift: false };
      this.select(a.id);
      this.host.status('Now click where the boxed content should go (Shift: straight). Esc cancels.');
      this.render();
      return;
    }
    this.host.commitChange();
    this.select(a.id);
  }

  private updatePendingMove(p: Pt, shift: boolean): void {
    const a = this.surface?.annotations.find((x) => x.id === this.pendingMove?.id) as MoveAnn | undefined;
    if (!a) return;
    let dx = p.x - (a.x + a.w / 2);
    let dy = p.y - (a.y + a.h / 2);
    if (shift) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    a.dx = dx;
    a.dy = dy;
    this.render();
  }

  private finishPendingMove(p: Pt, shift: boolean): void {
    this.updatePendingMove(p, shift);
    this.pendingMove = null;
    this.host.commitChange();
    this.host.status('Move recorded. Enter adds a note. To adjust the target, drag its round handle in Select mode (V) or with Ctrl held.');
  }

  /**
   * Undo while a gesture is unfinished (a move waiting for its target; a new text or
   * comment box with nothing typed yet): drop just that. Returns whether there was one.
   */
  dropUnfinished(): boolean {
    if (this.pendingMove) {
      this.cancelPendingMove();
      return true;
    }
    if (this.editing?.isNew && !this.textEditor.value.trim()) {
      this.commitTextEdit(); // removes it, being empty
      return true;
    }
    return false;
  }

  cancelPendingMove(): void {
    if (!this.pendingMove || !this.surface) return;
    const id = this.pendingMove.id;
    this.pendingMove = null;
    this.surface.annotations = this.surface.annotations.filter((a) => a.id !== id);
    this.host.commitChange();
    this.select(null);
  }

  /** Escape: cancel the current gesture or selection. Returns true if handled. */
  escape(): boolean {
    if (this.pendingMove) {
      this.cancelPendingMove();
      return true;
    }
    if (this.drag?.mode === 'draw') {
      this.drag = null;
      this.renderDraft(null);
      return true;
    }
    if (this.selectedId) {
      this.select(null);
      return true;
    }
    return false;
  }

  private onDoubleClick(e: MouseEvent): void {
    if (!this.surface || this.editing) return;
    const p = this.toDoc(e.clientX, e.clientY);
    const hit = this.hitTest(p);
    if (!hit) return;
    this.select(hit.id);
    this.activateSelection();
  }

  private onWheel(e: WheelEvent): void {
    // Over the note pop-up the wheel scrolls the note (Ctrl+wheel still zooms).
    if (!e.ctrlKey && !e.metaKey && e.target instanceof Node && this.notePopup.contains(e.target)) return;
    e.preventDefault();
    const scaleDelta = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    if (e.ctrlKey || e.metaKey) {
      this.zoomAt(Math.exp(-e.deltaY * scaleDelta * 0.0018), e.clientX, e.clientY);
    } else {
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      this.tx -= dx * scaleDelta;
      this.ty -= dy * scaleDelta;
      this.userView = true;
      this.applyTransform();
    }
  }

  private clampToSurface(r: Rect): Rect {
    const s = this.surface!;
    const x0 = Math.max(0, r.x);
    const y0 = Math.max(0, r.y);
    const x1 = Math.min(s.width, r.x + r.w);
    const y1 = Math.min(s.height, r.y + r.h);
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }

  /** Insert an image as a movable mark, centred in the visible area. */
  insertImageMark(src: string, naturalW: number, naturalH: number): void {
    if (!this.surface) return;
    const s = this.surface;
    const r = this.vp.getBoundingClientRect();
    const c = this.toDoc(r.left + r.width / 2, r.top + r.height / 2);
    const maxW = s.width * 0.5;
    const maxH = s.height * 0.5;
    const k = Math.min(1, maxW / naturalW, maxH / naturalH);
    const w = naturalW * k;
    const h = naturalH * k;
    const a: Annotation = { id: this.host.doc.newId(), kind: 'image', x: c.x - w / 2, y: c.y - h / 2, w, h, src, color: '#000000' };
    this.host.beginChange();
    s.annotations.push(a);
    this.host.commitChange();
    this.select(a.id);
  }

  // ---------------------------------------------------------------- inline text

  private startTextEdit(a: TextAnn | CalloutAnn, isNew: boolean): void {
    this.closeNote();
    if (!isNew) this.host.beginChange();
    this.editing = { id: a.id, isNew };
    this.textEditor.value = a.text;
    this.textEditor.hidden = false;
    this.textEditor.classList.toggle('callout', a.kind === 'callout');
    this.render();
    this.positionTextEditor();
    requestAnimationFrame(() => {
      this.textEditor.focus();
      this.textEditor.setSelectionRange(this.textEditor.value.length, this.textEditor.value.length);
    });
    this.host.status('Type the text. Ctrl+Enter or Esc to finish; Enter for a new line.');
  }

  private editingAnn(): TextAnn | CalloutAnn | undefined {
    if (!this.editing || !this.surface) return undefined;
    const a = this.surface.annotations.find((x) => x.id === this.editing!.id);
    return a && (a.kind === 'text' || a.kind === 'callout') ? a : undefined;
  }

  private positionTextEditor(): void {
    const a = this.editingAnn();
    if (!a) return;
    const z = this.z;
    const ta = this.textEditor;
    if (a.kind === 'text') {
      const l = textLayout(a);
      const p = this.toScreen({ x: a.x, y: a.y });
      ta.style.left = `${p.x - 3}px`;
      ta.style.top = `${p.y - 2}px`;
      ta.style.font = `${TEXT_WEIGHT} ${a.fontSize * z}px ${FONT_FAMILY}`;
      ta.style.lineHeight = `${l.m.lineHeight * z}px`;
      ta.style.width = `${Math.max(l.width + a.fontSize * 1.5, a.fontSize * 5) * z + 6}px`;
      ta.style.height = `${l.height * z + 6}px`;
      ta.style.color = a.color;
      ta.style.whiteSpace = 'pre';
    } else {
      const l = calloutLayout(a);
      const p = this.toScreen({ x: l.box.x + l.pad, y: l.box.y + l.pad });
      ta.style.left = `${p.x - 2}px`;
      ta.style.top = `${p.y - 2}px`;
      ta.style.font = `${CALLOUT_WEIGHT} ${a.fontSize * z}px ${FONT_FAMILY}`;
      ta.style.lineHeight = `${l.m.lineHeight * z}px`;
      ta.style.width = `${l.textWidth * z + 4}px`;
      ta.style.height = `${(l.box.h - 2 * l.pad) * z + 4}px`;
      ta.style.color = '#1b1b1b';
      ta.style.whiteSpace = 'pre-wrap';
    }
  }

  private onTextInput(): void {
    const a = this.editingAnn();
    if (!a) return;
    a.text = this.textEditor.value;
    this.render();
    this.positionTextEditor();
    this.host.liveChanged();
  }

  /** Finish inline text editing. `next`: where the focus is going (blur), if anywhere. */
  commitTextEdit(next?: EventTarget | null): void {
    if (!this.editing || !this.surface) return;
    const a = this.editingAnn();
    this.editing = null;
    this.textEditor.hidden = true;
    if (a) {
      a.text = this.textEditor.value.replace(/\s+$/, '');
      if (!a.text.trim()) this.surface.annotations = this.surface.annotations.filter((x) => x.id !== a.id);
    }
    this.host.commitChange();
    if (a && !this.surface.annotations.includes(a)) this.select(null);
    else this.host.selectionChanged(this.selectedId); // status: no longer "Type the text…"
    this.render();
    this.refocus(next);
  }

  /**
   * After an editor closes, keys go back to the canvas, unless the user put the focus
   * somewhere else (a card's note, the Request box): taking it back would swallow
   * that click and send the typing to the shortcuts.
   */
  private refocus(next: EventTarget | null = document.activeElement): void {
    if (!(next instanceof Node) || next === document.body || next === this.textEditor || this.notePopup.contains(next)) {
      this.vp.focus({ preventScroll: true });
    }
  }

  // ---------------------------------------------------------------- notes

  openNote(id: string): void {
    const a = this.surface?.annotations.find((x) => x.id === id);
    if (!a) return;
    if (a.kind === 'text' || a.kind === 'callout') {
      this.startTextEdit(a, false);
      return;
    }
    if (this.noteFor) this.closeNote();
    this.host.beginChange();
    this.noteFor = id;
    this.noteText.value = a.note ?? '';
    this.notePopup.hidden = false;
    this.updateNoteHeader();
    this.positionNote();
    requestAnimationFrame(() => this.noteText.focus());
  }

  private updateNoteHeader(): void {
    const a = this.surface?.annotations.find((x) => x.id === this.noteFor);
    if (!a) return;
    const num = this.host.numbers().get(a.id);
    this.noteBadge.textContent = num !== undefined ? String(num) : '•';
    this.noteBadge.style.background = a.color;
    this.noteTitle.textContent = `Note for ${kindLabel(a)}`;
  }

  private positionNote(): void {
    const a = this.surface?.annotations.find((x) => x.id === this.noteFor);
    if (!a) return;
    const b = annBounds(a, this.unit);
    const tl = this.toScreen({ x: b.x, y: b.y });
    const br = this.toScreen({ x: b.x + b.w, y: b.y + b.h });
    const vr = this.vp.getBoundingClientRect();
    const pw = 300;
    const ph = this.notePopup.offsetHeight || 130;
    let left = br.x + 14;
    if (left + pw > vr.width - 8) left = tl.x - pw - 14;
    if (left < 8) left = Math.min(Math.max(8, tl.x), vr.width - pw - 8);
    let top = tl.y;
    if (left === Math.min(Math.max(8, tl.x), vr.width - pw - 8)) top = br.y + 14;
    top = Math.max(8, Math.min(top, vr.height - ph - 8));
    this.notePopup.style.left = `${left}px`;
    this.notePopup.style.top = `${top}px`;
  }

  private onNoteInput(): void {
    const a = this.surface?.annotations.find((x) => x.id === this.noteFor);
    if (!a) return;
    a.note = this.noteText.value;
    // liveChanged() drops the cached numbering first: a first note numbers the mark.
    this.host.liveChanged();
    this.render();
    this.updateNoteHeader();
  }

  /** Close the note pop-up. `next`: where the focus is going, if it left the pop-up. */
  closeNote(next?: EventTarget | null): void {
    if (!this.noteFor) return;
    this.noteFor = null;
    this.notePopup.hidden = true;
    this.host.commitChange();
    this.refocus(next);
  }

  /** Finish whatever is half done: inline text, a note pop-up, a move waiting for its target. */
  closeOverlays(): void {
    if (this.editing) this.commitTextEdit();
    if (this.noteFor) this.closeNote();
    if (this.pendingMove) this.cancelPendingMove();
  }

  isTyping(): boolean {
    return !!this.editing || !!this.noteFor;
  }

  /** Badge preview element for the side panel (keeps colours in sync). */
  static badgeSvg(num: number | string, color: string): SVGSVGElement {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '-12 -12 24 24');
    s.setAttribute('width', '20');
    s.setAttribute('height', '20');
    renderBadge(s, 0, 0, 10.5, num, color);
    return s;
  }
}

// ------------------------------------------------------------------ helpers

export function kindLabel(a: Annotation): string {
  switch (a.kind) {
    case 'rect':
      return a.dash ? 'Dashed box' : 'Box';
    case 'ellipse':
      return 'Ellipse';
    case 'move':
      return 'Move';
    case 'line':
      return a.dash ? 'Guide line' : 'Line';
    case 'arrow':
      return a.heads === 'both' ? 'Double arrow' : 'Arrow';
    case 'pen':
      return 'Freehand';
    case 'highlighter':
      return 'Highlight';
    case 'text':
      return 'Text';
    case 'callout':
      return 'Comment box';
    case 'pin':
      return 'Pin';
    case 'image':
      return 'Image';
  }
}

function rectHandles(r: Rect): { id: HandleId; x: number; y: number }[] {
  const { x, y, w, h } = r;
  return [
    { id: 'nw', x, y },
    { id: 'n', x: x + w / 2, y },
    { id: 'ne', x: x + w, y },
    { id: 'e', x: x + w, y: y + h / 2 },
    { id: 'se', x: x + w, y: y + h },
    { id: 's', x: x + w / 2, y: y + h },
    { id: 'sw', x, y: y + h },
    { id: 'w', x, y: y + h / 2 },
  ];
}

function resizeRect(o: Rect, h: HandleId, p: Pt, keepAspect: boolean): Rect {
  let x0 = o.x;
  let y0 = o.y;
  let x1 = o.x + o.w;
  let y1 = o.y + o.h;
  if (h.includes('w')) x0 = p.x;
  if (h.includes('e')) x1 = p.x;
  if (h.includes('n')) y0 = p.y;
  if (h.includes('s')) y1 = p.y;
  if (keepAspect && o.w > 0 && o.h > 0 && h.length === 2) {
    const ar = o.w / o.h;
    const w = Math.abs(x1 - x0);
    const hh = Math.abs(y1 - y0);
    if (w / ar > hh) {
      const nh = w / ar;
      if (h.includes('n')) y0 = y1 - Math.sign(y1 - y0 || 1) * nh;
      else y1 = y0 + Math.sign(y1 - y0 || 1) * nh;
    } else {
      const nw = hh * ar;
      if (h.includes('w')) x0 = x1 - Math.sign(x1 - x0 || 1) * nw;
      else x1 = x0 + Math.sign(x1 - x0 || 1) * nw;
    }
  }
  return normRect(x0, y0, x1, y1);
}

function applyHandle(a: Annotation, orig: Annotation, h: HandleId, p: Pt, start: Pt, shift: boolean): void {
  switch (a.kind) {
    case 'rect':
    case 'ellipse':
    case 'image': {
      const o = orig as typeof a;
      Object.assign(a, resizeRect({ x: o.x, y: o.y, w: o.w, h: o.h }, h, p, shift || a.kind === 'image'));
      return;
    }
    case 'move': {
      const o = orig as typeof a;
      if (h === 'dest') {
        let dx = o.dx + (p.x - start.x);
        let dy = o.dy + (p.y - start.y);
        if (shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        a.dx = dx;
        a.dy = dy;
        return;
      }
      Object.assign(a, resizeRect({ x: o.x, y: o.y, w: o.w, h: o.h }, h, p, shift));
      return;
    }
    case 'line':
    case 'arrow': {
      const o = orig as typeof a;
      if (h === 'p1') {
        const q = shift ? snapAngle({ x: o.x2, y: o.y2 }, p) : p;
        a.x1 = q.x;
        a.y1 = q.y;
      } else {
        const q = shift ? snapAngle({ x: o.x1, y: o.y1 }, p) : p;
        a.x2 = q.x;
        a.y2 = q.y;
      }
      return;
    }
    case 'callout': {
      if (h === 'anchor') {
        a.ax = p.x;
        a.ay = p.y;
      } else if (h === 'cw') {
        a.w = Math.max(a.fontSize * 4, p.x - a.x);
      }
      return;
    }
    default:
      return;
  }
}
