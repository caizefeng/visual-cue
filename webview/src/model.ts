import type { Annotation, Rect, SavedSession, SavedSurface, SourceKind } from '../../shared/protocol';

// No DOM here: the model is unit-tested in Node (test/unit/model.test.ts).

/** Marks that get a number (in the legend and the notes): pins, and marks with a note. */
export function isNumbered(a: Annotation): boolean {
  if (a.kind === 'pin') return true;
  if (a.kind === 'text' || a.kind === 'callout') return false;
  return !!a.note && a.note.trim().length > 0;
}

export interface Surface {
  /** "main" for images and blank canvases, "p<N>" for PDF pages. */
  key: string;
  page?: number;
  width: number;
  height: number;
  annotations: Annotation[];
  crop?: Rect;
}

/**
 * Undo state: marks and crops of every page, restored pages not opened yet included
 * (the request textarea has its own native undo).
 */
interface Snapshot {
  s: { k: string; a: Annotation[]; c?: Rect }[];
}

/** Page number of a surface key ("p3" → 3; "main" → 0). */
function pageOfKey(key: string): number {
  const m = /^p(\d+)$/.exec(key);
  return m ? Number(m[1]) : 0;
}

export class DocModel {
  readonly surfaces = new Map<string, Surface>();
  instruction = '';
  label = '';
  /** Images placed on the canvas: key -> data URL. */
  readonly images = new Map<string, string>();
  /** Pasted base image of a blank canvas (data URL). */
  blankBase?: string;
  currentKey = 'main';
  private seq = 1;
  private imgSeq = 1;
  /** Restored surfaces whose size is not known yet (PDF pages not visited). */
  private pending = new Map<string, SavedSurface>();

  constructor(public kind: SourceKind) {}

  newId(): string {
    return 'a' + (this.seq++).toString(36);
  }

  addImage(dataUrl: string): string {
    const key = `img:${this.imgSeq++}`;
    this.images.set(key, dataUrl);
    return key;
  }

  current(): Surface {
    const s = this.surfaces.get(this.currentKey);
    if (!s) throw new Error(`no surface ${this.currentKey}`);
    return s;
  }

  hasCurrent(): boolean {
    return this.surfaces.has(this.currentKey);
  }

  ensure(key: string, width: number, height: number, page?: number): Surface {
    let s = this.surfaces.get(key);
    if (!s) {
      s = { key, page, width, height, annotations: [] };
      const p = this.pending.get(key);
      if (p) {
        s.annotations = p.annotations;
        s.crop = p.crop;
        this.pending.delete(key);
      }
      this.surfaces.set(key, s);
    } else {
      s.width = width;
      s.height = height;
    }
    return s;
  }

  /** Surfaces in page order (pending restored ones are not included). */
  ordered(): Surface[] {
    return [...this.surfaces.values()].sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
  }

  /** Pages with annotations, including restored pages not visited yet. */
  annotatedPages(): number[] {
    const pages = new Set<number>();
    for (const s of this.surfaces.values()) if (s.page && (s.annotations.length || s.crop)) pages.add(s.page);
    for (const [k, p] of this.pending) if (p.annotations.length || p.crop) pages.add(Number(k.slice(1)));
    return [...pages].sort((a, b) => a - b);
  }

  pendingKeys(): string[] {
    return [...this.pending.keys()];
  }

  /**
   * Numbering of numbered marks, in page order then drawing order: across all pages
   * (restored ones not opened yet too, as the export numbers them), or only `only`
   * (the one page an annotator opened on a single page shows).
   */
  numbering(only?: string): Map<string, number> {
    const pages: { key: string; page: number; annotations: Annotation[] }[] = [];
    for (const s of this.surfaces.values()) pages.push({ key: s.key, page: s.page ?? 0, annotations: s.annotations });
    for (const [key, p] of this.pending) pages.push({ key, page: pageOfKey(key), annotations: p.annotations });
    pages.sort((a, b) => a.page - b.page);
    const m = new Map<string, number>();
    let n = 1;
    for (const s of pages) {
      if (only !== undefined && s.key !== only) continue;
      for (const a of s.annotations) if (isNumbered(a)) m.set(a.id, n++);
    }
    return m;
  }

  /** A mark by id, on surface `key` if given (cards know their page). */
  find(id: string, key?: string): { surface: Surface; ann: Annotation; index: number } | undefined {
    for (const s of this.surfaces.values()) {
      if (key !== undefined && s.key !== key) continue;
      const index = s.annotations.findIndex((a) => a.id === id);
      if (index >= 0) return { surface: s, ann: s.annotations[index], index };
    }
    return undefined;
  }

  count(): number {
    let n = 0;
    for (const s of this.surfaces.values()) n += s.annotations.length;
    for (const p of this.pending.values()) n += p.annotations.length;
    return n;
  }

  snapshot(): string {
    const snap: Snapshot = {
      s: [...this.surfaces.values()].map((s) => ({ k: s.key, a: s.annotations, c: s.crop })),
    };
    for (const [k, p] of this.pending) snap.s.push({ k, a: p.annotations, c: p.crop });
    return JSON.stringify(snap);
  }

  /**
   * Back to a snapshot. A page opened since it was taken gets its marks from it (they
   * were pending then); one not opened yet stays pending, with the snapshot's marks.
   */
  restoreSnapshot(json: string): void {
    const snap = JSON.parse(json) as Snapshot;
    const seen = new Set<string>();
    this.pending = new Map();
    for (const e of snap.s) {
      const s = this.surfaces.get(e.k);
      if (s) {
        s.annotations = e.a;
        s.crop = e.c;
        seen.add(e.k);
      } else if (e.a.length || e.c) {
        this.pending.set(e.k, { annotations: e.a, crop: e.c });
      }
    }
    for (const s of this.surfaces.values()) {
      if (!seen.has(s.key)) {
        s.annotations = [];
        s.crop = undefined;
      }
    }
  }

  toSession(canvasSize?: { width: number; height: number }): SavedSession {
    const surfaces: Record<string, SavedSurface> = {};
    for (const [k, p] of this.pending) surfaces[k] = p;
    for (const s of this.surfaces.values()) {
      if (s.annotations.length || s.crop) surfaces[s.key] = { annotations: s.annotations, crop: s.crop };
    }
    const used = new Set<string>();
    for (const s of Object.values(surfaces)) for (const a of s.annotations) if (a.kind === 'image') used.add(a.src);
    const images: Record<string, string> = {};
    for (const k of used) {
      const v = this.images.get(k);
      if (v) images[k] = v;
    }
    return {
      version: 1,
      savedAt: Date.now(),
      instruction: this.instruction,
      surfaces,
      canvasSize,
      blankBase: this.blankBase,
      images,
      exportLabel: this.label,
    };
  }

  /**
   * Load a saved session. Its marks join any already made: pages already open get
   * them at once, the others when opened. Ids and image keys already in use are
   * renumbered, so a mark is never mistaken for another. Text already typed into the
   * Request and export name boxes is kept.
   */
  loadSession(session: SavedSession): void {
    if (!this.instruction.trim()) this.instruction = session.instruction ?? '';
    if (!this.label.trim()) this.label = session.exportLabel ?? '';
    if (session.blankBase) this.blankBase = session.blankBase;
    const surfaces = structuredClone(session.surfaces);
    let maxSeq = 0;
    let maxImg = 0;
    for (const saved of Object.values(surfaces)) {
      for (const a of saved.annotations) {
        const n = parseInt(a.id.slice(1), 36);
        if (Number.isFinite(n)) maxSeq = Math.max(maxSeq, n);
        if (a.kind === 'image') {
          const m = /^img:(\d+)$/.exec(a.src);
          if (m) maxImg = Math.max(maxImg, Number(m[1]));
        }
      }
    }
    this.seq = Math.max(this.seq, maxSeq + 1);
    this.imgSeq = Math.max(this.imgSeq, maxImg + 1);
    const srcMap = new Map<string, string>();
    for (const [k, v] of Object.entries(session.images ?? {})) {
      const mine = this.images.get(k);
      if (mine !== undefined && mine !== v) {
        const nk = `img:${this.imgSeq++}`;
        srcMap.set(k, nk);
        this.images.set(nk, v);
      } else {
        this.images.set(k, v);
      }
    }
    const used = new Set<string>();
    for (const s of this.surfaces.values()) for (const a of s.annotations) used.add(a.id);
    for (const p of this.pending.values()) for (const a of p.annotations) used.add(a.id);
    for (const [key, saved] of Object.entries(surfaces)) {
      for (const a of saved.annotations) {
        if (used.has(a.id)) a.id = this.newId();
        used.add(a.id);
        if (a.kind === 'image') a.src = srcMap.get(a.src) ?? a.src;
      }
      const into = this.surfaces.get(key) ?? this.pending.get(key);
      if (into) {
        into.annotations = [...into.annotations, ...saved.annotations];
        into.crop ??= saved.crop;
      } else if (saved.annotations.length || saved.crop) {
        this.pending.set(key, saved);
      }
    }
  }

  clearAll(): void {
    for (const s of this.surfaces.values()) {
      s.annotations = [];
      s.crop = undefined;
    }
    this.pending.clear();
  }
}

export class History {
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  /** The last step's merge key and time: repeats of one action (nudges) within a second make one step. */
  private last: { key: string; at: number } | null = null;

  push(snapshot: string, mergeKey?: string): void {
    const now = performance.now();
    this.redoStack.length = 0;
    if (mergeKey !== undefined && this.last?.key === mergeKey && now - this.last.at < 1000) {
      this.last.at = now; // same burst: the step before it already holds the state to go back to
      return;
    }
    this.last = mergeKey !== undefined ? { key: mergeKey, at: now } : null;
    this.undoStack.push(snapshot);
    if (this.undoStack.length > 300) this.undoStack.shift();
  }

  undo(current: string): string | undefined {
    this.last = null;
    const s = this.undoStack.pop();
    if (s !== undefined) this.redoStack.push(current);
    return s;
  }

  redo(current: string): string | undefined {
    this.last = null;
    const s = this.redoStack.pop();
    if (s !== undefined) this.undoStack.push(current);
    return s;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
}
