// Builds the Markdown notes file that accompanies the annotated images.
// Pure (no vscode imports) so it can be unit tested.

import type { ExportPayload, ExportSurface, NoteItem, Pt, Rect } from '../shared/protocol';

export interface SurfaceFiles {
  png: string;
  clean?: string;
  crops: string[];
}

export interface ItemSource {
  /** e.g. "sections/results.tex:120" or "results.tex:120–128". */
  ref?: string;
  /** \includegraphics path found next to that source line. */
  graphics?: string;
  /** The mark is not on text; `ref` is the nearest text. */
  approx?: boolean;
}

export interface NotesContext {
  /** Display name of the annotated thing, e.g. "fig5.png" or "main.pdf". */
  title: string;
  /** Display path of the source file (absent for blank sketches). */
  sourcePath?: string;
  createdAt: Date;
  /** Display paths, parallel to payload.surfaces. */
  files: SurfaceFiles[];
  /** Source lookups keyed by `${surfaceIndex}:${itemIndex}`. */
  sources: Map<string, ItemSource>;
  /** True when a blank canvas was used with a pasted screenshot as its base. */
  pastedBase?: boolean;
}

const KIND_LABEL: Record<NoteItem['kind'], string> = {
  rect: 'Box',
  ellipse: 'Ellipse',
  line: 'Line',
  arrow: 'Arrow',
  pen: 'Freehand',
  highlighter: 'Highlight',
  text: 'Text',
  callout: 'Comment box',
  pin: 'Pin',
  image: 'Placed image',
  move: 'Move',
};

const COLOR_NAMES: Record<string, string> = {
  '#E53935': 'red',
  '#FB8C00': 'orange',
  '#FDD835': 'yellow',
  '#43A047': 'green',
  '#1E88E5': 'blue',
  '#8E24AA': 'purple',
  '#212121': 'black',
  '#FFFFFF': 'white',
};

export function colorName(hex: string): string {
  return COLOR_NAMES[hex.toUpperCase()] ?? hex;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Percent of the region, rounded sensibly. */
function pctNum(v: number): string {
  const r = Math.abs(v) < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  return String(Object.is(r, -0) ? 0 : r);
}

class Geo {
  constructor(
    private readonly s: ExportSurface,
  ) {}

  get showUnits(): boolean {
    return this.s.unit === 'px';
  }

  px(v: number): number {
    return Math.round(v);
  }

  pt(p: Pt): string {
    const r = this.s.region;
    return `(${pctNum(((p.x - r.x) / r.w) * 100)}%, ${pctNum(((p.y - r.y) / r.h) * 100)}%)`;
  }

  box(b: Rect): string {
    let s = `${this.pt({ x: b.x, y: b.y })}–${this.pt({ x: b.x + b.w, y: b.y + b.h })}`;
    if (this.showUnits) s += ` [px x ${this.px(b.x)}–${this.px(b.x + b.w)}, y ${this.px(b.y)}–${this.px(b.y + b.h)}]`;
    return s;
  }

  ptUnits(p: Pt): string {
    return this.showUnits ? ` [px ${this.px(p.x)}, ${this.px(p.y)}]` : '';
  }

  dx(v: number): string {
    return pctNum((v / this.s.region.w) * 100);
  }

  dy(v: number): string {
    return pctNum((v / this.s.region.h) * 100);
  }
}

function quote(s: string): string {
  return `“${s.replace(/\s+/g, ' ').trim()}”`;
}

function signed(s: string): string {
  return s.startsWith('-') ? `−${s.slice(1)}` : `+${s}`;
}

/** One-line description of a mark's geometry. */
export function describeGeometry(it: NoteItem, s: ExportSurface): string {
  const g = new Geo(s);
  const dashed = it.dashed ? 'Dashed ' : '';
  switch (it.kind) {
    case 'rect':
      return `**${it.dashed ? 'Dashed box' : 'Box'}** ${g.box(it.box!)}`;
    case 'ellipse':
      return `**${dashed}Ellipse** around ${g.box(it.box!)}`;
    case 'image':
      return `**Placed image** at ${g.box(it.box!)}`;
    case 'move': {
      const d = it.delta ?? { x: 0, y: 0 };
      const b = it.box!;
      const target = { x: b.x + d.x, y: b.y + d.y, w: b.w, h: b.h };
      const words: string[] = [];
      const ax = Math.abs(d.x);
      const ay = Math.abs(d.y);
      if (ax >= 0.5) words.push(`${g.dx(ax)}% ${d.x > 0 ? 'right' : 'left'}`);
      if (ay >= 0.5) words.push(`${g.dy(ay)}% ${d.y > 0 ? 'down' : 'up'}`);
      if (!words.length) return `**Move** (target not set) for the content in ${g.box(b)}`;
      let units = '';
      if (g.showUnits) {
        const parts: string[] = [];
        if (ax >= 0.5) parts.push(`${g.px(ax)} px ${d.x > 0 ? 'right' : 'left'}`);
        if (ay >= 0.5) parts.push(`${g.px(ay)} px ${d.y > 0 ? 'down' : 'up'}`);
        units = ` (${parts.join(', ')})`;
      }
      return `**Move** the content in ${g.box(b)} by ${words.join(' and ')}${units}, i.e. to ${g.box(target)}`;
    }
    case 'line': {
      const a = it.from!;
      const b = it.to!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const name = it.dashed ? 'guide line' : 'line';
      if (len > 0 && Math.abs(b.y - a.y) / len < 0.035) {
        const y = (a.y + b.y) / 2;
        const r = s.region;
        return `**Horizontal ${name}** at y = ${pctNum(((y - r.y) / r.h) * 100)}%${g.showUnits ? ` [px y ${g.px(y)}]` : ''}, from x = ${pctNum(((Math.min(a.x, b.x) - r.x) / r.w) * 100)}% to ${pctNum(((Math.max(a.x, b.x) - r.x) / r.w) * 100)}%`;
      }
      if (len > 0 && Math.abs(b.x - a.x) / len < 0.035) {
        const x = (a.x + b.x) / 2;
        const r = s.region;
        return `**Vertical ${name}** at x = ${pctNum(((x - r.x) / r.w) * 100)}%${g.showUnits ? ` [px x ${g.px(x)}]` : ''}, from y = ${pctNum(((Math.min(a.y, b.y) - r.y) / r.h) * 100)}% to ${pctNum(((Math.max(a.y, b.y) - r.y) / r.h) * 100)}%`;
      }
      return `**${it.dashed ? 'Dashed line' : 'Line'}** from ${g.pt(a)}${g.ptUnits(a)} to ${g.pt(b)}${g.ptUnits(b)}`;
    }
    case 'arrow': {
      const a = it.from!;
      const b = it.to!;
      if (it.heads === 'both') {
        const dxp = Math.abs(b.x - a.x);
        const dyp = Math.abs(b.y - a.y);
        const span = dxp >= dyp ? `horizontal span ${g.dx(dxp)}% of the width` : `vertical span ${g.dy(dyp)}% of the height`;
        const units = g.showUnits ? ` (${g.px(dxp >= dyp ? dxp : dyp)} px)` : '';
        return `**${dashed}Double arrow** between ${g.pt(a)} and ${g.pt(b)} — ${span}${units}`;
      }
      return `**${dashed}Arrow** from ${g.pt(a)}${g.ptUnits(a)} pointing to ${g.pt(b)}${g.ptUnits(b)}`;
    }
    case 'pen': {
      const a = it.from!;
      const b = it.to!;
      const bb = it.box!;
      const closed = Math.hypot(a.x - b.x, a.y - b.y) < Math.max(bb.w, bb.h) * 0.3;
      return closed ? `**Freehand loop** around ${g.box(bb)}` : `**Freehand stroke** from ${g.pt(a)} to ${g.pt(b)}, within ${g.box(bb)}`;
    }
    case 'highlighter':
      return `**Highlight** over ${g.box(it.box!)}`;
    case 'text':
      return `**Text label** at ${g.pt(it.at!)}${g.ptUnits(it.at!)}: ${quote(it.text ?? '')}`;
    case 'callout':
      return `**Comment box** pointing at ${g.pt(it.at!)}${g.ptUnits(it.at!)}: ${quote(it.text ?? '')}`;
    case 'pin':
      return `**Pin** at ${g.pt(it.at!)}${g.ptUnits(it.at!)}`;
  }
}

function itemLines(it: NoteItem, s: ExportSurface, src: ItemSource | undefined, cropPath: string | undefined, numbered: boolean): string[] {
  const head = describeGeometry(it, s);
  const lines: string[] = [];
  const note = it.note ? ` — ${quote(it.note)}` : '';
  lines.push(`${numbered ? `${it.num}.` : '-'} ${head}${note}`);
  const sub: string[] = [];
  if (it.textUnder) sub.push(`Text under the mark: ${quote(it.textUnder)}`);
  if (it.textNear) sub.push(`Text near the pointed spot: ${quote(it.textNear)}`);
  if (src?.ref) sub.push(src.approx ? `LaTeX source of the nearest text: \`${src.ref}\`` : `LaTeX source: \`${src.ref}\``);
  if (src?.graphics) sub.push(`Figure file: \`${src.graphics}\``);
  if (cropPath) sub.push(`Full-resolution detail: \`${cropPath}\``);
  if (it.outsideRegion) sub.push('(partly outside the exported region)');
  for (const l of sub) lines.push(`   - ${l}`);
  return lines;
}

function surfaceHeading(s: ExportSurface, files: SurfaceFiles, multi: boolean): string[] {
  const out: string[] = [];
  const region = s.cropped
    ? `region ${pctNum((s.region.x / s.docWidth) * 100)}–${pctNum(((s.region.x + s.region.w) / s.docWidth) * 100)}% (x) × ${pctNum((s.region.y / s.docHeight) * 100)}–${pctNum(((s.region.y + s.region.h) / s.docHeight) * 100)}% (y) of the ${s.page ? 'page' : 'source'}`
    : `the whole ${s.page ? 'page' : 'image'}`;
  const legend = s.legendPlacement === 'none' ? '' : `, numbered legend on the ${s.legendPlacement}`;
  if (multi) out.push(`## Page ${s.page}`, '');
  out.push(`Image: \`${files.png}\` — ${s.pixelWidth}×${s.pixelHeight} px, shows ${region}${legend}.`);
  if (files.clean) out.push(`Same region without marks: \`${files.clean}\``);
  out.push('');
  return out;
}

export function buildNotes(payload: ExportPayload, ctx: NotesContext): string {
  const L: string[] = [];
  const multi = payload.surfaces.length > 1 || (payload.kind === 'pdf' && payload.surfaces.length === 1);
  L.push(`# Visual Link annotations — ${ctx.title}${payload.label ? ` (${payload.label})` : ''}`, '');

  // ---- header
  const s0 = payload.surfaces[0];
  if (payload.kind === 'blank') {
    if (ctx.pastedBase) {
      L.push(`- **What this is:** my marks on a screenshot I pasted (${s0.docWidth}×${s0.docHeight} px).`);
    } else {
      L.push(
        `- **What this is:** a hand-drawn sketch of a NEW figure/layout on a blank ${s0.docWidth}×${s0.docHeight} canvas. Shapes are placeholders for layout and position; text labels are content.`,
      );
    }
  } else if (payload.kind === 'pdf') {
    const pages = payload.surfaces.map((s) => s.page).join(', ');
    L.push(`- **Source:** \`${ctx.sourcePath ?? ctx.title}\` (PDF, ${payload.pageCount ?? '?'} pages; annotated page${payload.surfaces.length > 1 ? 's' : ''} ${pages})`);
    L.push('- **What this is:** change requests marked on the compiled PDF.');
  } else {
    L.push(`- **Source:** \`${ctx.sourcePath ?? ctx.title}\` (image, ${s0.docWidth}×${s0.docHeight} px)`);
    L.push('- **What this is:** change requests marked on an existing figure.');
  }
  L.push(`- **Annotated image${ctx.files.length > 1 ? 's' : ''}:** ${ctx.files.map((f) => `\`${f.png}\``).join(', ')}`);
  L.push(`- **Exported:** ${formatDate(ctx.createdAt)}`);
  L.push('');
  L.push(
    '> How to read: each image shows my marks drawn over the source. Numbered marks match the numbered notes below (and the legend in the image). ' +
      'Positions are (x%, y%) of the image area, measured from its top-left corner' +
      (payload.surfaces.some((s) => s.unit === 'px') ? '; `px` values are pixel coordinates in the original source.' : '.') +
      ' Arrows point from tail to head. A "Move" mark means: move the boxed content by the given offset (dashed outline = target position).',
  );
  L.push('');

  if (payload.instruction) {
    L.push('## Request', '', payload.instruction, '');
  }

  // ---- per surface
  payload.surfaces.forEach((s, si) => {
    const files = ctx.files[si];
    L.push(...surfaceHeading(s, files, multi));
    const order = s.items.map((it, i) => ({ it, i }));
    const numbered = order.filter((o) => o.it.num !== undefined).sort((a, b) => a.it.num! - b.it.num!);
    const written = order.filter((o) => o.it.num === undefined && (o.it.kind === 'text' || o.it.kind === 'callout'));
    const others = order.filter((o) => o.it.num === undefined && o.it.kind !== 'text' && o.it.kind !== 'callout');
    const h = multi ? '###' : '##';
    const src = (i: number) => ctx.sources.get(`${si}:${i}`);
    const crop = (it: NoteItem) => (it.crop !== undefined ? files.crops[it.crop] : undefined);
    if (numbered.length) {
      L.push(`${h} Numbered notes`, '');
      for (const o of numbered) L.push(...itemLines(o.it, s, src(o.i), crop(o.it), true));
      L.push('');
    }
    if (written.length) {
      L.push(`${h} Text written on the image`, '');
      for (const o of written) L.push(...itemLines(o.it, s, src(o.i), crop(o.it), false));
      L.push('');
    }
    if (others.length) {
      L.push(`${h} Other marks${numbered.length || written.length ? ' (no note)' : ''}`, '');
      for (const o of others) L.push(...itemLines(o.it, s, src(o.i), crop(o.it), false));
      L.push('');
    }
    if (!s.items.length) L.push('_No marks on this image._', '');
  });
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** Combine several SyncTeX hits into "file:line" or "file:120–128". */
export function summarizeRefs(locs: { file: string; line: number }[]): string | undefined {
  if (!locs.length) return undefined;
  const byFile = new Map<string, number[]>();
  for (const l of locs) {
    const arr = byFile.get(l.file) ?? [];
    arr.push(l.line);
    byFile.set(l.file, arr);
  }
  const parts: string[] = [];
  for (const [file, lines] of byFile) {
    const lo = Math.min(...lines);
    const hi = Math.max(...lines);
    parts.push(lo === hi ? `${file}:${lo}` : `${file}:${lo}–${hi}`);
  }
  return parts.join(', ');
}

export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\$\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m));
}
