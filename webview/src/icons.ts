// 20x20 stroke icons (currentColor).

const wrap = (body: string) =>
  `<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS: Record<string, string> = {
  select: wrap('<path d="M4.5 2.5v13l3.3-3.2 2.4 5.4 2.1-.9-2.4-5.3h4.6z"/>'),
  pan: wrap(
    '<path d="M10 2.5v15M2.5 10h15M10 2.5 7.8 4.7M10 2.5l2.2 2.2M10 17.5l-2.2-2.2M10 17.5l2.2-2.2M2.5 10l2.2-2.2M2.5 10l2.2 2.2M17.5 10l-2.2-2.2M17.5 10l-2.2 2.2"/>',
  ),
  rect: wrap('<rect x="3" y="5" width="14" height="10" rx="1.5"/>'),
  ellipse: wrap('<ellipse cx="10" cy="10" rx="7.5" ry="5.5"/>'),
  arrow: wrap('<path d="M3.5 16.5 16 4M9 4h7v7"/>'),
  darrow: wrap('<path d="M4.5 15.5l11-11M10 4.5h5.5V10M4.5 10v5.5H10"/>'),
  line: wrap('<path d="M2.5 10h15" stroke-dasharray="2.6 2"/><path d="M4 6.5v7M16 6.5v7" stroke-width="1.2"/>'),
  move: wrap(
    '<rect x="2.5" y="9.5" width="6.5" height="6.5" rx=".8" stroke-dasharray="2 1.4"/><rect x="11" y="3" width="6.5" height="6.5" rx=".8"/><path d="M7.5 8.5 11 6.2"/>',
  ),
  pen: wrap('<path d="M3 16c2.5-4.5 4.5-1 7-5.5s4-5.5 7-7.5"/>'),
  highlighter: wrap('<path d="m5 12.5 7.5-7.5 3 3-7.5 7.5H5z"/><path d="M3 18h14" stroke-width="3" stroke-opacity=".45"/>'),
  text: wrap('<path d="M4 5.5V3.5h12v2M10 3.5v13M7.5 16.5h5"/>'),
  callout: wrap('<path d="M3 3.5h14v9.5H9.5L5.5 17v-4H3z"/><path d="M6 7h8M6 10h5" stroke-width="1.3"/>'),
  pin: wrap('<circle cx="10" cy="10" r="7"/><path d="M8.6 7.6 10.4 6.4v7.2" stroke-width="1.7"/>'),
  crop: wrap('<path d="M6 2v12h12M2 6h12v12"/>'),
  undo: wrap('<path d="M7 4.5 3 8.5l4 4M3 8.5h9a5 5 0 0 1 0 10H9"/>'),
  redo: wrap('<path d="m13 4.5 4 4-4 4M17 8.5H8a5 5 0 0 0 0 10h3"/>'),
  trash: wrap('<path d="M3.5 6h13M8 6V4h4v2M5.5 6l1 11h7l1-11"/>'),
  clear: wrap('<path d="M3 17h14M6 13.5 13.5 6M6 6l7.5 7.5"/>'),
  zoomIn: wrap('<circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4.5 4.5M6 8.5h5M8.5 6v5"/>'),
  zoomOut: wrap('<circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4.5 4.5M6 8.5h5"/>'),
  fit: wrap('<path d="M3 7.5V3h4.5M12.5 3H17v4.5M17 12.5V17h-4.5M7.5 17H3v-4.5"/>'),
  prev: wrap('<path d="m12.5 4-6 6 6 6"/>'),
  next: wrap('<path d="m7.5 4 6 6-6 6"/>'),
  image: wrap('<rect x="2.5" y="4" width="15" height="12" rx="1.2"/><circle cx="7" cy="8" r="1.4"/><path d="m2.5 14 4.5-4 4 3.5 2.5-2 4 3"/>'),
  send: wrap('<path d="M2.5 9.5 17.5 3l-5 14.5-3-6.5z"/><path d="m9.5 11 8-8"/>'),
  dash: wrap('<path d="M2.5 10h3M8.5 10h3M14.5 10h3" stroke-width="2.2"/>'),
  settings: wrap(
    '<circle cx="10" cy="10" r="2.5"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/>',
  ),
};
