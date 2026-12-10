// Helpers for driving an isolated VS Code instance over the Chrome DevTools
// Protocol (shared by vscode.mjs and remote.mjs).

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(...a);

export const CODE_DIR = process.env.VSCODE_DIR ?? path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Microsoft VS Code');
export const CODE_EXE = path.join(CODE_DIR, 'Code.exe');

let failures = 0;
export function check(cond, what) {
  log(`  ${cond ? 'PASS' : 'FAIL'} ${what}`);
  if (!cond) failures++;
}
export function fail() {
  failures++;
}
export function failureCount() {
  return failures;
}

/** dist-vsix/<name>-<version>.vsix of the current package.json (`npm run package` writes it).
 *  Not "the last .vsix by name": the folder keeps old builds, and the name changed in 0.2.0. */
export function currentVsix(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const file = `${pkg.name}-${pkg.version}.vsix`;
  if (!fs.existsSync(path.join(root, 'dist-vsix', file))) throw new Error(`dist-vsix/${file} is missing: run npm run package first`);
  return file;
}

/** Run the VS Code CLI the way bin/code.cmd does (avoids cmd.exe quoting issues). */
export function codeCli(args, opts = {}) {
  const commitDir = fs.readdirSync(CODE_DIR).find((d) => fs.existsSync(path.join(CODE_DIR, d, 'resources', 'app', 'out', 'cli.js')));
  const cli = commitDir ? path.join(CODE_DIR, commitDir, 'resources', 'app', 'out', 'cli.js') : path.join(CODE_DIR, 'resources', 'app', 'out', 'cli.js');
  return execFileSync(CODE_EXE, [cli, ...args], { ...opts, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VSCODE_DEV: '' } });
}

/** Copy an extension from the developer's ~/.vscode/extensions into an isolated extensions dir and register it. */
export function copyLocalExtension(extDir, idPrefix) {
  const src = path.join(os.homedir(), '.vscode', 'extensions');
  // "<id>-<version>" (the version starts with a digit: remote-ssh must not match remote-ssh-edit)
  const dirs = fs.existsSync(src) ? fs.readdirSync(src).filter((d) => d.startsWith(idPrefix + '-') && /^\d/.test(d.slice(idPrefix.length + 1))) : [];
  const dirName = dirs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
  if (!dirName) return false;
  fs.cpSync(path.join(src, dirName), path.join(extDir, dirName), { recursive: true });
  const listFile = path.join(extDir, 'extensions.json');
  const entries = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : [];
  const dir = path.join(extDir, dirName);
  const posix = '/' + dir.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => `${d.toLowerCase()}:`);
  entries.push({
    identifier: { id: idPrefix },
    version: dirName.slice(idPrefix.length + 1),
    location: { $mid: 1, fsPath: dir, path: posix, scheme: 'file' },
    relativeLocation: dirName,
    metadata: { installedTimestamp: Date.now(), source: 'gallery' },
  });
  fs.writeFileSync(listFile, JSON.stringify(entries));
  return true;
}

/**
 * Exports copy the reference to the system clipboard. Save the developer's
 * clipboard text before a run and put it back afterwards (text only; Windows).
 */
export function saveClipboard() {
  if (process.platform !== 'win32') return undefined;
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw'], { encoding: 'utf8', timeout: 15000 });
  } catch {
    return undefined;
  }
}
export function restoreClipboard(text) {
  if (process.platform !== 'win32' || text === undefined) return;
  const value = text.replace(/\r?\n$/, '');
  if (!value) return;
  const tmp = path.join(os.tmpdir(), `cue-clip-${process.pid}.txt`);
  try {
    fs.writeFileSync(tmp, value, 'utf8');
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `Set-Clipboard -Value (Get-Content -LiteralPath '${tmp.replace(/'/g, "''")}' -Raw -Encoding UTF8)`], { timeout: 15000 });
  } catch {
    // best effort
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function launchCode(args, port, env = {}) {
  return spawn(CODE_EXE, [...args, `--remote-debugging-port=${port}`, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-telemetry', '--new-window'], {
    stdio: 'ignore',
    env: { ...process.env, ...env },
  });
}

/** Current clipboard text (Windows). */
export const readClipboard = () => (saveClipboard() ?? '').replace(/\r?\n$/, '');

/** Click a button in a notification toast, e.g. "Add /cue Skill". */
export async function clickNotificationButton(page, label, timeout = 15000) {
  const btn = page.locator('.notification-toast .monaco-button', { hasText: label }).first();
  await btn.waitFor({ state: 'visible', timeout });
  await btn.click();
}

/** Click a button in a modal dialog (needs "window.dialogStyle": "custom"). */
export async function clickDialogButton(page, label, timeout = 15000) {
  const btn = page.locator('.monaco-dialog-box .dialog-buttons .monaco-button', { hasText: label }).first();
  await btn.waitFor({ state: 'visible', timeout });
  await btn.click();
}

export async function waitFor(fn, what, timeout = 30000, every = 250) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timeout waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
}

export async function connect(port) {
  const browser = await waitFor(() => chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined), 'VS Code CDP endpoint', 60000, 1000);
  const page = await waitFor(
    async () => {
      for (const c of browser.contexts()) for (const p of c.pages()) if (/workbench/.test(p.url())) return p;
      return undefined;
    },
    'workbench window',
    60000,
  );
  await page.waitForSelector('.monaco-workbench', { timeout: 60000 });
  return { browser, page };
}

let shotN = 0;
let shotDir = '.';
export function setShotDir(d) {
  shotDir = d;
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
}
export async function shot(page, name) {
  await page.screenshot({ path: path.join(shotDir, `${String(++shotN).padStart(2, '0')}_${name}.png`) }).catch(() => {});
}

export async function runCommand(page, title) {
  await page.keyboard.press('Control+Shift+P');
  await page.waitForSelector('.quick-input-widget input', { state: 'visible' });
  await page.keyboard.type(title, { delay: 10 });
  await sleep(600);
  await page.keyboard.press('Enter');
  await sleep(700);
}

export async function quickOpen(page, name) {
  await page.keyboard.press('Control+1'); // focus the editor area (the terminal may have focus)
  await sleep(200);
  await page.keyboard.press('Control+P');
  await page.waitForSelector('.quick-input-widget input', { state: 'visible' });
  await page.keyboard.type(name, { delay: 10 });
  await sleep(900);
  await page.keyboard.press('Enter');
  await sleep(1500);
}

export function annotateButton(page) {
  return page.locator('.editor-group-container.active .editor-actions .action-item a[aria-label^="Annotate with Visual Cue"]').first();
}

export async function clickAnnotateButton(page) {
  const btn = annotateButton(page);
  await btn.waitFor({ state: 'visible', timeout: 20000 });
  await btn.click();
}

/** The annotator's inner webview frame (one not in `exclude`, with our app loaded). */
export async function annotatorFrame(page, exclude = new Set(), timeout = 60000) {
  return waitFor(
    async () => {
      for (const f of page.frames()) {
        if (exclude.has(f)) continue;
        const ok = await f.evaluate(() => !!window.__visualCue && document.querySelector('.loading')?.hidden === true).catch(() => false);
        if (ok) return f;
      }
      return undefined;
    },
    'annotator webview',
    timeout,
  );
}

/** The pdf.js frame of a LaTeX Workshop viewer that appeared after `exclude` was taken, once its PDF is loaded. */
export async function lwViewerFrame(page, exclude = new Set(), timeout = 30000) {
  return waitFor(
    async () => {
      for (const f of page.frames()) {
        if (exclude.has(f) || !/viewer\.html/.test(f.url())) continue;
        const ok = await f.evaluate(() => !!window.PDFViewerApplication?.pdfDocument && window.PDFViewerApplication.pagesCount > 0).catch(() => false);
        if (ok) return f;
      }
      return undefined;
    },
    'LaTeX Workshop viewer',
    timeout,
  );
}

/** Scroll a LaTeX Workshop viewer (optionally zoom first); it reports its position on 'scrollend'. */
export async function lwScrollTo(frame, pageNo, scale) {
  await frame.evaluate(
    ([n, s]) => {
      const app = window.PDFViewerApplication;
      if (s) app.pdfViewer.currentScaleValue = s;
      app.page = n;
    },
    [pageNo, scale],
  );
  await sleep(1500);
  return frame.evaluate(() => {
    const app = window.PDFViewerApplication;
    return { page: app.page, scale: app.pdfViewer.currentScaleValue, scrollTop: document.getElementById('viewerContainer').scrollTop };
  });
}

/** Page shown by an annotator frame and whether it is in single-page mode (no thumbnails). */
export async function annotatorPage(frame) {
  return frame.evaluate(() => ({ page: window.__visualCue.page, single: document.querySelector('.thumbs').hidden }));
}

export async function docToPage(frame, x, y) {
  const vp = await frame.locator('.viewport').boundingBox();
  const t = await frame.evaluate(() => {
    const ed = window.__visualCue.editor;
    return { z: ed.z, tx: ed.tx, ty: ed.ty };
  });
  return { x: vp.x + t.tx + x * t.z, y: vp.y + t.ty + y * t.z };
}

export async function dragDoc(page, frame, x1, y1, x2, y2) {
  const a = await docToPage(frame, x1, y1);
  const b = await docToPage(frame, x2, y2);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 10, a.y + ((b.y - a.y) * i) / 10);
  await page.mouse.up();
  await sleep(150);
}

export async function terminalText(page) {
  return page.evaluate(() => [...document.querySelectorAll('.terminal .xterm-rows')].map((r) => r.textContent).join('\n'));
}

export function extensionLog(userDataDir, name = 'Visual Cue') {
  try {
    const logs = path.join(userDataDir, 'logs');
    const find = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? find(path.join(d, e.name)) : [path.join(d, e.name)]));
    return find(logs)
      .filter((f) => f.endsWith(`${name}.log`))
      .map((f) => fs.readFileSync(f, 'utf8'))
      .join('\n');
  } catch {
    return '';
  }
}
