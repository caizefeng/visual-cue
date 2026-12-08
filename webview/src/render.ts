// SVG rendering of annotations. The same code renders the on-screen overlay
// and the overlay that is rasterised on export, so what you see is what
// Claude gets.

import type { Annotation, CalloutAnn, MoveAnn, Pt, Rect, TextAnn } from '../../shared/protocol';
import { inflate, normRect, polylineBBox, unionRect } from './geom';
import { FONT_FAMILY, FontMetrics, fontMetrics, maxLineWidth, measure, wrapText } from './text';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const TEXT_WEIGHT = 600;
export const CALLOUT_WEIGHT = 500;

export interface RenderCtx {
  /** Base size unit of the surface (longest edge / 1200, at least 0.6). */
  unit: number;
  numbers: Map<string, number>;
  /** Annotation currently being edited inline (its text is hidden). */
  editingId?: string;
  resolveImage(src: string): string | undefined;
}

export function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | undefined> = {},
  parent?: Element,
): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined) e.setAttribute(k, String(v));
  }
  if (parent) parent.appendChild(e);
  return e;
}

export function surfaceUnit(width: number, height: number): number {
  return Math.max(0.6, Math.max(width, height) / 1200);
}

export function isNumbered(a: Annotation): boolean {
  if (a.kind === 'pin') return true;
  if (a.kind === 'text' || a.kind === 'callout') return false;
  return !!a.note && a.note.trim().length > 0;
}

export function badgeRadius(unit: number): number {
  return 11 * unit;
}

// ------------------------------------------------------------------ layout

export interface TextLayout {
  lines: string[];
  width: number;
  height: number;
  m: FontMetrics;
}

export function textLayout(a: TextAnn): TextLayout {
  const lines = (a.text.length ? a.text : ' ').split('\n');
  const m = fontMetrics(a.fontSize, TEXT_WEIGHT);
  return {
    lines,
    width: Math.max(a.fontSize * 0.6, maxLineWidth(lines, a.fontSize, TEXT_WEIGHT)),
    height: lines.length * m.lineHeight,
    m,
  };
}

export interface CalloutLayout {
  box: Rect;
  lines: string[];
  pad: number;
  m: FontMetrics;
  /** Width available for text (used by the inline editor). */
  textWidth: number;
  leader?: Pt;
}

export function calloutLayout(a: CalloutAnn): CalloutLayout {
  const m = fontMetrics(a.fontSize, CALLOUT_WEIGHT);
  const pad = a.fontSize * 0.45;
  const textWidth = Math.max(a.fontSize * 3, a.w - 2 * pad);
  const lines = wrapText(a.text.length ? a.text : ' ', a.fontSize, textWidth, CALLOUT_WEIGHT);
  const tw = Math.max(a.fontSize * 2, maxLineWidth(lines, a.fontSize, CALLOUT_WEIGHT));
  const box = { x: a.x, y: a.y, w: Math.min(a.w, tw + 2 * pad), h: lines.length * m.lineHeight + 2 * pad };
  let leader: Pt | undefined;
  const inside = a.ax >= box.x && a.ax <= box.x + box.w && a.ay >= box.y && a.ay <= box.y + box.h;
  if (!inside) {
    leader = {
      x: Math.min(Math.max(a.ax, box.x), box.x + box.w),
      y: Math.min(Math.max(a.ay, box.y), box.y + box.h),
    };
  }
  return { box, lines, pad, m, textWidth, leader };
}

export function arrowHeadLength(width: number, unit: number): number {
  return width * 3.4 + 4 * unit;
}

/** Visual bounds of an annotation, in document units. */
export function annBounds(a: Annotation, unit: number): Rect {
  switch (a.kind) {
    case 'rect':
    case 'ellipse':
      return inflate({ x: a.x, y: a.y, w: a.w, h: a.h }, a.width / 2);
    case 'image':
      return { x: a.x, y: a.y, w: a.w, h: a.h };
    case 'move':
      return inflate(unionRect({ x: a.x, y: a.y, w: a.w, h: a.h }, { x: a.x + a.dx, y: a.y + a.dy, w: a.w, h: a.h }), a.width);
    case 'line':
    case 'arrow': {
      const pad = a.kind === 'arrow' ? arrowHeadLength(a.width, unit) * 0.5 : a.width / 2;
      return inflate(normRect(a.x1, a.y1, a.x2, a.y2), pad);
    }
    case 'pen':
    case 'highlighter':
      return inflate(polylineBBox(a.pts), a.width / 2);
    case 'text': {
      const l = textLayout(a);
      return { x: a.x, y: a.y, w: l.width, h: l.height };
    }
    case 'callout': {
      const l = calloutLayout(a);
      return unionRect(l.box, { x: a.ax - a.width * 2, y: a.ay - a.width * 2, w: a.width * 4, h: a.width * 4 });
    }
    case 'pin':
      return { x: a.x - a.r, y: a.y - a.r, w: 2 * a.r, h: 2 * a.r };
  }
}

/** Where the number badge of a numbered mark is drawn. */
export function badgeAnchor(a: Annotation): Pt {
  switch (a.kind) {
    case 'rect':
    case 'image':
    case 'move':
      return { x: a.x, y: a.y };
    case 'ellipse':
      // Upper-left point on the ellipse outline.
      return { x: a.x + a.w / 2 - (a.w / 2) * Math.SQRT1_2, y: a.y + a.h / 2 - (a.h / 2) * Math.SQRT1_2 };
    case 'line':
    case 'arrow':
      return { x: a.x1, y: a.y1 };
    case 'pen':
    case 'highlighter':
      return { x: a.pts[0] ?? 0, y: a.pts[1] ?? 0 };
    case 'text':
      return { x: a.x, y: a.y };
    case 'callout':
      return { x: a.x, y: a.y };
    case 'pin':
      return { x: a.x, y: a.y };
  }
}

// ------------------------------------------------------------------ paths

export function smoothPath(pts: number[]): string {
  const n = pts.length / 2;
  if (n === 0) return '';
  if (n === 1) {
    return `M${pts[0]} ${pts[1]} L${pts[0] + 0.01} ${pts[1]}`;
  }
  if (n === 2) return `M${pts[0]} ${pts[1]} L${pts[2]} ${pts[3]}`;
  let d = `M${pts[0]} ${pts[1]}`;
  for (let i = 1; i < n - 1; i++) {
    const x = pts[2 * i];
    const y = pts[2 * i + 1];
    const mx = (x + pts[2 * i + 2]) / 2;
    const my = (y + pts[2 * i + 3]) / 2;
    d += ` Q${x} ${y} ${mx} ${my}`;
  }
  d += ` L${pts[2 * n - 2]} ${pts[2 * n - 1]}`;
  return d;
}

function headPoints(tip: Pt, from: Pt, len: number): { poly: string; base: Pt } {
  const ang = Math.atan2(tip.y - from.y, tip.x - from.x);
  const hw = len * 0.48;
  const bx = tip.x - len * Math.cos(ang);
  const by = tip.y - len * Math.sin(ang);
  const p1 = { x: bx + hw * Math.sin(ang), y: by - hw * Math.cos(ang) };
  const p2 = { x: bx - hw * Math.sin(ang), y: by + hw * Math.cos(ang) };
  const base = { x: tip.x - len * 0.75 * Math.cos(ang), y: tip.y - len * 0.75 * Math.sin(ang) };
  return { poly: `${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`, base };
}

function dashArray(width: number, unit: number): string {
  const d = Math.max(width * 2.6, 6 * unit);
  return `${d} ${d * 0.75}`;
}

function drawArrow(
  g: SVGGElement,
  from: Pt,
  to: Pt,
  width: number,
  color: string,
  unit: number,
  heads: 'end' | 'both' | 'none',
  dash: boolean,
): void {
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  let head = arrowHeadLength(width, unit);
  if (heads !== 'none') head = Math.min(head, len * (heads === 'both' ? 0.45 : 0.7));
  let a = from;
  let b = to;
  if (heads !== 'none' && len > 0.01) {
    const hb = headPoints(to, from, head);
    el('polygon', { points: hb.poly, fill: color, stroke: color, 'stroke-width': width * 0.35, 'stroke-linejoin': 'round' }, g);
    b = hb.base;
    if (heads === 'both') {
      const ha = headPoints(from, to, head);
      el('polygon', { points: ha.poly, fill: color, stroke: color, 'stroke-width': width * 0.35, 'stroke-linejoin': 'round' }, g);
      a = ha.base;
    }
  }
  el(
    'line',
    {
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      stroke: color,
      'stroke-width': width,
      'stroke-linecap': dash ? 'butt' : 'round',
      'stroke-dasharray': dash ? dashArray(width, unit) : undefined,
    },
    g,
  );
}

export function renderBadge(parent: Element, x: number, y: number, r: number, num: number | string, color: string): SVGGElement {
  const g = el('g', { class: 'badge' }, parent);
  el('circle', { cx: x, cy: y, r, fill: color, stroke: '#ffffff', 'stroke-width': r * 0.16 }, g);
  const t = el(
    'text',
    {
      x,
      y,
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      'font-family': FONT_FAMILY,
      'font-weight': 700,
      'font-size': String(num).length > 1 ? r * 1.0 : r * 1.2,
      fill: contrastText(color),
    },
    g,
  );
  t.textContent = String(num);
  return g;
}

export function contrastText(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#ffffff';
  const v = parseInt(m[1], 16);
  const r = (v >> 16) & 255;
  const g = (v >> 8) & 255;
  const b = v & 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 165 ? '#1b1b1b' : '#ffffff';
}

function renderTextLines(
  parent: Element,
  lines: string[],
  x: number,
  y: number,
  size: number,
  m: FontMetrics,
  weight: number,
  fill: string,
  halo: boolean,
): void {
  const t = el(
    'text',
    {
      'font-family': FONT_FAMILY,
      'font-size': size,
      'font-weight': weight,
      fill,
      stroke: halo ? '#ffffff' : undefined,
      'stroke-width': halo ? size * 0.2 : undefined,
      'stroke-linejoin': halo ? 'round' : undefined,
      'paint-order': halo ? 'stroke' : undefined,
      'xml:space': 'preserve',
    },
    parent,
  );
  lines.forEach((line, i) => {
    const span = el('tspan', { x, y: y + m.ascent + i * m.lineHeight + (m.lineHeight - m.ascent - m.descent) / 2 }, t);
    span.textContent = line.length ? line : ' ';
  });
}

// ------------------------------------------------------------------ render

export function renderAnnotation(parent: Element, a: Annotation, ctx: RenderCtx): SVGGElement {
  const g = el('g', { 'data-id': a.id, class: `ann ann-${a.kind}` }, parent);
  const u = ctx.unit;
  switch (a.kind) {
    case 'rect':
      el(
        'rect',
        {
          x: a.x,
          y: a.y,
          width: Math.max(a.w, 0.01),
          height: Math.max(a.h, 0.01),
          rx: Math.min(a.width * 0.8, a.w / 4, a.h / 4),
          fill: 'none',
          stroke: a.color,
          'stroke-width': a.width,
          'stroke-dasharray': a.dash ? dashArray(a.width, u) : undefined,
        },
        g,
      );
      break;
    case 'ellipse':
      el(
        'ellipse',
        {
          cx: a.x + a.w / 2,
          cy: a.y + a.h / 2,
          rx: Math.max(a.w / 2, 0.01),
          ry: Math.max(a.h / 2, 0.01),
          fill: 'none',
          stroke: a.color,
          'stroke-width': a.width,
          'stroke-dasharray': a.dash ? dashArray(a.width, u) : undefined,
        },
        g,
      );
      break;
    case 'move':
      renderMove(g, a, u);
      break;
    case 'line':
      drawArrow(g, { x: a.x1, y: a.y1 }, { x: a.x2, y: a.y2 }, a.width, a.color, u, 'none', !!a.dash);
      break;
    case 'arrow':
      drawArrow(g, { x: a.x1, y: a.y1 }, { x: a.x2, y: a.y2 }, a.width, a.color, u, a.heads ?? 'end', !!a.dash);
      break;
    case 'pen':
      el(
        'path',
        {
          d: smoothPath(a.pts),
          fill: 'none',
          stroke: a.color,
          'stroke-width': a.width,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
        g,
      );
      break;
    case 'highlighter':
      el(
        'path',
        {
          d: smoothPath(a.pts),
          fill: 'none',
          stroke: a.color,
          'stroke-width': a.width,
          'stroke-opacity': 0.4,
          'stroke-linecap': 'butt',
          'stroke-linejoin': 'round',
          style: 'mix-blend-mode:multiply',
        },
        g,
      );
      break;
    case 'text': {
      if (ctx.editingId === a.id) break;
      const l = textLayout(a);
      renderTextLines(g, l.lines, a.x, a.y, a.fontSize, l.m, TEXT_WEIGHT, a.color, true);
      break;
    }
    case 'callout':
      renderCallout(g, a, ctx);
      break;
    case 'pin': {
      const num = ctx.numbers.get(a.id);
      renderBadge(g, a.x, a.y, a.r, num ?? '•', a.color);
      break;
    }
    case 'image': {
      const href = ctx.resolveImage(a.src);
      if (href) {
        el('image', { href, x: a.x, y: a.y, width: a.w, height: a.h, preserveAspectRatio: 'none' }, g);
      } else {
        el('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: '#ddd', stroke: '#999' }, g);
      }
      break;
    }
  }
  const num = ctx.numbers.get(a.id);
  if (num !== undefined && a.kind !== 'pin') {
    const p = badgeAnchor(a);
    renderBadge(g, p.x, p.y, badgeRadius(u), num, a.color);
  }
  return g;
}

function renderMove(g: SVGGElement, a: MoveAnn, u: number): void {
  const dash = dashArray(a.width, u);
  el('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-dasharray': dash }, g);
  if (Math.abs(a.dx) < 1e-6 && Math.abs(a.dy) < 1e-6) return;
  el(
    'rect',
    {
      x: a.x + a.dx,
      y: a.y + a.dy,
      width: a.w,
      height: a.h,
      fill: a.color,
      'fill-opacity': 0.12,
      stroke: a.color,
      'stroke-width': a.width,
      'stroke-dasharray': dash,
    },
    g,
  );
  const c0 = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const c1 = { x: c0.x + a.dx, y: c0.y + a.dy };
  if (Math.hypot(a.dx, a.dy) > a.width * 2) {
    drawArrow(g, c0, c1, a.width, a.color, u, 'end', false);
  }
}

function renderCallout(g: SVGGElement, a: CalloutAnn, ctx: RenderCtx): void {
  const l = calloutLayout(a);
  const dotR = Math.max(a.width * 1.3, a.fontSize * 0.16);
  if (l.leader) {
    el(
      'line',
      { x1: a.ax, y1: a.ay, x2: l.leader.x, y2: l.leader.y, stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round' },
      g,
    );
  }
  el('circle', { cx: a.ax, cy: a.ay, r: dotR, fill: a.color, stroke: '#ffffff', 'stroke-width': dotR * 0.3 }, g);
  el(
    'rect',
    {
      x: l.box.x,
      y: l.box.y,
      width: l.box.w,
      height: l.box.h,
      rx: a.fontSize * 0.3,
      fill: '#ffffff',
      'fill-opacity': 0.95,
      stroke: a.color,
      'stroke-width': a.width,
    },
    g,
  );
  if (ctx.editingId !== a.id) {
    renderTextLines(g, l.lines, l.box.x + l.pad, l.box.y + l.pad, a.fontSize, l.m, CALLOUT_WEIGHT, '#1b1b1b', false);
  }
}

/** Width a label needs at a font size (used by the legend and the editor). */
export function labelWidth(text: string, size: number): number {
  return measure(text, size, TEXT_WEIGHT);
}
