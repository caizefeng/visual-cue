import type { Annotation, Rect, SavedSession, SavedSurface, SourceKind } from '../../shared/protocol';
import { isNumbered } from './render';

export interface Surface {
  /** "main" for images and blank canvases, "p<N>" for PDF pages. */
  key: string;
  page?: number;
  width: number;
  height: number;
  annotations: Annotation[];
  crop?: Rect;
}

/** Undo state: marks and crops only (the request textarea has its own native undo). */
interface Snapshot {
  s: { k: string; a: Annotation[]; c?: Rect }[];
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
   * Numbering of numbered marks, in page order then drawing order: across all
   * surfaces, or only `only` (the one page an annotator opened on a single page shows).
   */
  numbering(only?: string): Map<string, number> {
    const m = new Map<string, number>();
    let n = 1;
    for (const s of this.ordered()) {
      if (only !== undefined && s.key !== only) continue;
      for (const a of s.annotations) if (isNumbered(a)) m.set(a.id, n++);
    }
    return m;
  }

  find(id: string): { surface: Surface; ann: Annotation; index: number } | undefined {
    for (const s of this.surfaces.values()) {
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
    return JSON.stringify(snap);
  }

  restoreSnapshot(json: string): void {
    const snap = JSON.parse(json) as Snapshot;
    const seen = new Set<string>();
    for (const e of snap.s) {
      const s = this.surfaces.get(e.k);
      if (!s) continue;
      s.annotations = e.a;
      s.crop = e.c;
      seen.add(e.k);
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

  /** Load a saved session; surfaces that already exist get their marks immediately. */
  loadSession(session: SavedSession): void {
    this.instruction = session.instruction ?? '';
    this.label = session.exportLabel ?? '';
    if (session.images) for (const [k, v] of Object.entries(session.images)) this.images.set(k, v);
    if (session.blankBase) this.blankBase = session.blankBase;
    let maxSeq = 0;
    let maxImg = 0;
    for (const [key, saved] of Object.entries(session.surfaces)) {
      for (const a of saved.annotations) {
        const n = parseInt(a.id.slice(1), 36);
        if (Number.isFinite(n)) maxSeq = Math.max(maxSeq, n);
        if (a.kind === 'image') {
          const m = /^img:(\d+)$/.exec(a.src);
          if (m) maxImg = Math.max(maxImg, Number(m[1]));
        }
      }
      const s = this.surfaces.get(key);
      if (s) {
        s.annotations = saved.annotations;
        s.crop = saved.crop;
      } else {
        this.pending.set(key, saved);
      }
    }
    this.seq = Math.max(this.seq, maxSeq + 1);
    this.imgSeq = Math.max(this.imgSeq, maxImg + 1);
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

  push(snapshot: string): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  undo(current: string): string | undefined {
    const s = this.undoStack.pop();
    if (s !== undefined) this.redoStack.push(current);
    return s;
  }

  redo(current: string): string | undefined {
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
