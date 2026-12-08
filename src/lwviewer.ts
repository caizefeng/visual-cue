// Where LaTeX Workshop's PDF viewer is scrolled, so the annotator can open the page the
// user is looking at. LaTeX Workshop exports no API for this. Its viewer uploads its
// zoom and scroll offset (no page number) to the extension on every 'scrollend', and
// keeps them on its panel objects. Its modules are plain CommonJS files loaded in the
// same extension host as ours, so we read the already loaded module from require.cache,
// and never require() a second copy. Anything unexpected → undefined (no page known).

import * as vscode from 'vscode';
import type { ViewerHint } from '../shared/protocol';

const LW_ID = 'james-yu.latex-workshop';
const MANAGER = /latex-workshop[^\\/]*[\\/]out[\\/]src[\\/]preview[\\/]viewer[\\/]pdfviewermanager\.js$/i;

interface LwPanel {
  webviewPanel?: vscode.WebviewPanel;
  state?: Record<string, unknown>;
}

export interface ViewerLookup {
  /** A LaTeX Workshop viewer panel for the PDF is shown in VS Code. */
  shown: boolean;
  /** Its scroll state; missing until the viewer first scrolls (then it shows page 1). */
  hint?: ViewerHint;
}

function managerModule(): { getPanels?: (uri: vscode.Uri) => Set<LwPanel> | undefined } | undefined {
  const ext = vscode.extensions.getExtension(LW_ID);
  if (!ext?.isActive) return undefined;
  const cache = require.cache;
  let fallback: NodeModule | undefined;
  for (const key of Object.keys(cache)) {
    if (!MANAGER.test(key)) continue;
    const mod = cache[key];
    // Prefer the copy inside the active LaTeX Workshop (several versions may be on disk).
    if (key.toLowerCase().startsWith(ext.extensionPath.toLowerCase())) return mod?.exports;
    fallback ??= mod;
  }
  return fallback?.exports;
}

function toHint(state: Record<string, unknown>): ViewerHint | undefined {
  const scale = state.scale;
  const scrollTop = Number(state.scrollTop);
  if ((typeof scale !== 'string' && typeof scale !== 'number') || !Number.isFinite(scrollTop)) return undefined;
  return {
    scale: String(scale),
    scrollTop,
    scrollMode: Number(state.scrollMode ?? 0),
    spreadMode: Number(state.spreadMode ?? 0),
    sidebarOpen: Number(state.sidebarView ?? 0) > 0,
  };
}

/** LaTeX Workshop's viewer state for a PDF shown in a VS Code tab, if any. */
export function lwViewerState(pdf: vscode.Uri, log: (s: string) => void): ViewerLookup | undefined {
  try {
    const manager = managerModule();
    if (typeof manager?.getPanels !== 'function') return undefined;
    const panels = [...(manager.getPanels(pdf) ?? [])].filter((p) => p.webviewPanel?.visible);
    if (!panels.length) return undefined;
    // The tab the button was clicked in is the active one.
    const panel = panels.find((p) => p.webviewPanel?.active) ?? panels[0];
    const hint = panel.state ? toHint(panel.state) : undefined;
    if (panel.state && !hint) log(`LaTeX Workshop viewer state not understood: ${JSON.stringify(panel.state).slice(0, 300)}`);
    return { shown: true, hint };
  } catch (e) {
    log(`LaTeX Workshop viewer state unavailable: ${(e as Error).message}`);
    return undefined;
  }
}
