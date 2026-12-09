
/** Binary data on the webview wire: ArrayBuffer preferred (see shared/bytes.ts). */
export type Binary = Uint8Array | ArrayBuffer;
// Types shared by the extension host (Node) and the annotator webview (browser).
// Keep this file free of runtime imports so both bundles can include it.

export type SourceKind = 'image' | 'pdf' | 'blank';

export type AnnotationKind =
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'pen'
  | 'highlighter'
  | 'text'
  | 'callout'
  | 'pin'
  | 'image'
  | 'move';

interface AnnBase {
  id: string;
  color: string;
  /** Optional free-text note attached to the mark (shown numbered in the legend). */
  note?: string;
}

export interface RectAnn extends AnnBase {
  kind: 'rect' | 'ellipse';
  x: number;
  y: number;
  w: number;
  h: number;
  width: number;
  dash?: boolean;
}

/** "Move this region to there": source box plus displacement of its target position. */
export interface MoveAnn extends AnnBase {
  kind: 'move';
  x: number;
  y: number;
  w: number;
  h: number;
  dx: number;
  dy: number;
  width: number;
}

export interface LineAnn extends AnnBase {
  kind: 'line' | 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  dash?: boolean;
  /** Arrow heads: at the end only (default) or at both ends (dimension arrow). */
  heads?: 'end' | 'both';
}

export interface StrokeAnn extends AnnBase {
  kind: 'pen' | 'highlighter';
  /** Flat list of points: x0, y0, x1, y1, ... */
  pts: number[];
  width: number;
}

export interface TextAnn extends AnnBase {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  fontSize: number;
}

export interface CalloutAnn extends AnnBase {
  kind: 'callout';
  /** Point the callout refers to. */
  ax: number;
  ay: number;
  /** Top-left of the text box. */
  x: number;
  y: number;
  /** Maximum box width (the box shrinks to fit short text). */
  w: number;
  text: string;
  fontSize: number;
  width: number;
}

export interface PinAnn extends AnnBase {
  kind: 'pin';
  x: number;
  y: number;
  r: number;
}

export interface ImageAnn extends AnnBase {
  kind: 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  /** Key into the session image store (e.g. "img:3"). */
  src: string;
}

export type Annotation = RectAnn | MoveAnn | LineAnn | StrokeAnn | TextAnn | CalloutAnn | PinAnn | ImageAnn;

export interface Pt {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SavedSurface {
  annotations: Annotation[];
  crop?: Rect;
}

export interface SavedSession {
  version: 1;
  savedAt: number;
  instruction: string;
  surfaces: Record<string, SavedSurface>;
  canvasSize?: { width: number; height: number };
  /** Base image of a blank canvas that was pasted in (data URL), if any. */
  blankBase?: string;
  /** Images placed on the canvas, keyed by ImageAnn.src. */
  images?: Record<string, string>;
  exportLabel?: string;
}

export interface WebviewSettings {
  maxExportSize: number;
  legend: boolean;
  includeCleanCopy: boolean;
  detailCrops: 'auto' | 'always' | 'never';
}

/**
 * Zoom and scroll position of a pdf.js viewer (LaTeX Workshop's), which reports no
 * page number. The webview works out the page in view from it (shared/viewerpage.ts).
 */
export interface ViewerHint {
  /** pdf.js `currentScaleValue`: a number ("1.5") or a preset ("auto", "page-width", "page-fit", "page-height", "page-actual"). */
  scale: string;
  scrollTop: number;
  /** pdf.js ScrollMode: 0 vertical, 1 horizontal, 2 wrapped, 3 page by page. */
  scrollMode: number;
  /** pdf.js SpreadMode: 0 none, 1 odd, 2 even. */
  spreadMode: number;
  /** The viewer's sidebar (thumbnails, outline) is open, which narrows the page area. */
  sidebarOpen: boolean;
}

// ---------------------------------------------------------------- host -> webview

export interface InitMessage {
  type: 'init';
  sessionKey: string;
  kind: SourceKind;
  title: string;
  source?: { name: string; path: string };
  bytes?: Binary;
  mime?: string;
  /**
   * PDF page (1-based) the user is looking at. With `page` or `viewer` the annotator
   * shows only that page; without, it shows all pages with thumbnails.
   */
  page?: number;
  /** Where the PDF viewer the command came from is scrolled; the page is derived from it. */
  viewer?: ViewerHint;
  /** PDF point (pt, top-left origin) to centre on, e.g. from a SyncTeX forward search. */
  focus?: { x: number; y: number };
  canvasSize?: { width: number; height: number };
  /** Blank canvas opened to receive a pasted screenshot. */
  expectPaste?: boolean;
  settings: WebviewSettings;
  restore?: SavedSession;
  assets: { workerUrl: string; cMapUrl: string; standardFontDataUrl: string; wasmUrl: string; iccUrl: string };
}

export interface ExportResultMessage {
  type: 'exportResult';
  ok: boolean;
  message: string;
  files?: string[];
}

export interface InsertImageMessage {
  type: 'insertImage';
  bytes: Binary;
  mime: string;
  name: string;
}

export interface GotoMessage {
  type: 'goto';
  page?: number;
  viewer?: ViewerHint;
  focus?: { x: number; y: number };
}

export type HostToWebview = InitMessage | ExportResultMessage | InsertImageMessage | GotoMessage;

// ---------------------------------------------------------------- webview -> host

/** One mark, described in document units (image pixels, PDF points or canvas pixels). */
export interface NoteItem {
  /** Badge number shown in the image, when the mark is numbered. */
  num?: number;
  kind: AnnotationKind;
  note?: string;
  /** Text written on the image (text labels and callouts). */
  text?: string;
  color: string;
  dashed?: boolean;
  heads?: 'end' | 'both';
  box?: Rect;
  from?: Pt;
  to?: Pt;
  at?: Pt;
  /** Move marks: displacement of the boxed content. */
  delta?: Pt;
  /** PDF only: text covered by the mark. */
  textUnder?: string;
  /** PDF only: text next to the point the mark refers to. */
  textNear?: string;
  /** PDF only: points (pt, top-left origin) for SyncTeX lookup. */
  probes?: Pt[];
  /** The mark lies (partly) outside the exported crop region. */
  outsideRegion?: boolean;
  /** Index into ExportSurface.crops of the detail crop showing this mark. */
  crop?: number;
}

export interface DetailCrop {
  png: Binary;
  region: Rect;
  pixelWidth: number;
  pixelHeight: number;
}

export interface ExportSurface {
  key: string;
  page?: number;
  png: Binary;
  clean?: Binary;
  pixelWidth: number;
  pixelHeight: number;
  docWidth: number;
  docHeight: number;
  unit: 'px' | 'pt';
  region: Rect;
  cropped: boolean;
  /** Export pixels per document unit (image region only, legend excluded). */
  scale: number;
  legendPlacement: 'none' | 'right' | 'bottom';
  items: NoteItem[];
  crops: DetailCrop[];
}

export interface ExportPayload {
  kind: SourceKind;
  instruction: string;
  label: string;
  pageCount?: number;
  canvasSize?: { width: number; height: number };
  surfaces: ExportSurface[];
}

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'export'; payload: ExportPayload }
  /** `sameBlobs`: blankBase and images left out, being the same as in this panel's last save. */
  | { type: 'saveSession'; sessionKey: string; session: SavedSession; sameBlobs?: boolean }
  | { type: 'pickImage' }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string }
  | { type: 'openSettings' }
  /** The PDF page shown (for the tab title). */
  | { type: 'page'; page: number; single: boolean };
