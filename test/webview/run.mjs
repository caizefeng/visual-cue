// Browser harness for the annotator webview: serves media/ + fixtures, fakes
// the VS Code webview API, drives the UI with real mouse/keyboard input and
// simulates the extension host's export handling (files + notes).
//
//   node test/webview/run.mjs [image|pdf|single|blank|restore|paste|sidebar|sidebarPdf|editing|tools|restorePdf|restoreLate|layout|all] [--headed]
//
// Output: test-results/webview/<scenario>/ (screenshots, exported PNGs, notes).

import { build } from 'esbuild';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'test-results', 'webview');
const FIX = path.join(ROOT, 'test', 'fixtures');
const args = process.argv.slice(2);
const which = args.find((a) => !a.startsWith('--')) ?? 'all';
const headed = args.includes('--headed');

// ------------------------------------------------------------ host-side modules

async function loadHostModules() {
  const outfile = path.join(OUT, '.host.cjs');
  fs.mkdirSync(OUT, { recursive: true });
  await build({
    stdin: {
      contents: "export * from './src/notes'; export * from './src/synctex';",
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'error',
  });
  return createRequire(import.meta.url)(outfile);
}

// ------------------------------------------------------------ static server

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};

const THEME = `
  --vscode-font-family: "Segoe UI", system-ui, sans-serif;
  --vscode-editor-font-family: Consolas, monospace;
  --vscode-foreground: #cccccc;
  --vscode-descriptionForeground: #9d9d9d;
  --vscode-editor-background: #1f1f1f;
  --vscode-sideBar-background: #181818;
  --vscode-editorGroupHeader-tabsBackground: #181818;
  --vscode-panel-border: #2b2b2b;
  --vscode-focusBorder: #0078d4;
  --vscode-button-background: #0078d4;
  --vscode-button-foreground: #ffffff;
  --vscode-button-hoverBackground: #026ec1;
  --vscode-input-background: #313131;
  --vscode-input-foreground: #cccccc;
  --vscode-input-border: #3c3c3c;
  --vscode-inputOption-activeBackground: rgba(36, 137, 219, 0.51);
  --vscode-inputOption-activeBorder: #2488db;
  --vscode-toolbar-hoverBackground: rgba(90, 93, 94, 0.31);
  --vscode-editorWidget-background: #202020;
  --vscode-editorWidget-foreground: #cccccc;
  --vscode-editorWidget-border: #454545;
  --vscode-notifications-background: #1f1f1f;
  --vscode-notifications-foreground: #cccccc;
`;

const HARNESS = `<!DOCTYPE html>
<html lang="en" style='${THEME.replace(/\n/g, ' ')}'>
<head>
<meta charset="UTF-8">
<link rel="stylesheet" href="/media/webview.css">
<script>
  window.__posted = [];
  window.__state = undefined;
  window.acquireVsCodeApi = () => ({
    postMessage: (m) => window.__posted.push(m),
    setState: (s) => { window.__state = s; },
    getState: () => window.__state,
  });
</script>
<script type="module" src="/media/webview.js"></script>
</head>
<body class="vscode-dark"></body>
</html>`;

function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/harness.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(HARNESS);
      return;
    }
    const file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ------------------------------------------------------------ browser helpers

function findBrowser() {
  const cands = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  return cands.find((c) => fs.existsSync(c));
}

class Harness {
  constructor(page, dir) {
    this.page = page;
    this.dir = dir;
    this.shot = 0;
    this.errors = [];
    page.on('console', (m) => {
      if ((m.type() === 'error' || m.type() === 'warning') && !/Failed to load resource/.test(m.text())) this.errors.push(`[console.${m.type()}] ${m.text()}`);
    });
    page.on('pageerror', (e) => this.errors.push(`[pageerror] ${e.message}`));
    page.on('response', (r) => {
      if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) this.errors.push(`[http ${r.status()}] ${r.url()}`);
    });
  }

  async open(port) {
    await this.page.goto(`http://127.0.0.1:${port}/harness.html`);
    await this.page.waitForFunction(() => window.__posted.some((m) => m.type === 'ready'));
  }

  /** Send the host's init message; `file` is a path under the project root. */
  async init(opts) {
    await this.page.evaluate(async (o) => {
      const base = location.origin + '/media/pdfjs/';
      const init = {
        type: 'init',
        sessionKey: 'test',
        kind: o.kind,
        title: o.title,
        settings: { maxExportSize: 2000, legend: true, includeCleanCopy: !!o.clean, detailCrops: o.detailCrops ?? 'auto' },
        assets: {
          workerUrl: base + 'pdf.worker.min.mjs',
          cMapUrl: base + 'cmaps/',
          standardFontDataUrl: base + 'standard_fonts/',
          wasmUrl: base + 'wasm/',
          iccUrl: base + 'iccs/',
        },
        restore: o.restore,
      };
      if (o.file) {
        init.bytes = new Uint8Array(await (await fetch('/' + o.file)).arrayBuffer());
        init.mime = o.mime;
        init.source = { name: o.title, path: '/remote/project/' + o.file };
        init.page = o.page;
        init.viewer = o.viewer;
      } else {
        init.canvasSize = o.canvasSize ?? { width: 1600, height: 1000 };
        init.expectPaste = !!o.expectPaste;
      }
      window.dispatchEvent(new MessageEvent('message', { data: init }));
    }, opts);
    await this.page.waitForFunction(() => document.querySelector('.loading')?.hidden === true, null, { timeout: 30000 });
    await this.page.waitForTimeout(400);
  }

  async screenshot(name) {
    const f = path.join(this.dir, `${String(++this.shot).padStart(2, '0')}_${name}.png`);
    await this.page.screenshot({ path: f });
    return f;
  }

  /** Screen position of a document point. */
  async screen(x, y) {
    return this.page.evaluate(
      ([x, y]) => {
        const ed = window.__visualLink.editor;
        const r = document.querySelector('.viewport').getBoundingClientRect();
        return { x: r.left + ed.tx + x * ed.z, y: r.top + ed.ty + y * ed.z };
      },
      [x, y],
    );
  }

  async key(k) {
    await this.page.keyboard.press(k);
    await this.page.waitForTimeout(60);
  }

  async drag(x1, y1, x2, y2, opts = {}) {
    const a = await this.screen(x1, y1);
    const b = await this.screen(x2, y2);
    await this.page.mouse.move(a.x, a.y);
    await this.page.mouse.down();
    const steps = opts.steps ?? 12;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const wob = opts.wobble ? Math.sin(t * Math.PI * 3) * opts.wobble : 0;
      await this.page.mouse.move(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + wob);
    }
    await this.page.mouse.up();
    await this.page.waitForTimeout(80);
  }

  async stroke(points) {
    const pts = [];
    for (const [x, y] of points) pts.push(await this.screen(x, y));
    await this.page.mouse.move(pts[0].x, pts[0].y);
    await this.page.mouse.down();
    for (let i = 1; i < pts.length; i++) await this.page.mouse.move(pts[i].x, pts[i].y, { steps: 4 });
    await this.page.mouse.up();
    await this.page.waitForTimeout(80);
  }

  async click(x, y) {
    const a = await this.screen(x, y);
    await this.page.mouse.click(a.x, a.y);
    await this.page.waitForTimeout(80);
  }

  async hover(x, y) {
    const a = await this.screen(x, y);
    await this.page.mouse.move(a.x, a.y, { steps: 8 });
    await this.page.waitForTimeout(60);
  }

  async type(text) {
    await this.page.keyboard.type(text, { delay: 5 });
    await this.page.waitForTimeout(60);
  }

  async state() {
    return this.page.evaluate(() => {
      const app = window.__visualLink;
      const out = {};
      for (const [k, s] of app.doc.surfaces) out[k] = { n: s.annotations.length, kinds: s.annotations.map((a) => a.kind), crop: s.crop };
      return { surfaces: out, numbers: [...app.numbers().entries()], instruction: app.doc.instruction };
    });
  }

  /** Click Export and return the payload (PNG bytes as base64). */
  async exportPayload() {
    const before = await this.page.evaluate(() => window.__posted.length);
    await this.page.click('header.toolbar button.export');
    await this.page.waitForFunction((n) => window.__posted.slice(n).some((m) => m.type === 'export'), before, { timeout: 60000 });
    return this.page.evaluate((n) => {
      const msg = window.__posted.slice(n).find((m) => m.type === 'export');
      const b64 = (x) => {
        const u8 = x instanceof ArrayBuffer ? new Uint8Array(x) : x;
        let s = '';
        for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(s);
      };
      const p = msg.payload;
      return {
        ...p,
        surfaces: p.surfaces.map((s) => ({
          ...s,
          png: b64(s.png),
          clean: s.clean ? b64(s.clean) : undefined,
          crops: s.crops.map((c) => ({ ...c, png: b64(c.png) })),
        })),
      };
    }, before);
  }

  async sendExportResult(files) {
    await this.page.evaluate((files) => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'exportResult', ok: true, message: `Saved ${files.length} files. Inserted into terminal “claude”.`, files },
        }),
      );
    }, files);
    await this.page.waitForTimeout(200);
  }

  async lastSession() {
    return this.page.evaluate(() => [...window.__posted].reverse().find((m) => m.type === 'saveSession')?.session);
  }
}

/** Soft checks: log each, fail the scenario at the end with all that failed. */
class Checks {
  constructor() {
    this.failed = [];
  }

  ok(cond, what) {
    console.log(`  ${cond ? 'ok' : 'FAIL'}: ${what}`);
    if (!cond) this.failed.push(what);
  }

  done() {
    if (this.failed.length) throw new Error(`${this.failed.length} check(s) failed:\n    ${this.failed.join('\n    ')}`);
  }
}

/** The marks list as shown, the marks of the current page, and where the focus is. */
function listState(page) {
  return page.evaluate(() => {
    const app = window.__visualLink;
    const ae = document.activeElement;
    const inCard = ae?.closest?.('li.mark');
    return {
      cards: [...document.querySelectorAll('.marks li.mark')].map((li) => li.dataset.id),
      selCards: [...document.querySelectorAll('.marks li.mark.selected')].map((li) => li.dataset.id),
      marks: app.doc.current().annotations.map((a) => ({ id: a.id, kind: a.kind, note: a.note, text: a.text })),
      count: document.querySelector('.marks-section .count').textContent,
      selected: app.editor.selectedId,
      popup: !document.querySelector('.note-popup').hidden,
      inline: !document.querySelector('.inline-editor').hidden,
      focus: inCard ? `card:${inCard.dataset.id}:${ae.tagName.toLowerCase()}` : ae === document.body ? 'body' : ae?.className || ae?.tagName,
    };
  });
}

// ------------------------------------------------------------ simulated host

function writeExport(host, dir, payload, opts) {
  const stamp = '20261207-153000';
  const base = `${opts.stem}_${stamp}`;
  const files = [];
  payload.surfaces.forEach((s) => {
    const sb = s.page && payload.kind === 'pdf' ? `${base}_p${s.page}` : base;
    const png = `${sb}.png`;
    fs.writeFileSync(path.join(dir, png), Buffer.from(s.png, 'base64'));
    const entry = { png: `.visual-link/${png}`, crops: [] };
    if (s.clean) {
      fs.writeFileSync(path.join(dir, `${sb}_clean.png`), Buffer.from(s.clean, 'base64'));
      entry.clean = `.visual-link/${sb}_clean.png`;
    }
    s.crops.forEach((c, i) => {
      fs.writeFileSync(path.join(dir, `${sb}_d${i + 1}.png`), Buffer.from(c.png, 'base64'));
      entry.crops.push(`.visual-link/${sb}_d${i + 1}.png`);
    });
    files.push(entry);
  });
  const md = host.buildNotes(payload, {
    title: opts.title,
    sourcePath: opts.sourcePath,
    createdAt: new Date(2026, 11, 7, 15, 30),
    files,
    sources: opts.sources ?? new Map(),
    pastedBase: opts.pastedBase,
  });
  fs.writeFileSync(path.join(dir, `${base}.md`), md);
  const slim = { ...payload, surfaces: payload.surfaces.map((s) => ({ ...s, png: `<${s.png.length} b64>`, clean: undefined, crops: s.crops.map((c) => ({ ...c, png: '<b64>' })) })) };
  fs.writeFileSync(path.join(dir, `${base}.payload.json`), JSON.stringify(slim, null, 1));
  return { md, files };
}

/** What panel.lookupSources does, with the cluster paths mapped onto the local fixture copy. */
async function pdfSources(host, payload) {
  const data = await host.loadSynctex(path.join(FIX, 'latex', 'test.synctex.gz'));
  const local = (f) => (path.basename(f) === 'test.tex' ? path.join(FIX, 'latex', 'test.tex') : f);
  const texLines = await host.loadSourceLines(path.join(FIX, 'latex', 'test.tex'));
  const lineOk = (f, l) => path.basename(f) !== 'test.tex' || host.isContentLine(texLines, l);
  const out = new Map();
  payload.surfaces.forEach((s, si) => {
    s.items.forEach((it, ii) => {
      if (!it.probes?.length || !s.page) return;
      const locs = [];
      for (const p of it.probes) {
        const loc = host.reverse(data, s.page, p.x, p.y, { lineOk });
        if (!loc) continue;
        if (path.basename(loc.file) === 'test.tex') loc.line = host.snapToContent(texLines, loc.line);
        locs.push(loc);
      }
      if (!locs.length) return;
      out.set(`${si}:${ii}`, {
        ref: host.summarizeRefs(locs.map((l) => ({ file: path.basename(l.file), line: l.line }))),
        approx: locs.every((l) => l.approx),
        _first: { file: local(locs[0].file), line: locs[0].line },
        _kind: it.kind,
        _textUnder: it.textUnder,
      });
    });
  });
  for (const v of out.values()) {
    if (!v._textUnder || ['rect', 'move', 'ellipse', 'pen'].includes(v._kind)) {
      const g = await host.graphicsNear(v._first.file, v._first.line);
      if (g) v.graphics = g.written;
    }
    delete v._first;
    delete v._kind;
    delete v._textUnder;
  }
  return out;
}

// ------------------------------------------------------------ scenarios

const scenarios = {
  async image(h, host) {
    await h.init({ kind: 'image', title: 'mock_fig.png', file: 'test/fixtures/latex/figures/mock_fig.png', mime: 'image/png' });
    await h.screenshot('loaded');
    // Box around panel (b) + a note.
    await h.key('r');
    await h.drag(1120, 40, 2160, 690);
    await h.key('Enter');
    await h.type('Make panel (b) 20% larger and add axis labels');
    await h.key('Control+Enter');
    // Arrow.
    await h.key('a');
    await h.drag(700, 1000, 420, 1180);
    // Text label.
    await h.key('t');
    await h.click(200, 980);
    await h.type('use log scale');
    await h.key('Control+Enter');
    // Comment box with pointer.
    await h.key('c');
    await h.drag(1700, 150, 1650, 420);
    await h.type('Legend outside the axes,\nupper right');
    await h.key('Escape');
    // Move: box panel (c) then click the target.
    await h.key('m');
    await h.drag(60, 720, 1060, 1400);
    await h.hover(700, 1080);
    await h.click(640, 1080);
    // Dashed horizontal guide.
    await h.key('l');
    await h.page.click('header.toolbar button.dash');
    await h.drag(60, 705, 2180, 705);
    await h.page.click('header.toolbar button.dash');
    // Double arrow (spacing).
    await h.key('d');
    await h.drag(1060, 1000, 1180, 1000);
    // Pin with note (blue).
    await h.key('5');
    await h.key('n');
    await h.click(2050, 1150);
    await h.type('colorbar label missing');
    await h.key('Escape');
    // Freehand loop and highlight (green / yellow).
    await h.key('4');
    await h.key('p');
    await h.stroke([[1500, 900], [1700, 860], [1850, 950], [1800, 1120], [1580, 1150], [1470, 1030], [1505, 905]]);
    await h.key('h');
    await h.stroke([[300, 690], [820, 690]]);
    // Request text.
    await h.page.fill('textarea.instruction', 'Fig. 1 clean-up for the revision.');
    await h.page.click('.viewport');
    await h.screenshot('annotated');

    // Undo / redo round trip.
    const n0 = (await h.state()).surfaces.main.n;
    await h.key('Control+z');
    const n1 = (await h.state()).surfaces.main.n;
    await h.key('Control+Shift+z');
    const n2 = (await h.state()).surfaces.main.n;
    console.log(`  undo/redo: ${n0} -> ${n1} -> ${n2}`);
    if (!(n1 === n0 - 1 && n2 === n0)) throw new Error('undo/redo mismatch');

    // Select the box and open its note from the list.
    await h.key('v');
    await h.click(1640, 45);
    await h.screenshot('selected');

    const payload = await h.exportPayload();
    const { md, files } = writeExport(host, h.dir, payload, { stem: 'mock_fig', title: 'mock_fig.png', sourcePath: 'figures/mock_fig.png' });
    await h.sendExportResult([...files.map((f) => f.png), '.visual-link/mock_fig_20261207-153000.md']);
    await h.screenshot('exported');
    console.log(md);
    return { session: await h.lastSession() };
  },

  async pdf(h, host) {
    // No page given (Explorer): all pages, with thumbnails.
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf' });
    await h.page.waitForTimeout(800);
    await h.screenshot('page1');
    const thumbs = await h.page.evaluate(() => ({ hidden: document.querySelector('.thumbs').hidden, n: document.querySelectorAll('.thumb').length }));
    if (thumbs.hidden || thumbs.n !== 2) throw new Error(`expected 2 thumbnails, got ${JSON.stringify(thumbs)}`);
    // Box around the figure with a note.
    await h.key('r');
    await h.drag(104, 66, 508, 336);
    await h.key('Enter');
    await h.type('Swap panels (c) and (d)');
    await h.key('Control+Enter');
    // Highlight a phrase in the Results paragraph (page 1).
    await h.key('h');
    const words = await h.page.evaluate(async () => {
      const app = window.__visualLink;
      const ws = await app.pdf.words(1);
      return ws.filter((w) => /screening|results\.|summarises/.test(w.text)).map((w) => ({ t: w.text, x: w.x0, y: w.y0, w: w.x1 - w.x0, h: w.y1 - w.y0 }));
    });
    console.log('  words:', JSON.stringify(words));
    const w0 = words.find((w) => w.t.startsWith('summarises'));
    const w1 = words.find((w) => w.t.startsWith('results'));
    if (w0 && w1) await h.stroke([[w0.x + 1, w0.y + w0.h / 2], [w1.x + w1.w - 1, w1.y + w1.h / 2]]);
    await h.screenshot('page1_marked');
    // Page 2: strike-through style line + a pin.
    await h.key('PageDown');
    await h.page.waitForTimeout(900);
    const w2 = await h.page.evaluate(async () => {
      const ws = await window.__visualLink.pdf.words(2);
      return ws.slice(0, 6).map((w) => ({ t: w.text, x: w.x0, y: w.y0, w: w.x1 - w.x0, h: w.y1 - w.y0 }));
    });
    console.log('  page2 words:', JSON.stringify(w2));
    await h.key('o');
    const the2 = w2[3];
    await h.drag(w2[2].x - 3, w2[2].y - 3, the2.x + the2.w + 3, the2.y + the2.h + 3);
    await h.key('Enter');
    await h.type('duplicated "the"');
    await h.key('Control+Enter');
    await h.key('n');
    await h.click(300, 300);
    await h.type('Add a paragraph on limitations here');
    await h.key('Escape');
    await h.screenshot('page2_marked');
    const payload = await h.exportPayload();
    if (payload.surfaces.map((s) => s.page).join(',') !== '1,2') throw new Error(`expected pages 1,2 exported, got ${payload.surfaces.map((s) => s.page)}`);
    const sources = await pdfSources(host, payload);
    const { md } = writeExport(host, h.dir, payload, { stem: 'test', title: 'test.pdf', sourcePath: 'test.pdf', sources });
    console.log(md);
    await h.screenshot('after_export');
  },

  /** Opened from LaTeX Workshop's viewer: only the page in view; default sizes. */
  async single(h) {
    const check = (ok, what) => {
      if (!ok) throw new Error(what);
      console.log(`  ok: ${what}`);
    };
    // test.pdf is US letter (612×792 pt). At zoom 1.25 ("auto" in a wide panel) a page is
    // floor(792 × 1.25 × 4/3) = 1320 px tall, so 1330 px from one page top to the next.
    const hint = (scale, scrollTop) => ({ scale, scrollTop, scrollMode: 0, spreadMode: 0, sidebarOpen: false });
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf', viewer: hint('auto', 1330 + 120) });
    await h.page.waitForTimeout(600);
    const ui = () =>
      h.page.evaluate(() => ({
        page: document.querySelector('.page-input').value,
        thumbsHidden: document.querySelector('.thumbs').hidden,
        pagerHidden: document.querySelector('.pager').hidden,
        status: document.querySelector('span.src')?.textContent ?? '',
        titles: window.__posted.filter((m) => m.type === 'page').map((m) => `${m.page}${m.single ? 's' : ''}`),
      }));
    let u = await ui();
    console.log('  ui:', JSON.stringify(u));
    check(u.page === '2' && u.thumbsHidden && !u.pagerHidden, 'viewer at "auto", 120 px into page 2 → page 2 only, no thumbnails');
    check(u.titles.at(-1) === '2s', 'host told: page 2, single-page (tab title)');
    await h.screenshot('page2_only');

    // Default sizes: thin lines, medium highlighter and text.
    const unit = await h.page.evaluate(() => {
      const s = window.__visualLink.doc.current();
      return Math.max(0.6, Math.max(s.width, s.height) / 1200);
    });
    await h.key('r');
    await h.drag(80, 80, 300, 200);
    await h.key('Enter');
    await h.type('page 2 box');
    await h.key('Control+Enter');
    await h.key('h');
    await h.stroke([[80, 400], [300, 400]]);
    await h.key('t');
    await h.click(80, 500);
    await h.type('label');
    await h.key('Control+Enter');
    const widths = await h.page.evaluate(() =>
      window.__visualLink.doc.current().annotations.map((a) => ({ kind: a.kind, width: a.width, fontSize: a.fontSize })),
    );
    console.log('  marks:', JSON.stringify(widths), 'unit', unit.toFixed(3));
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    check(near(widths[0].width, 2 * unit), 'box line width = S (2 × unit)');
    check(near(widths[1].width, 14 * unit), 'highlighter = M (14 × unit)');
    check(near(widths[2].fontSize, 20 * unit), 'text = M (20 × unit)');
    const sizeButtons = async () =>
      h.page.evaluate(() => {
        const b = document.querySelector('header.toolbar button.size.active');
        return `${b?.textContent} ${b?.title.split(' ').slice(0, 2).join(' ')}`;
      });
    await h.key('r');
    const sRect = await sizeButtons();
    await h.key('t');
    const sText = await sizeButtons();
    await h.key('h');
    const sHl = await sizeButtons();
    console.log(`  size buttons: box "${sRect}", text "${sText}", highlighter "${sHl}"`);
    check(sRect.startsWith('S Line') && sText.startsWith('M Text') && sHl.startsWith('M Highlighter'), 'size buttons follow the tool');
    await h.key('r');
    await h.key(']');
    await h.drag(400, 80, 520, 200);
    const w2 = await h.page.evaluate(() => window.__visualLink.doc.current().annotations.at(-1).width);
    check(near(w2, 4 * unit), '] makes the next box M');
    await h.key('t');
    check((await sizeButtons()).startsWith('M Text'), 'text size unchanged by ] on the box tool');
    await h.key('Control+z');

    // Export: only page 2, numbered from 1.
    let payload = await h.exportPayload();
    check(payload.surfaces.length === 1 && payload.surfaces[0].page === 2, 'export = page 2 only');
    check(payload.surfaces[0].items.find((i) => i.kind === 'rect')?.num === 1, 'page 2 box is #1');
    await h.sendExportResult(['.visual-link/test_p2.png', '.visual-link/test.md']);

    // Switch page with the page box: page 1, its own numbering, page 2 kept but not exported.
    await h.page.click('.viewport');
    await h.key('PageUp');
    await h.page.waitForTimeout(700);
    await h.key('r');
    await h.drag(100, 300, 400, 420);
    await h.key('Enter');
    await h.type('page 1 box');
    await h.key('Control+Enter');
    const list = await h.page.evaluate(() => ({
      marks: document.querySelectorAll('.marks li.mark').length,
      other: document.querySelector('.marks li.pending')?.textContent ?? '',
    }));
    console.log('  list:', JSON.stringify(list));
    check(list.marks === 1 && /Page 2 also has marks/.test(list.other), 'list shows page 1 only, mentions page 2');
    payload = await h.exportPayload();
    check(payload.surfaces.length === 1 && payload.surfaces[0].page === 1, 'export = page 1 only');
    check(payload.surfaces[0].items.find((i) => i.kind === 'rect')?.num === 1, 'page 1 box is #1');
    await h.sendExportResult(['.visual-link/test_p1.png', '.visual-link/test.md']);
    await h.screenshot('page1_only');

    // The ✎ button again, viewer now at the top (numeric zoom): page 1.
    await h.page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'goto', viewer: { scale: '0.8', scrollTop: 0, scrollMode: 0, spreadMode: 0, sidebarOpen: false } } })));
    await h.page.waitForTimeout(500);
    // …and further down: 0.8 × 4/3 → 844 px pages, 854 px apart; 600 px into page 2.
    await h.page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'goto', viewer: { scale: '0.8', scrollTop: 854 + 600, scrollMode: 0, spreadMode: 0, sidebarOpen: false } } })));
    await h.page.waitForTimeout(700);
    u = await ui();
    check(u.page === '2', `goto from the viewer (zoom 0.8, 600 px into page 2) → page 2`);
    const n = await h.page.evaluate(() => window.__visualLink.doc.current().annotations.length);
    check(n === 3, 'page 2 marks are back (box, highlight, text)');
    // Horizontal scrolling is not followed: no page known, nothing changes.
    await h.page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'goto', viewer: { scale: 'auto', scrollTop: 0, scrollMode: 1, spreadMode: 0, sidebarOpen: false } } })));
    await h.page.waitForTimeout(300);
    check((await ui()).page === '2', 'horizontal scroll mode: stays');
  },

  async blank(h, host) {
    await h.init({ kind: 'blank', title: 'Sketch', canvasSize: { width: 1600, height: 1000 } });
    await h.screenshot('blank');
    await h.key('7');
    await h.key('r');
    await h.drag(80, 80, 760, 560);
    await h.drag(840, 80, 1520, 560);
    await h.page.click('header.toolbar button.dash');
    await h.drag(80, 640, 1520, 920);
    await h.page.click('header.toolbar button.dash');
    await h.key('t');
    await h.click(300, 300);
    await h.type('(a) workflow schematic');
    await h.key('Control+Enter');
    await h.click(1060, 300);
    await h.type('(b) energy vs strain');
    await h.key('Control+Enter');
    await h.click(560, 780);
    await h.type('(c) table of interfaces, full width');
    await h.key('Control+Enter');
    await h.key('1');
    await h.key('a');
    await h.drag(760, 320, 840, 320);
    // Place an image as the host would after "pickImage".
    await h.page.evaluate(async () => {
      const bytes = new Uint8Array(await (await fetch('/test/fixtures/latex/figures/mock_fig.png')).arrayBuffer());
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'insertImage', bytes, mime: 'image/png', name: 'mock_fig.png' } }));
    });
    await h.page.waitForTimeout(600);
    await h.screenshot('sketched');
    const payload = await h.exportPayload();
    const { md } = writeExport(host, h.dir, payload, { stem: 'sketch', title: 'Sketch' });
    console.log(md);
  },

  async paste(h, host) {
    await h.init({ kind: 'blank', title: 'Screenshot', expectPaste: true });
    await h.screenshot('paste_hint');
    await h.page.evaluate(async () => {
      const blob = await (await fetch('/test/fixtures/latex/figures/mock_fig.png')).blob();
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await h.page.waitForTimeout(800);
    await h.key('r');
    await h.drag(1100, 40, 2160, 690);
    await h.screenshot('pasted');
    // The pasted screenshot goes to the host with the first save only; later saves say "same as before".
    const t = new Checks();
    await h.page.waitForTimeout(700);
    await h.drag(200, 200, 600, 500);
    await h.page.waitForTimeout(700);
    const saves = await h.page.evaluate(() =>
      window.__posted.filter((m) => m.type === 'saveSession').map((m) => ({ base: !!m.session.blankBase, same: !!m.sameBlobs, n: m.session.surfaces.main?.annotations.length ?? 0 })),
    );
    const first = saves.findIndex((x) => x.base);
    t.ok(first >= 0 && saves.slice(first + 1).length >= 1 && saves.slice(first + 1).every((x) => !x.base && x.same), `screenshot sent once, then "same" (${JSON.stringify(saves)})`);
    t.done();
    const payload = await h.exportPayload();
    const { md } = writeExport(host, h.dir, payload, { stem: 'screenshot', title: 'Screenshot', pastedBase: true });
    console.log(md);
  },

  async layout(h) {
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf', page: 1 });
    for (const [w, hh] of [
      [1500, 900],
      [1250, 850],
      [1050, 800],
      [860, 760],
    ]) {
      await h.page.setViewportSize({ width: w, height: hh });
      await h.page.waitForTimeout(500);
      const rows = await h.page.evaluate(() => {
        const tb = document.querySelector('header.toolbar');
        const tops = new Set([...tb.children].filter((c) => c.offsetParent).map((c) => Math.round(c.getBoundingClientRect().top / 10)));
        return { rows: tops.size, height: Math.round(tb.getBoundingClientRect().height) };
      });
      console.log(`  ${w}px: toolbar rows ${rows.rows} (height ${rows.height}px)`);
      await h.screenshot(`w${w}`);
    }
  },

  /**
   * The marks list with real clicks: × deletes at once for every kind of mark, one
   * click moves between notes, and open editors (note pop-up, inline text) hand over
   * the focus. Checks right after each click, with no waiting for the UI to catch up.
   */
  async sidebar(h) {
    const pg = h.page;
    const t = new Checks();
    const card = (id) => `.marks li.mark[data-id="${id}"]`;
    const click = (sel) => pg.click(sel, { timeout: 2000 }).then(() => true, () => false);
    const listOk = (u) => u.cards.join() === u.marks.map((m) => m.id).join() && u.count === (u.marks.length ? `(${u.marks.length})` : '');
    const note = (u, id) => u.marks.find((m) => m.id === id)?.note;

    await h.init({ kind: 'blank', title: 'Sketch', canvasSize: { width: 1600, height: 1000 } });
    await h.key('r');
    for (let i = 0; i < 5; i++) await h.drag(60 + i * 300, 100, 300 + i * 300, 320);
    let u = await listState(pg);
    t.ok(u.marks.length === 5 && listOk(u), `5 boxes, 5 cards (${u.cards})`);
    const [b1, b2, b3, b4, b5] = u.marks.map((m) => m.id);

    // × right after drawing (the canvas has the focus), then another × straight after.
    await click(`${card(b2)} .del`);
    u = await listState(pg);
    t.ok(listOk(u) && !u.cards.includes(b2), `× on a box: card and mark gone at once (cards ${u.cards}, count ${u.count})`);
    await click(`${card(b4)} .del`);
    u = await listState(pg);
    t.ok(listOk(u) && !u.cards.includes(b4), `second × in a row (cards ${u.cards}, count ${u.count})`);
    // Card title click selects; Delete then removes the mark and its card.
    await click(`${card(b5)} .kind`);
    u = await listState(pg);
    t.ok(u.selected === b5 && u.selCards.join() === b5, `card click selects (selected ${u.selected}, highlighted ${u.selCards})`);
    await h.key('Delete');
    u = await listState(pg);
    t.ok(listOk(u) && u.cards.join() === [b1, b3].join(), `Delete after a card click (cards ${u.cards})`);
    for (let i = 0; i < 3; i++) await h.key('Control+z');
    u = await listState(pg);
    t.ok(listOk(u) && u.cards.join() === [b1, b2, b3, b4, b5].join(), `undo ×3 brings them back in order (cards ${u.cards})`);

    // Typing a note, then × on another card: one click; the note is kept.
    await click(`${card(b1)} textarea`);
    await h.type('first note');
    await click(`${card(b2)} .del`);
    u = await listState(pg);
    t.ok(listOk(u) && !u.cards.includes(b2), `× while typing in another card's note: one click (cards ${u.cards})`);
    t.ok(note(u, b1) === 'first note', `the note typed before is kept ("${note(u, b1)}")`);
    // From one note straight into another: one click, the typing lands there.
    await click(`${card(b1)} textarea`);
    await h.key('End');
    await h.type(' more');
    await click(`${card(b3)} textarea`);
    await h.type('third');
    u = await listState(pg);
    t.ok(note(u, b1) === 'first note more' && note(u, b3) === 'third' && u.focus === `card:${b3}:textarea`, `note to note in one click (b1 "${note(u, b1)}", b3 "${note(u, b3)}", focus ${u.focus})`);
    // From a note, one click on another card's title selects that mark.
    await click(`${card(b4)} .kind`);
    u = await listState(pg);
    t.ok(u.selected === b4 && u.selCards.join() === b4, `note → card title: one click selects (selected ${u.selected})`);
    // Undo while a card's × has the focus (no note open) still rebuilds the list.
    await click(`${card(b4)} .del`);
    await h.key('Control+z');
    u = await listState(pg);
    t.ok(listOk(u) && u.cards.includes(b4), `× then Ctrl+Z (cards ${u.cards})`);

    // Note pop-up open (Enter), × on that mark's card: pop-up closed, mark deleted.
    await pg.click('.viewport', { position: { x: 5, y: 5 } });
    await h.key('r');
    await h.click(1260, 210); // left edge of box 5
    await h.key('Enter');
    await h.type('popup');
    await click(`${card(b5)} .del`);
    u = await listState(pg);
    t.ok(!u.popup && listOk(u) && !u.cards.includes(b5), `× on the mark whose note pop-up is open (popup ${u.popup}, cards ${u.cards})`);
    // Pop-up open for one mark, click into another card's note: pop-up closes, its note is kept, typing lands in the card.
    await h.click(960, 210); // left edge of box 4
    await h.key('Enter');
    await h.type('via popup');
    await click(`${card(b3)} textarea`);
    await h.key('End');
    await h.type('!');
    u = await listState(pg);
    t.ok(!u.popup, `pop-up closed when the focus moved to a card (popup ${u.popup})`);
    t.ok(note(u, b4) === 'via popup', `pop-up note kept ("${note(u, b4)}")`);
    t.ok(note(u, b3) === 'third!' && u.focus === `card:${b3}:textarea`, `typing lands in the card (b3 "${note(u, b3)}", focus ${u.focus})`);
    // Inline text editor open, click into a card's note: text committed, typing lands in the card.
    await h.key('Escape');
    await pg.click('.viewport', { position: { x: 5, y: 5 } });
    await h.key('t');
    await h.click(200, 600);
    await h.type('label');
    await click(`${card(b1)} textarea`);
    await h.key('End');
    await h.type('X');
    u = await listState(pg);
    const label = u.marks.find((m) => m.kind === 'text');
    t.ok(!u.inline && label?.text === 'label', `text label committed ("${label?.text}", editor open ${u.inline})`);
    t.ok(note(u, b1) === 'first note moreX' && u.focus === `card:${b1}:textarea`, `typing lands in the card after the inline editor (b1 "${note(u, b1)}", focus ${u.focus})`);
    // Clearing a text label's text in its card removes the label, like the inline editor does.
    await click(`${card(label.id)} textarea`);
    await h.key('Control+a');
    await h.key('Backspace');
    await h.key('Escape');
    u = await listState(pg);
    t.ok(listOk(u) && !u.cards.includes(label.id), `emptied text label removed (cards ${u.cards})`);
    await h.key('Control+z');
    u = await listState(pg);
    t.ok(listOk(u) && u.cards.includes(label.id) && note(u, label.id) === undefined && u.marks.find((m) => m.id === label.id)?.text === 'label', 'Ctrl+Z restores the label and its text');

    // Rapid × on every card without pauses, then one undo.
    await pg.click('.viewport', { position: { x: 5, y: 5 } });
    await h.key('Escape');
    const all = (await listState(pg)).cards;
    let clicked = 0;
    for (const id of all) if (await click(`${card(id)} .del`)) clicked++;
    u = await listState(pg);
    t.ok(clicked === all.length && u.cards.length === 0 && u.marks.length === 0 && u.count === '', `rapid × on all ${all.length} cards (clicked ${clicked}, cards left ${u.cards.length}, marks left ${u.marks.length})`);
    await h.key('Control+z');
    u = await listState(pg);
    t.ok(listOk(u) && u.cards.length === 1, `one undo brings back the last one (cards ${u.cards})`);

    // One of every kind; × removes each at once, whatever had the focus before.
    await pg.click('.viewport', { position: { x: 5, y: 5 } });
    await h.key('Escape');
    await click('header.toolbar button.icon[title^="Clear all"]');
    const draw = [
      ['r', () => h.drag(60, 60, 260, 200)],
      ['o', () => h.drag(320, 60, 520, 200)],
      ['a', () => h.drag(600, 60, 800, 200)],
      ['d', () => h.drag(860, 60, 1060, 200)],
      ['l', () => h.drag(1120, 60, 1320, 200)],
      ['m', async () => (await h.drag(60, 300, 260, 440), await h.hover(400, 380), await h.click(420, 380))],
      ['p', () => h.stroke([[600, 300], [700, 360], [800, 300]])],
      ['h', () => h.stroke([[860, 330], [1060, 330]])],
      ['t', async () => (await h.click(1120, 330), await h.type('text'), await h.key('Control+Enter'))],
      ['c', async () => (await h.drag(100, 700, 260, 560), await h.type('callout'), await h.key('Escape'))],
      ['n', async () => (await h.click(400, 700), await h.type('pin'), await h.key('Escape'))],
    ];
    for (const [k, f] of draw) {
      await h.key(k);
      await f();
    }
    await pg.evaluate(async () => {
      const bytes = new Uint8Array(await (await fetch('/test/fixtures/latex/figures/mock_fig.png')).arrayBuffer());
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'insertImage', bytes, mime: 'image/png', name: 'mock_fig.png' } }));
    });
    await pg.waitForTimeout(400);
    u = await listState(pg);
    const kinds = u.marks.map((m) => m.kind);
    t.ok(kinds.join() === 'rect,ellipse,arrow,arrow,line,move,pen,highlighter,text,callout,pin,image' && listOk(u), `one of each kind (${kinds})`);
    const order = [5, 0, 11, 8, 2, 10, 3, 9, 1, 7, 4, 6].map((i) => u.marks[i]);
    const focusers = [
      () => pg.click('.viewport', { position: { x: 5, y: 5 } }),
      () => click('textarea.instruction'),
      () => h.key('Escape'),
    ];
    for (const [i, m] of order.entries()) {
      await focusers[i % focusers.length]();
      const before = (await listState(pg)).cards.length;
      const ok = await click(`${card(m.id)} .del`);
      u = await listState(pg);
      t.ok(ok && listOk(u) && !u.cards.includes(m.id) && u.cards.length === before - 1, `× on ${m.kind} (${m.id}): gone at once (cards left ${u.cards.length})`);
    }

    // Toolbar trash and Clear keep the list in step.
    await pg.click('.viewport', { position: { x: 5, y: 5 } });
    await h.key('r');
    await h.drag(100, 100, 300, 300);
    await h.drag(400, 100, 600, 300);
    await click('header.toolbar button.icon[title^="Delete selected"]');
    u = await listState(pg);
    t.ok(listOk(u) && u.cards.length === 1, `toolbar trash (cards ${u.cards})`);
    await click('header.toolbar button.icon[title^="Clear all"]');
    u = await listState(pg);
    t.ok(listOk(u) && u.cards.length === 0, `Clear (cards ${u.cards})`);
    await h.key('Control+z');
    u = await listState(pg);
    t.ok(listOk(u) && u.cards.length === 1, `Ctrl+Z after Clear (cards ${u.cards})`);
    t.done();
  },

  /** All pages (Explorer): × on a card of another page deletes it there, without switching pages. */
  async sidebarPdf(h) {
    const pg = h.page;
    const t = new Checks();
    const card = (id) => `.marks li.mark[data-id="${id}"]`;
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf' });
    await pg.waitForTimeout(600);
    await h.key('r');
    await h.drag(100, 100, 300, 250);
    await h.drag(100, 400, 300, 550);
    await h.key('PageDown');
    await pg.waitForTimeout(600);
    await h.drag(100, 100, 300, 250);
    const all = () =>
      pg.evaluate(() => {
        const app = window.__visualLink;
        return {
          page: app.editor.surface.page,
          ids: [...app.doc.surfaces.values()].flatMap((s) => s.annotations.map((a) => `${s.page}:${a.id}`)),
          cards: [...document.querySelectorAll('.marks li.mark')].map((li) => li.dataset.id),
          thumbs: [...document.querySelectorAll('.thumb.has-marks')].map((x) => x.dataset.page),
          selected: app.editor.selectedId,
        };
      });
    let u = await all();
    t.ok(u.page === 2 && u.ids.length === 3 && u.cards.length === 3, `marks on pages 1 and 2, on page 2 (${u.ids})`);
    const [p1a, p1b] = u.ids.filter((x) => x.startsWith('1:')).map((x) => x.slice(2));
    const p2 = u.ids.find((x) => x.startsWith('2:'));
    await pg.click(`${card(p1a)} .del`);
    u = await all();
    t.ok(u.page === 2 && !u.cards.includes(p1a) && u.ids.length === 2 && u.cards.length === 2, `× on a page-1 card from page 2: deleted at once, still on page 2 (page ${u.page}, ${u.ids})`);
    await pg.click(`${card(p1b)} .del`);
    u = await all();
    t.ok(u.page === 2 && u.thumbs.join() === '2', `last page-1 mark deleted: page-1 thumbnail unmarked (marked: ${u.thumbs})`);
    await h.key('Control+z');
    u = await all();
    t.ok(u.cards.length === 2 && u.thumbs.join() === '1,2', `undo (cards ${u.cards}, marked ${u.thumbs})`);
    // A card's title takes you to its page and selects the mark.
    await pg.click(`${card(p1b)} .kind`);
    u = await all();
    t.ok(u.page === 1 && u.selected === p1b, `card title of a page-1 mark: page 1, selected (page ${u.page}, selected ${u.selected})`);

    // A move waiting for its target is dropped by a page switch and by undo, and leaves no history step.
    const hist = () => pg.evaluate(() => window.__visualLink.history.undoStack.length);
    await pg.click('.viewport', { position: { x: 5, y: 5 } });
    const h0 = await hist();
    await h.key('m');
    await h.drag(350, 100, 500, 250);
    await h.hover(450, 400);
    await h.key('PageDown');
    await pg.waitForTimeout(300);
    u = await all();
    t.ok(u.page === 2 && !u.ids.some((x) => x.startsWith('1:') && x !== `1:${p1b}`) && (await hist()) === h0, `PageDown during a move: page 2, no half-made move on page 1, no extra undo step (${u.ids})`);
    await h.drag(350, 100, 500, 250);
    await h.hover(450, 400);
    await h.key('Control+z');
    u = await all();
    // Only the move goes: the step before (the × on the first page-1 mark) stays done.
    t.ok(u.ids.join() === [`1:${p1b}`, p2].join(), `Ctrl+Z during a move drops just the move (${u.ids})`);
    const busy = await pg.evaluate(() => !!window.__visualLink.editor.pendingMove);
    t.ok(!busy, 'no move left waiting for a target');
    t.done();
  },

  /** Note numbers, tool buttons and restored sessions stay in step with the marks. */
  async editing(h) {
    const pg = h.page;
    const t = new Checks();
    const card = (id) => `.marks li.mark[data-id="${id}"]`;
    const click = (sel) => pg.click(sel, { timeout: 2000 }).then(() => true, () => false);
    await h.init({ kind: 'blank', title: 'Sketch', canvasSize: { width: 1600, height: 1000 } });
    await h.key('r');
    await h.drag(100, 100, 400, 300);
    await h.drag(600, 100, 900, 300);
    const [r1, r2] = (await listState(pg)).marks.map((m) => m.id);
    // First keystroke of a note: the number shows at once on the canvas, in the pop-up and on the card.
    await h.click(600, 200);
    await h.key('Enter');
    await h.type('x');
    const shown = await pg.evaluate((id) => ({
      canvas: document.querySelector(`.overlay g.ann[data-id="${id}"] .badge text`)?.textContent ?? '',
      popup: document.querySelector('.note-popup .note-badge').textContent,
      card: document.querySelector(`.marks li.mark[data-id="${id}"] .badge-slot text`)?.textContent ?? '',
    }), r2);
    t.ok(shown.canvas === '1' && shown.popup === '1' && shown.card === '1', `first keystroke numbers the mark everywhere (canvas "${shown.canvas}", pop-up "${shown.popup}", card "${shown.card}")`);
    // A click on the pop-up's title keeps it open, with the focus in the note.
    await pg.click('.note-popup .note-title');
    await h.type('y');
    const pop = await listState(pg);
    t.ok(pop.popup && pop.marks.find((m) => m.id === r2)?.note === 'xy', `click on the pop-up title: still open, typing continues (open ${pop.popup}, note "${pop.marks.find((m) => m.id === r2)?.note}")`);
    // Done closes it; the canvas has the keys again (Delete removes the mark).
    await pg.click('.note-popup .note-done');
    const done = await listState(pg);
    t.ok(!done.popup && done.focus === 'viewport', `Done: closed, focus on the canvas (${done.focus})`);
    await h.key('Delete');
    await h.key('Control+z');
    t.ok((await listState(pg)).cards.length === 2, 'Delete then Ctrl+Z after Done');
    await h.click(600, 200);
    // Placing an image switches to Select, and the toolbar says so.
    await pg.evaluate(async () => {
      const bytes = new Uint8Array(await (await fetch('/test/fixtures/latex/figures/mock_fig.png')).arrayBuffer());
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'insertImage', bytes, mime: 'image/png', name: 'mock_fig.png' } }));
    });
    await pg.waitForTimeout(400);
    const tools = await pg.evaluate(() => ({ tool: window.__visualLink.editor.tool, lit: [...document.querySelectorAll('header.toolbar button.tool.active')].map((b) => b.dataset.tool) }));
    t.ok(tools.tool === 'select' && tools.lit.join() === 'select', `image placed: Select tool, Select button lit (tool ${tools.tool}, lit ${tools.lit})`);
    // Restore after marking: the old marks join the new ones. Their ids are taken (by other
    // kinds of mark), so they get new ones; every card shows its own mark.
    const session = {
      version: 1,
      savedAt: Date.now() - 60000,
      instruction: 'restored request',
      surfaces: { main: { annotations: [
        { id: r1, kind: 'text', x: 100, y: 500, text: 'restored text', fontSize: 20, color: '#E53935' },
        { id: r2, kind: 'pin', x: 700, y: 600, r: 12, color: '#1E88E5', note: 'restored pin' },
      ] } },
      images: {},
    };
    await pg.evaluate((s) => window.__visualLink['offerRestore'](s), session);
    await pg.click('.banner button.primary');
    await pg.waitForTimeout(200);
    const cards = await pg.evaluate(() => [...document.querySelectorAll('.marks li.mark')].map((li) => `${li.querySelector('.kind').textContent}|${li.querySelector('textarea').placeholder}|${li.querySelector('textarea').value}`));
    const note = 'Add a note (numbers the mark)…';
    t.ok(
      cards.join(' / ') === `Box|${note}| / Box|${note}|xy / Image|${note}| / Text|Text|restored text / Pin|Note for this pin|restored pin`,
      `restored marks join mine; each card shows its own mark (${cards.join(' / ')})`,
    );
    const newIds = (await listState(pg)).cards.slice(3);
    t.ok(!newIds.includes(r1) && !newIds.includes(r2), `restored marks got ids of their own (${newIds})`);
    await h.key('Control+z');
    const back = await listState(pg);
    t.ok(back.marks.map((m) => m.kind).join() === 'rect,rect,image' && back.cards.length === 3, `Ctrl+Z undoes the restore (${back.marks.map((m) => m.kind)})`);
    await pg.click(`${card(r1)} .del`);
    t.ok((await listState(pg)).cards.length === 2, '× after undoing the restore');

    // VS Code follows Ctrl+Z / Ctrl+Y in a webview with document.execCommand('undo' | 'redo').
    // It must not also undo the text typed last (a card's note, the Request box).
    const vsUndo = (cmd = 'undo') => pg.evaluate((c) => document.execCommand(c), cmd);
    const texts = () =>
      pg.evaluate((id) => ({
        request: document.querySelector('textarea.instruction').value,
        doc: window.__visualLink.doc.instruction,
        note: window.__visualLink.doc.current().annotations.find((a) => a.id === id)?.note,
        n: window.__visualLink.doc.current().annotations.length,
      }), r2);
    await pg.fill('textarea.instruction', '');
    await click('textarea.instruction');
    await h.type('Fig. 1 only');
    await click(`${card(r2)} textarea`);
    await h.key('End');
    await h.type(' more');
    await pg.click('.viewport', { position: { x: 5, y: 5 } });
    await h.key('r');
    await h.drag(100, 600, 300, 800);
    let x = await texts();
    const n0 = x.n;
    await h.key('Control+z');
    await vsUndo();
    x = await texts();
    t.ok(x.n === n0 - 1 && x.request === 'Fig. 1 only' && x.doc === 'Fig. 1 only' && x.note === 'xy more', `Ctrl+Z + VS Code's undo: one mark undone, texts kept (marks ${n0} → ${x.n}, request "${x.request}", note "${x.note}")`);
    await h.key('Control+Shift+z');
    await vsUndo('redo');
    x = await texts();
    t.ok(x.n === n0 && x.request === 'Fig. 1 only' && x.note === 'xy more', `Ctrl+Shift+Z + VS Code's redo: one mark redone, texts kept (marks ${x.n}, request "${x.request}")`);
    // VS Code's Edit → Undo (no keydown) with the canvas focused: our undo.
    await pg.waitForTimeout(1100); // earlier key presses had no VS Code echo here
    await vsUndo();
    x = await texts();
    t.ok(x.n === n0 - 1 && x.request === 'Fig. 1 only', `Edit → Undo on the canvas undoes the mark (marks ${x.n}, request "${x.request}")`);
    // In a text field, VS Code's undo is the text undo (VS Code blocks the browser's own Ctrl+Z there).
    await click('textarea.instruction');
    await h.key('End');
    await h.type(' please');
    await vsUndo();
    x = await texts();
    t.ok(x.n === n0 - 1 && x.request.startsWith('Fig. 1 only') && x.request !== 'Fig. 1 only please', `VS Code's undo in the Request box undoes typing, not marks (request "${x.request}", marks ${x.n})`);
    t.done();
  },

  /** Crop, move, style, focus and save details: each was a wrong target, a lost click, a stale display or wasted work. */
  async tools(h) {
    const pg = h.page;
    const t = new Checks();
    const S = () =>
      pg.evaluate(() => {
        const app = window.__visualLink;
        const s = app.doc.current();
        return {
          marks: s.annotations.map((a) => ({ id: a.id, kind: a.kind, width: a.width, dash: !!a.dash, color: a.color, note: a.note, x: a.x ?? a.x1, y: a.y ?? a.y1 })),
          crop: s.crop ? { ...s.crop } : null,
          selected: app.editor.selectedId,
          tool: app.editor.tool,
          moving: !!app.editor.pendingMove,
          undo: app.history.undoStack.length,
          status: document.querySelector('.statusbar .hint').textContent,
          focus: document.activeElement?.className || document.activeElement?.tagName,
          size: [...document.querySelectorAll('header.toolbar button.size.active')].map((b) => b.textContent).join(),
          swatch: [...document.querySelectorAll('header.toolbar button.swatch.active')].map((b) => b.dataset.color).join(),
          dashLit: document.querySelector('header.toolbar button.dash').classList.contains('active'),
          canvas: `${s.width}x${s.height}`,
          popup: !document.querySelector('.note-popup').hidden,
          saves: window.__posted.filter((m) => m.type === 'saveSession').length,
        };
      });
    const kinds = (u) => u.marks.map((m) => m.kind).join();
    await h.init({ kind: 'blank', title: 'Sketch', canvasSize: { width: 1600, height: 1000 } });

    // A crop just drawn (or moved) is what Delete and the trash remove, not the mark drawn before it.
    await h.key('r');
    await h.drag(100, 100, 400, 300);
    await h.key('x');
    await h.drag(500, 400, 1200, 900);
    let u = await S();
    t.ok(u.selected === '__crop__', `a new crop is selected (${u.selected})`);
    await h.key('Delete');
    u = await S();
    t.ok(kinds(u) === 'rect' && !u.crop, `Delete right after drawing a crop: crop gone, box kept (${kinds(u)}, crop ${!!u.crop})`);
    await h.drag(500, 400, 1200, 900);
    await pg.click('header.toolbar button[title^="Delete selected"]');
    u = await S();
    t.ok(kinds(u) === 'rect' && !u.crop, `trash right after drawing a crop: crop gone, box kept (${kinds(u)}, crop ${!!u.crop})`);
    // A 3 px slip with the crop tool outside the crop keeps the crop.
    await h.drag(500, 400, 1200, 900);
    const crop0 = JSON.stringify((await S()).crop);
    {
      const a = await h.screen(1350, 950);
      await pg.mouse.move(a.x, a.y);
      await pg.mouse.down();
      await pg.mouse.move(a.x + 3, a.y + 3, { steps: 2 });
      await pg.mouse.up();
      await pg.waitForTimeout(80);
    }
    u = await S();
    t.ok(JSON.stringify(u.crop) === crop0, `a 3 px slip outside the crop keeps it (${JSON.stringify(u.crop)})`);
    await pg.evaluate(() => {
      const app = window.__visualLink;
      app.doc.current().crop = undefined;
      app.editor.select(null);
      app.editor.render();
    });

    // Ctrl+Z or Undo while a move waits for its target, or with a new comment box still empty: only that goes.
    await h.key('m');
    await h.drag(150, 500, 350, 700);
    await h.hover(800, 600);
    await h.key('Control+z');
    u = await S();
    t.ok(!u.moving && kinds(u) === 'rect', `Ctrl+Z during a move drops only the move (${kinds(u)})`);
    await h.drag(150, 500, 350, 700);
    await h.hover(800, 600);
    await pg.click('header.toolbar button[title^="Undo"]');
    u = await S();
    t.ok(!u.moving && kinds(u) === 'rect', `toolbar Undo during a move drops only the move (${kinds(u)})`);
    await h.key('c');
    await h.drag(300, 600, 600, 760);
    await pg.click('header.toolbar button[title^="Undo"]');
    u = await S();
    t.ok(kinds(u) === 'rect', `toolbar Undo with a new, empty comment box drops only it (${kinds(u)})`);

    // In Select mode the colour, size and dash controls show, and step from, the selected mark's own style.
    await h.key('r');
    await h.key('4');
    await pg.click('header.toolbar button.size[data-size="2"]');
    await h.drag(700, 100, 1000, 300);
    const boxL = (await S()).marks.at(-1);
    await h.key('1');
    await pg.click('header.toolbar button.size[data-size="0"]');
    await h.key('v');
    await h.click(700, 200);
    u = await S();
    t.ok(u.selected === boxL.id && u.size === 'L' && u.swatch === '3', `selected green L box: L and green lit (size ${u.size}, swatch ${u.swatch})`);
    await h.key(']');
    u = await S();
    const wL = u.marks.find((m) => m.id === boxL.id).width;
    t.ok(u.size === 'XL' && Math.abs(wL / boxL.width - 12 / 7) < 0.01, `] on it steps L → XL (lit ${u.size}, width ×${(wL / boxL.width).toFixed(2)})`);
    await h.key('l');
    await pg.click('header.toolbar button.dash');
    await h.drag(700, 450, 1000, 450);
    const line = (await S()).marks.at(-1);
    await pg.click('header.toolbar button.dash');
    await h.key('v');
    await h.click(850, 450);
    u = await S();
    t.ok(u.selected === line.id && line.dash && u.dashLit, `selected dashed line: Dash lit (${u.dashLit})`);
    await pg.click('header.toolbar button.dash');
    u = await S();
    t.ok(!u.marks.find((m) => m.id === line.id).dash && !u.dashLit, `one click on Dash makes it solid (dash ${u.marks.find((m) => m.id === line.id).dash}, lit ${u.dashLit})`);
    await h.key('r');
    u = await S();
    t.ok(u.size === 'XL' && !u.dashLit, `back to the Box tool: its presets lit (size ${u.size}, dash ${u.dashLit})`);

    // Status line: a deselected or deleted mark no longer offers "Del: delete".
    await h.key('v');
    await h.click(850, 450);
    await h.key('Escape');
    u = await S();
    t.ok(!/selected/.test(u.status), `Esc: status no longer says "selected" ("${u.status}")`);
    await h.click(850, 450);
    await h.key('Delete');
    u = await S();
    t.ok(/deleted/.test(u.status), `Delete: status says what was deleted ("${u.status}")`);
    await h.key('Control+z');

    // A burst of arrow-key nudges is one undo step.
    await h.click(850, 450);
    const u0 = await S();
    const x0 = u0.marks.find((m) => m.id === line.id).x;
    for (let i = 0; i < 10; i++) await pg.keyboard.press('ArrowRight');
    u = await S();
    t.ok(u.undo === u0.undo + 1, `10 nudges: one undo step (${u0.undo} → ${u.undo})`);
    await h.key('Control+z');
    u = await S();
    t.ok(Math.abs(u.marks.find((m) => m.id === line.id).x - x0) < 1e-6, 'one Ctrl+Z takes all 10 back');

    // A drag that starts while a note is open draws (and closes the note); a plain click only closes it.
    await h.click(700, 200);
    await h.key('Enter');
    await h.type('make it bigger');
    await pg.click('header.toolbar button[data-tool="rect"]');
    u = await S();
    t.ok(!u.popup && u.tool === 'rect' && u.marks.find((m) => m.id === boxL.id).note === 'make it bigger', `a tool button closes the note and keeps it (tool ${u.tool}, pop-up ${u.popup})`);
    const n1 = (await S()).marks.length;
    await h.click(700, 200);
    await h.key('Enter');
    await h.type('!');
    await h.drag(1100, 600, 1400, 800);
    u = await S();
    t.ok(!u.popup && u.marks.length === n1 + 1 && u.marks.find((m) => m.id === boxL.id).note === 'make it bigger!', `drag with a note open: note kept, box drawn (${u.marks.length - n1} new, note "${u.marks.find((m) => m.id === boxL.id).note}")`);
    await h.click(700, 200);
    await h.key('Enter');
    await h.click(1500, 950);
    u = await S();
    t.ok(!u.popup && u.marks.length === n1 + 1, `plain click with a note open: closes it, nothing new (${u.marks.length - n1 - 1} new)`);

    // Wheel over the note scrolls the note, not the canvas.
    await h.click(700, 200);
    await h.key('Enter');
    for (let i = 0; i < 8; i++) {
      await h.type(`line ${i}`);
      await h.key('Enter');
    }
    const v0 = await pg.evaluate(() => [window.__visualLink.editor.tx, window.__visualLink.editor.ty].join());
    const box = await pg.locator('.note-popup textarea').boundingBox();
    await pg.mouse.move(box.x + 30, box.y + 20);
    await pg.evaluate(() => (document.querySelector('.note-popup textarea').scrollTop = 0));
    await pg.mouse.wheel(0, 120);
    await pg.waitForTimeout(150);
    const v1 = await pg.evaluate(() => [window.__visualLink.editor.tx, window.__visualLink.editor.ty].join());
    const st = await pg.evaluate(() => document.querySelector('.note-popup textarea').scrollTop);
    t.ok(v1 === v0 && st > 0, `wheel over the note: note scrolled (${st}), canvas still (${v0} → ${v1})`);
    await h.key('Escape');

    // The canvas-size list gives the keys back to the canvas once a size is picked.
    await pg.focus('select.canvas-select');
    await pg.selectOption('select.canvas-select', '2');
    await pg.waitForTimeout(100);
    const c1 = (await S()).canvas;
    await h.key('a');
    u = await S();
    t.ok(c1 === '1600x1200' && u.tool === 'arrow' && u.canvas === c1, `after picking 4:3, A picks the Arrow tool (tool ${u.tool}, canvas ${c1} → ${u.canvas}, focus ${u.focus})`);

    // Saves: nothing is posted for clicks that change nothing; a note typed into a card is saved before it loses focus.
    await pg.waitForTimeout(700);
    const s0 = (await S()).saves;
    await h.key('v');
    await h.click(700, 200);
    await h.click(1500, 950);
    await h.click(700, 200);
    await h.key('Enter');
    await h.key('Escape');
    await pg.waitForTimeout(700);
    u = await S();
    t.ok(u.saves === s0, `select, deselect, open and close a note: no save posted (${u.saves - s0})`);
    await pg.click(`.marks li.mark[data-id="${line.id}"] textarea`);
    await h.type('guide');
    await pg.waitForTimeout(700);
    const saved = await h.lastSession();
    const sn = saved.surfaces.main.annotations.find((a) => a.id === line.id)?.note;
    t.ok(sn === 'guide', `a note typed into a card is saved while still typing ("${sn}")`);
    t.done();
  },

  /** Restored marks on pages not opened yet: undo, numbering, export; the page box. */
  async restorePdf(h, host) {
    const pg = h.page;
    const t = new Checks();
    const rect = (id, y, note) => ({ id, kind: 'rect', x: 100, y, w: 200, h: 120, width: 2, color: '#E53935', ...(note ? { note } : {}) });
    const session = {
      version: 1,
      savedAt: Date.now() - 3600e3,
      instruction: 'old request',
      exportLabel: '',
      surfaces: { p1: { annotations: [rect('a1', 100, 'one')] }, p2: { annotations: [rect('a2', 100, 'two'), rect('a3', 400, 'three')] } },
    };
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf', restore: session });
    const D = () =>
      pg.evaluate(() => {
        const app = window.__visualLink;
        const per = {};
        for (const [k, s] of app.doc.surfaces) per[k] = s.annotations.map((a) => a.id).join();
        for (const k of app.doc.pendingKeys()) per[k + '(pending)'] = app.doc.pending.get(k).annotations.map((a) => a.id).join();
        return {
          page: app.page,
          per,
          count: app.doc.count(),
          numbers: Object.fromEntries(app.numbers()),
          thumbs: [...document.querySelectorAll('.thumb.has-marks')].map((x) => x.dataset.page).join(),
          pageBox: document.querySelector('.page-input').value,
          focus: document.activeElement?.className || document.activeElement?.tagName,
          tool: app.editor.tool,
        };
      });
    await pg.click('.banner button.primary');
    await pg.waitForTimeout(300);
    let u = await D();
    t.ok(u.count === 3 && u.per['p2(pending)'] === 'a2,a3', `restored: p1 shown, p2 waiting (${JSON.stringify(u.per)})`);
    t.ok(u.numbers.a1 === 1 && u.numbers.a2 === 2 && u.numbers.a3 === 3, `numbers count page 2's restored marks too, as the export does (${JSON.stringify(u.numbers)})`);
    // Undo the restore while page 2 was never opened: all of it goes; redo brings it back.
    await h.key('Control+z');
    u = await D();
    t.ok(u.count === 0 && u.thumbs === '', `Ctrl+Z after Restore removes page 2's marks too (count ${u.count}, marked thumbs "${u.thumbs}")`);
    await h.key('Control+Shift+z');
    u = await D();
    t.ok(u.count === 3 && u.thumbs === '1,2', `redo restores them (count ${u.count}, thumbs "${u.thumbs}")`);
    // Draw on page 1, open page 2 (its marks load), undo the box: page 2 keeps its marks.
    await h.key('r');
    await h.drag(100, 500, 300, 650);
    await h.key('PageDown');
    await pg.waitForTimeout(500);
    await h.key('Control+z');
    u = await D();
    t.ok(u.per.p2 === 'a2,a3' && u.count === 3, `undo of a page-1 box after opening page 2 keeps page 2's restored marks (${JSON.stringify(u.per)})`);
    await h.key('Control+z');
    u = await D();
    t.ok(u.count === 0, `undo of the restore after opening page 2 removes them (count ${u.count})`);
    await h.key('Control+Shift+z');
    await h.key('PageUp');
    await pg.waitForTimeout(500);

    // The page box: Enter goes to the page and gives the keys back; a bad entry shows the page again.
    await pg.click('.page-input');
    await pg.keyboard.press('Control+a');
    await pg.keyboard.type('2');
    await pg.keyboard.press('Enter');
    await pg.waitForTimeout(500);
    await h.key('o');
    u = await D();
    t.ok(u.page === 2 && u.tool === 'ellipse' && u.pageBox === '2', `page box: 2 + Enter → page 2, then O picks the Ellipse tool (page ${u.page}, tool ${u.tool}, box "${u.pageBox}", focus ${u.focus})`);
    for (const bad of ['abc', '9']) {
      await pg.click('.page-input');
      await pg.keyboard.press('Control+a');
      await pg.keyboard.type(bad);
      await pg.keyboard.press('Enter');
      await pg.waitForTimeout(400);
      u = await D();
      t.ok(u.pageBox === String(u.page), `page box "${bad}" + Enter: shows the page shown (box "${u.pageBox}", page ${u.page})`);
    }

    // Export (all pages) has page 2's marks, numbered as on screen.
    await h.key('PageUp');
    await pg.waitForTimeout(500);
    const payload = await h.exportPayload();
    const pages = payload.surfaces.map((s) => `${s.page}:${s.marks?.length ?? s.annotations?.length ?? '?'}`).join();
    t.ok(payload.surfaces.length === 2, `export has both pages (${pages})`);
    t.done();
  },

  /** Text typed before the file is loaded, and Restore after you have started marking. */
  async restoreLate(h) {
    const pg = h.page;
    const t = new Checks();
    const rect = (id, y, note) => ({ id, kind: 'rect', x: 100, y, w: 200, h: 120, width: 2, color: '#E53935', ...(note ? { note } : {}) });
    const session = {
      version: 1,
      savedAt: Date.now() - 3600e3,
      instruction: 'old request',
      exportLabel: 'round2',
      surfaces: { p1: { annotations: [rect('a1', 100, 'one'), rect('a2', 400)] }, p2: { annotations: [rect('a3', 100, 'two')] } },
    };
    // Type into the Request box while the panel still waits for the file.
    await pg.click('textarea.instruction');
    await h.type('new request');
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf', restore: session });
    let u = await pg.evaluate(() => ({ doc: window.__visualLink.doc.instruction, focus: document.activeElement?.className }));
    t.ok(u.doc === 'new request' && u.focus === 'instruction', `Request typed while loading: kept in the doc, focus not taken (doc "${u.doc}", focus ${u.focus})`);
    // Mark page 1 first (ids a1, a2 again), then Restore.
    await pg.click('.viewport', { position: { x: 5, y: 5 } });
    await h.key('r');
    await h.drag(350, 100, 550, 250);
    await h.drag(350, 400, 550, 550);
    const mine = await pg.evaluate(() => window.__visualLink.doc.current().annotations.map((a) => a.id));
    await pg.click('.banner button.primary');
    await pg.waitForTimeout(300);
    const D = () =>
      pg.evaluate(() => {
        const app = window.__visualLink;
        const ids = [];
        for (const s of app.doc.surfaces.values()) for (const a of s.annotations) ids.push(`${s.key}:${a.id}`);
        for (const k of app.doc.pendingKeys()) for (const a of app.doc.pending.get(k).annotations) ids.push(`${k}:${a.id}`);
        return {
          ids,
          p1: app.doc.surfaces.get('p1').annotations.map((a) => `${a.id}:${a.note ?? ''}`),
          request: document.querySelector('textarea.instruction').value,
          doc: app.doc.instruction,
          label: document.querySelector('.label-input').value,
          cards: [...document.querySelectorAll('.marks li.mark')].map((li) => `${li.dataset.key}:${li.dataset.id}`),
        };
      });
    u = await D();
    const unique = new Set(u.ids.map((x) => x.split(':')[1])).size === u.ids.length;
    t.ok(u.ids.length === 5 && unique, `Restore after marking adds the old marks, ids unique (${u.ids})`);
    t.ok(mine.every((id) => u.ids.includes(`p1:${id}`)), `my marks are kept (${mine} in ${u.p1})`);
    t.ok(u.request === 'new request' && u.doc === 'new request' && u.label === 'round2', `typed Request kept, empty export name filled (request "${u.request}", label "${u.label}")`);
    // × on a restored card deletes that mark, not mine with the same old id.
    const restoredCard = u.cards.find((c) => c.startsWith('p1:') && !mine.includes(c.slice(3)));
    await pg.click(`.marks li.mark[data-key="p1"][data-id="${restoredCard.slice(3)}"] .del`);
    const v = await D();
    t.ok(mine.every((id) => v.ids.includes(`p1:${id}`)) && !v.ids.includes(restoredCard) && v.ids.length === 4, `× on a restored card removes it, not mine (${v.ids})`);
    await h.key('Control+z');
    await h.key('Control+z');
    const w = await D();
    t.ok(w.ids.length === 2 && mine.every((id) => w.ids.includes(`p1:${id}`)), `undoing the restore leaves exactly my marks (${w.ids})`);
    t.done();
  },

  async restore(h, host, prev) {
    const session = prev?.session;
    if (!session) throw new Error('run the image scenario first (restore needs its session)');
    await h.init({ kind: 'image', title: 'mock_fig.png', file: 'test/fixtures/latex/figures/mock_fig.png', mime: 'image/png', restore: session });
    await h.screenshot('banner');
    await h.page.click('.banner button.primary');
    await h.page.waitForTimeout(300);
    const st = await h.state();
    console.log(`  restored marks: ${st.surfaces.main.n}, instruction: ${JSON.stringify(st.instruction)}`);
    await h.screenshot('restored');
  },
};

// ------------------------------------------------------------ main

const host = await loadHostModules();
const server = await serve();
const port = server.address().port;
const exe = findBrowser();
if (!exe) throw new Error('No Edge/Chrome found');
const browser = await chromium.launch({ executablePath: exe, headless: !headed });
const order = which === 'all' ? ['image', 'restore', 'pdf', 'single', 'blank', 'paste', 'sidebar', 'sidebarPdf', 'editing', 'tools', 'restorePdf', 'restoreLate'] : which === 'restore' ? ['image', 'restore'] : [which];
let prev;
let failed = 0;
for (const name of order) {
  const dir = path.join(OUT, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 920 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const h = new Harness(page, dir);
  console.log(`\n=== ${name}`);
  try {
    await h.open(port);
    const r = await scenarios[name](h, host, prev);
    if (r) prev = r;
    const logs = await page.evaluate(() => window.__posted.filter((m) => m.type === 'log'));
    for (const l of logs) h.errors.push(`[posted log] ${l.level}: ${l.message}`);
    if (h.errors.length) console.log('  page errors:\n   ' + h.errors.join('\n   '));
    console.log(`  ok (${dir})`);
  } catch (e) {
    failed++;
    console.log(`  FAILED: ${e.stack}`);
    if (h.errors.length) console.log('  page errors:\n   ' + h.errors.join('\n   '));
    await h.screenshot('failure').catch(() => {});
  }
  await ctx.close();
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
