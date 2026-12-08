// Remote-SSH end-to-end test: an isolated local VS Code (own user-data and
// extensions folders, Remote-SSH copied from the developer's install) connects
// to an SSH host, with the VS Code server installed into a scratch folder on
// that host (remote.SSH.serverInstallPath), so the developer's own
// ~/.vscode-server is never touched. Visual Link is installed locally and then
// with the Extensions view's "Install in SSH: <host>" button (no `code` CLI),
// and the image / PDF / SyncTeX flows run with the extension host on the
// remote machine and Claude Code assumed to run outside VS Code (MobaXterm):
// clipboard paths, latest.md, files visible from another ssh session.
// LaTeX Workshop is installed into the test server from the marketplace (the
// host needs internet access) for the "page in view" checks.
//
//   VL_REMOTE_HOST=myhost VL_REMOTE_DIR=/scratch/me/vl-e2e node test/e2e/remote.mjs [--keep]
//
// VL_REMOTE_PAPER=/abs/path/paper.pdf (on the host) also runs the page checks on a
// copy of a real paper.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  annotatorFrame,
  annotatorPage,
  check,
  clickAnnotateButton,
  codeCli,
  connect,
  copyLocalExtension,
  dragDoc,
  fail,
  failureCount,
  launchCode,
  log,
  lwScrollTo,
  lwViewerFrame,
  quickOpen,
  readClipboard,
  restoreClipboard,
  runCommand,
  saveClipboard,
  setShotDir,
  shot,
  sleep,
  terminalText,
  waitFor,
} from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOST = process.env.VL_REMOTE_HOST;
const RDIR = process.env.VL_REMOTE_DIR;
if (!HOST || !RDIR || !RDIR.startsWith('/')) {
  console.error('Set VL_REMOTE_HOST (ssh config host) and VL_REMOTE_DIR (absolute scratch folder on that host).');
  process.exit(2);
}
const keep = process.argv.includes('--keep');
const RWS = `${RDIR}/ws`;
const RSERVER = `${RDIR}/server`;
const WORK = process.env.E2E_DIR ?? path.join(os.tmpdir(), 'visual-link-e2e-remote');
const UD = path.join(WORK, 'user-data');
const EXT = path.join(WORK, 'extensions');
const PORT = 9334;
const FIXTURE_PREFIX = '/work/paper/./';
const LATEST = `${RDIR}/home/.visual-link/latest.md`; // instead of ~/.visual-link/latest.md
const PAPER = process.env.VL_REMOTE_PAPER; // optional: a real multi-page PDF on the host (copied, read only)
const LW_ID = 'james-yu.latex-workshop';

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
function ssh(cmd, opts = {}) {
  return execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, cmd], { encoding: 'utf8', timeout: 180000, ...opts });
}
function scp(local, remote) {
  execFileSync('scp', ['-q', '-o', 'BatchMode=yes', local, `${HOST}:${remote}`], { timeout: 180000 });
}

function setup() {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(path.join(UD, 'User'), { recursive: true });
  fs.mkdirSync(EXT, { recursive: true });
  // A used profile has this folder. "Install in SSH" zips a local-only extension
  // into it, and fails with ENOENT in a brand-new profile.
  fs.mkdirSync(path.join(UD, 'CachedExtensionVSIXs'), { recursive: true });
  setShotDir(path.join(ROOT, 'test-results', 'e2e-remote'));
  for (const id of ['ms-vscode-remote.remote-ssh', 'ms-vscode-remote.remote-ssh-edit', 'ms-vscode.remote-explorer']) {
    if (!copyLocalExtension(EXT, id)) throw new Error(`${id} is not installed locally`);
  }
  // Visual Link installed locally only, like "Install from VSIX…" in a local window.
  const localVsix = fs.readdirSync(path.join(ROOT, 'dist-vsix')).filter((f) => f.endsWith('.vsix')).sort().pop();
  if (!localVsix) throw new Error('package first: npm run package');
  codeCli(['--user-data-dir', UD, '--extensions-dir', EXT, '--install-extension', path.join(ROOT, 'dist-vsix', localVsix), '--force'], { stdio: 'pipe' });
  fs.writeFileSync(
    path.join(UD, 'User', 'settings.json'),
    JSON.stringify(
      {
        'security.workspace.trust.enabled': false,
        'workbench.startupEditor': 'none',
        'window.restoreWindows': 'none',
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'extensions.autoCheckUpdates': false,
        'telemetry.telemetryLevel': 'off',
        'git.enabled': false,
        'chat.disableAIFeatures': true,
        'terminal.integrated.gpuAcceleration': 'off',
        'terminal.integrated.defaultProfile.linux': 'bash',
        'remote.SSH.remotePlatform': { [HOST]: 'linux' },
        'remote.SSH.serverInstallPath': { [HOST]: RSERVER },
        'remote.SSH.showLoginTerminal': false,
        'remote.SSH.connectTimeout': 120,
        'latex-workshop.view.pdf.viewer': 'tab',
        'latex-workshop.latex.autoBuild.run': 'never',
        'latex-workshop.message.update.show': false,
        'visualLink.retentionDays': 0,
        'visualLink.latestFile': LATEST,
        'window.dialogStyle': 'custom',
      },
      null,
      1,
    ),
  );

  // Remote workspace: fixtures, SyncTeX pointing at the remote copy, the VSIX.
  const fx = path.join(ROOT, 'test', 'fixtures', 'latex');
  // Remote extensions from an earlier --keep run would hide the "Install in SSH" button.
  ssh(`rm -rf ${q(RWS)} ${q(RSERVER + '/.vscode-server/extensions')} ${q(RDIR + '/server-host')} && mkdir -p ${q(RWS + '/figures')}`);
  scp(path.join(fx, 'test.tex'), `${RWS}/test.tex`);
  scp(path.join(fx, 'test.pdf'), `${RWS}/test.pdf`);
  scp(path.join(fx, 'figures', 'mock_fig.png'), `${RWS}/figures/mock_fig.png`);
  const sync = zlib.gunzipSync(fs.readFileSync(path.join(fx, 'test.synctex.gz'))).toString('utf8');
  const tmp = path.join(WORK, 'test.synctex.gz');
  fs.writeFileSync(tmp, zlib.gzipSync(sync.split(FIXTURE_PREFIX).join(`${RWS}/./`)));
  scp(tmp, `${RWS}/test.synctex.gz`);
  ssh(`printf '# test project\\n' > ${q(RWS + '/CLAUDE.md')}`);
  if (PAPER) ssh(`cp ${q(PAPER)} ${q(RWS + '/paper.pdf')}`);
  const vsix = fs.readdirSync(path.join(ROOT, 'dist-vsix')).filter((f) => f.endsWith('.vsix')).sort().pop();
  if (!vsix) throw new Error('package first: npm run package');
  scp(path.join(ROOT, 'dist-vsix', vsix), `${RDIR}/visual-link.vsix`);
}

/** Install the VSIX into the isolated server (layout differs between server versions). */
function installRemoteExtension() {
  const out = ssh(
    [
      `set -e; base=${q(RSERVER + '/.vscode-server')}`,
      `bin=$(ls -d "$base"/cli/servers/Stable-*/server/bin/code-server "$base"/bin/*/bin/code-server 2>/dev/null | head -1)`,
      `test -n "$bin" || { echo "no server found under $base"; exit 1; }`,
      `"$bin" --extensions-dir "$base/extensions" --install-extension ${q(RDIR + '/visual-link.vsix')} --force 2>&1 | tail -2`,
      `ls "$base/extensions"`,
    ].join('; '),
  );
  log('   remote install:', out.trim().split('\n').join(' | '));
  return /visual-link\.visual-link-/.test(out);
}

/** Install a marketplace extension into the isolated server (the server downloads it). */
function installRemoteFromMarketplace(id) {
  try {
    const out = ssh(
      [
        `set -e; base=${q(RSERVER + '/.vscode-server')}`,
        `bin=$(ls -d "$base"/cli/servers/Stable-*/server/bin/code-server "$base"/bin/*/bin/code-server 2>/dev/null | head -1)`,
        `test -n "$bin" || { echo "no server found under $base"; exit 1; }`,
        `"$bin" --extensions-dir "$base/extensions" --install-extension ${q(id)} 2>&1 | tail -2`,
        `ls "$base/extensions"`,
      ].join('; '),
      { timeout: 300000 },
    );
    log(`   remote install ${id}:`, out.trim().split('\n').join(' | '));
    return out.toLowerCase().includes(`${id.toLowerCase()}-`);
  } catch (e) {
    log(`   remote install ${id} failed:`, String(e.message ?? e).split('\n')[0]);
    return false;
  }
}

/**
 * Stop the isolated server on the node it runs on: the ssh alias may
 * round-robin over login nodes. "serve[r]": the pattern must not match the
 * command line of the shell running pkill.
 */
function stopRemoteServer() {
  const pat = q(`${RSERVER}/.vscode-serve[r]`);
  try {
    const out = ssh(
      `pkill -u "$USER" -f ${pat}; h=$(cat ${q(RDIR + '/server-host')} 2>/dev/null); ` +
        `if [ -n "$h" ] && [ "$h" != "$(hostname)" ]; then ssh -o BatchMode=yes -o ConnectTimeout=10 "$h" "pkill -u \\$USER -f ${pat}"; fi; ` +
        `echo "stopped the test server (node \${h:-unknown}); left: $(ssh -o BatchMode=yes -o ConnectTimeout=10 "\${h:-localhost}" "pgrep -u \\$USER -f ${pat} | wc -l" 2>/dev/null || echo '?')"`,
    );
    log('   ' + out.trim().split('\n').pop());
  } catch (e) {
    log('   could not stop the remote server:', String(e.message ?? e).split('\n')[0]);
  }
}

function remoteLog() {
  try {
    return ssh(`find ${q(RSERVER)} -name '*Visual Link.log' -exec tail -n 15 {} + 2>/dev/null`);
  } catch {
    return '';
  }
}

async function waitForRemoteWorkspace(page, timeout) {
  await waitFor(
    async () => {
      const rows = await page.locator('.explorer-folders-view .monaco-list-row').allTextContents();
      return rows.some((r) => r.includes('test.tex'));
    },
    'remote workspace in the explorer',
    timeout,
    1000,
  );
}

setup();
const folderUri = `vscode-remote://ssh-remote+${HOST}${RWS}`;
// "--folder-uri=<uri>" in one argument: as two arguments Code.exe exits at once on Windows.
const savedClipboard = saveClipboard();
const proc = launchCode([`--folder-uri=${folderUri}`, '--user-data-dir', UD, '--extensions-dir', EXT], PORT);
let browser;
try {
  let page;
  ({ browser, page } = await connect(PORT));
  log(`[0] connecting to ${HOST} (first connection installs the VS Code server into the scratch folder)…`);
  await waitForRemoteWorkspace(page, 6 * 60 * 1000).catch(async (e) => {
    await shot(page, 'connect_failed');
    throw e;
  });
  await shot(page, 'connected');

  // ---- 0b. install the way a user would: installed locally, then "Install in SSH: <host>"
  log(`[0b] Extensions view → Visual Link (installed locally) → "Install in SSH: ${HOST}"`);
  await runCommand(page, 'Extensions: Show Installed Extensions');
  await sleep(2500);
  const row = page.locator('.extensions-viewlet .monaco-list-row', { hasText: 'Visual Link' }).first();
  const installBtn = row.locator('.action-label', { hasText: /Install in SSH/ }).first();
  const viaButton = await installBtn
    .waitFor({ state: 'visible', timeout: 30000 })
    .then(() => true)
    .catch(() => false);
  await shot(page, 'install_in_ssh');
  if (viaButton) {
    await installBtn.click();
    const remoteHas = await waitFor(
      () => /visual-link\.visual-link-/.test(ssh(`ls ${q(RSERVER + '/.vscode-server/extensions')} 2>/dev/null || true`)),
      'extension on the remote server',
      120000,
      3000,
    ).catch(() => false);
    check(!!remoteHas, `"Install in SSH: ${HOST}" installed the extension on the remote host`);
    if (!remoteHas) check(installRemoteExtension(), 'fallback: extension installed with the server CLI');
  } else {
    check(false, `"Install in SSH: ${HOST}" button shown for the locally installed extension`);
    check(installRemoteExtension(), 'fallback: extension installed with the server CLI');
  }
  const hasLW = installRemoteFromMarketplace(LW_ID);
  check(hasLW, 'LaTeX Workshop installed into the test server (marketplace)');
  await runCommand(page, 'View: Show Explorer'); // the reloaded window restores the visible view
  await runCommand(page, 'Developer: Reload Window');
  await sleep(3000);
  await browser.close().catch(() => {});
  ({ browser, page } = await connect(PORT));
  await waitForRemoteWorkspace(page, 3 * 60 * 1000);
  await sleep(3000);

  // ---- 1. image → export on the remote; Claude Code runs outside VS Code (like MobaXterm)
  log('\n[1] remote image → annotate → export (Claude Code in an external terminal)');
  await page.keyboard.press('Control+`'); // a plain bash terminal: must not receive the reference
  await sleep(4000);
  // The terminal runs on the server's node: remember it for stopRemoteServer().
  await page.keyboard.type(`hostname > ${q(RDIR + '/server-host')}`, { delay: 5 });
  await page.keyboard.press('Enter');
  await sleep(1000);
  await quickOpen(page, 'mock_fig.png');
  await clickAnnotateButton(page);
  const f1 = await annotatorFrame(page);
  check(true, 'annotator opened (extension host on the remote machine)');
  await f1.evaluate(() => window.__visualLink.selectTool('rect'));
  await dragDoc(page, f1, 1120, 40, 2160, 690);
  await f1.locator('.viewport').focus();
  await page.keyboard.press('Enter');
  await sleep(300);
  await page.keyboard.type('Make panel (b) larger', { delay: 5 });
  await page.keyboard.press('Control+Enter');
  await sleep(300);
  await shot(page, 'image_annotated');
  await f1.click('header.toolbar button.export');
  const listing = await waitFor(
    () => {
      const l = ssh(`ls -A ${q(RWS + '/.visual-link')} 2>/dev/null || true`);
      return /\.md\b/.test(l) && l;
    },
    'remote export files',
    60000,
    2000,
  );
  log('   remote files:', listing.trim().split('\n').join(', '));
  check(/mock_fig_\d{8}-\d{6}\.png/.test(listing) && /\.gitignore/.test(listing), 'PNG, notes and .gitignore written on the remote host');
  const md1 = ssh(`cat ${q(RWS + '/.visual-link')}/mock_fig_*.md`);
  check(/1\. \*\*Box\*\*.*“Make panel \(b\) larger”/.test(md1), 'remote notes contain the numbered box');
  const png1 = ssh(`file ${q(RWS + '/.visual-link')}/mock_fig_*.png`);
  check(/PNG image data/.test(png1), `remote PNG is a valid image (${png1.trim().split(':').pop()?.trim()})`);
  await sleep(2000);
  await shot(page, 'image_exported');
  const base1 = /mock_fig_\d{8}-\d{6}/.exec(listing)?.[0] ?? '(none)';
  const flat1 = (await terminalText(page)).replace(/\s+/g, ' ');
  check(!flat1.includes(base1), 'nothing pasted into the VS Code terminal (it does not run claude)');
  const clip1 = readClipboard();
  log('   clipboard:', clip1);
  const want1 = `@${RWS}/.visual-link/${base1}.png @${RWS}/.visual-link/${base1}.md`;
  check(clip1.trim() === want1, 'local clipboard holds absolute @-paths on the remote host (paste into MobaXterm)');
  const latest1 = ssh(`cat ${q(LATEST)} 2>/dev/null || true`);
  check(latest1.includes(`- Notes file: \`${RWS}/.visual-link/${base1}.md\``) && /\*\*Box\*\*/.test(latest1), 'latest.md written on the remote host (read by /vl)');
  // A MobaXterm session is another ssh login, often on another login node.
  const other = ssh(`test -r ${q(`${RWS}/.visual-link/${base1}.png`)} && test -r ${q(`${RWS}/.visual-link/${base1}.md`)} && hostname`).trim();
  check(other.length > 0, `exported files readable from a separate ssh session (node ${other.split('\n').pop()})`);

  // ---- 2. PDF in LaTeX Workshop's editor (not scrolled yet: page 1) → SyncTeX on the remote
  log('\n[2] remote PDF → annotate → SyncTeX');
  const seen = new Set(page.frames());
  await quickOpen(page, 'test.pdf');
  const lwEditor = hasLW ? await lwViewerFrame(page, seen, 60000).catch(() => undefined) : undefined;
  await sleep(1500);
  await clickAnnotateButton(page);
  const f2 = await annotatorFrame(page, seen);
  check(true, 'annotator opened for the remote PDF');
  await sleep(2000);
  if (hasLW) {
    const p2 = await annotatorPage(f2);
    check(!!lwEditor && p2.page === 1 && p2.single, `LaTeX Workshop viewer at the top → page 1 only (${JSON.stringify(p2)})`);
  }
  await f2.evaluate(() => window.__visualLink.selectTool('rect'));
  await dragDoc(page, f2, 104, 66, 508, 336);
  await f2.evaluate(() => window.__visualLink.selectTool('highlighter'));
  await dragDoc(page, f2, 116, 535, 272, 535);
  await shot(page, 'pdf_annotated');
  await f2.click('header.toolbar button.export');
  const md2 = await waitFor(
    () => {
      const t = ssh(`cat ${q(RWS + '/.visual-link')}/test_*.md 2>/dev/null || true`);
      return t.includes('LaTeX source') && t;
    },
    'remote PDF notes',
    60000,
    2000,
  );
  log(md2.split('\n').filter((l) => /LaTeX source|Figure file|Text under/.test(l)).map((l) => '   ' + l.trim()).join('\n'));
  // No Claude terminal in VS Code → absolute paths.
  check(/LaTeX source: `(?:\/[^`]*\/)?test\.tex:18`/.test(md2), 'figure box → test.tex:18 (SyncTeX read on the remote)');
  check(/Figure file: `(?:\/[^`]*\/)?figures\/mock_fig\.png`/.test(md2), 'figure box → figures/mock_fig.png');
  check(/LaTeX source: `(?:\/[^`]*\/)?test\.tex:24`/.test(md2), 'highlight → test.tex:24');

  // ---- 2b. scrolled in LaTeX Workshop's viewer → the annotator opens that page only
  if (hasLW) {
    const pdfName = PAPER ? 'paper.pdf' : 'test.pdf';
    log(`\n[2b] remote LaTeX Workshop viewer scrolled (${pdfName}) → annotator on that page only`);
    // Close the test.pdf annotator (its tab's ×) so that the next click opens a new one.
    const annTab = page.locator('.editor-group-container.active .tab', { hasText: 'test.pdf · p. 1' }).first();
    if (await annTab.isVisible().catch(() => false)) {
      await annTab.hover();
      await annTab.locator('.tab-actions .action-label').first().click();
      await sleep(800);
    }
    const seenV = new Set(page.frames());
    await quickOpen(page, pdfName);
    const viewer = PAPER ? await lwViewerFrame(page, seenV, 180000) : lwEditor;
    await sleep(1500);
    const total = await viewer.evaluate(() => window.PDFViewerApplication.pagesCount);
    const target = PAPER ? Math.max(2, Math.min(12, total - 1)) : 2;
    const at = await lwScrollTo(viewer, target);
    log(`   viewer (${total} pages):`, JSON.stringify(at));
    const seenB = new Set(page.frames());
    await clickAnnotateButton(page);
    const fb = await annotatorFrame(page, seenB, 180000);
    const onPage = (n) =>
      waitFor(
        async () => {
          const s = await annotatorPage(fb);
          return s.page === n ? s : undefined;
        },
        `annotator on page ${n}`,
        30000,
      ).catch(async () => annotatorPage(fb));
    const pb = await onPage(target);
    check(pb.page === target && pb.single, `viewer on page ${target} → new annotator shows page ${target} only (${JSON.stringify(pb)})`);
    const tabB = await page.locator('.editor-group-container.active .tab.active').first().getAttribute('aria-label').catch(() => '');
    check(new RegExp(`p\\. ${target}\\b`).test(tabB ?? ''), `tab title shows the page (${tabB})`);
    await shot(page, 'lw_scrolled');
    // Zoomed to the page width, another page: the open annotator follows.
    const target2 = target > 4 ? target - 4 : 1;
    await quickOpen(page, pdfName);
    await sleep(1000);
    const at2 = await lwScrollTo(viewer, target2, 'page-width');
    log('   viewer:', JSON.stringify(at2));
    await clickAnnotateButton(page);
    const pc = await onPage(target2);
    check(pc.page === target2 && pc.single, `page width, page ${target2} → the open annotator switches to page ${target2} (${JSON.stringify(pc)})`);
    log('   ' + remoteLog().split('\n').filter((l) => /LaTeX Workshop viewer|viewer zoom/.test(l)).slice(-4).join('\n   '));
  }

  // ---- 3. .tex cursor → page 2
  log('\n[3] remote .tex cursor → PDF page');
  await quickOpen(page, 'test.tex');
  await page.keyboard.press('Control+G');
  await page.keyboard.type('33', { delay: 10 });
  await page.keyboard.press('Enter');
  await sleep(500);
  await runCommand(page, 'Visual Link: Annotate Compiled PDF Page at Cursor');
  const pageNo = await waitFor(
    async () => {
      for (const f of page.frames()) {
        const n = await f.evaluate(() => (window.__visualLink?.pdf ? window.__visualLink.page : 0)).catch(() => 0);
        if (n === 2) return n;
      }
      return undefined;
    },
    'annotator at page 2',
    20000,
  ).catch(() => 0);
  check(pageNo === 2, '.tex line 33 → PDF page 2');
  await shot(page, 'tex_cursor');

  // ---- 4. /vl setup dialog on the remote: the skill goes to the remote home.
  // Dismissed with Escape, never "Add": that would write the developer's real ~/.claude there.
  log('\n[4] "Add /vl Skill" dialog on the remote (dismissed)');
  const remoteSkill = ssh('echo "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/vl/SKILL.md"').trim().split('\n').pop();
  const skillOnHost = () => ssh(`test -e ${q(remoteSkill)} && echo yes || echo no`).trim().split('\n').pop();
  const skillBefore = skillOnHost();
  await quickOpen(page, 'test.tex'); // focus out of the annotator webview
  await runCommand(page, 'Visual Link: Add /vl Skill to Claude Code');
  const dialog = page.locator('.monaco-dialog-box').first();
  const dialogText = await dialog
    .waitFor({ state: 'visible', timeout: 15000 })
    .then(() => dialog.innerText())
    .catch(() => '');
  await shot(page, 'vl_dialog_remote');
  if (dialogText) await page.keyboard.press('Escape');
  await sleep(1000);
  log('   dialog:', dialogText.replace(/\s+/g, ' ').slice(0, 200));
  check(
    dialogText.includes('Claude Code on the remote host?') && dialogText.includes(`Writes ${remoteSkill}.`) && !/\blogin\d+\b/.test(dialogText),
    `dialog: skill goes to the remote home (${remoteSkill}), no login-node name`,
  );
  check(!(await dialog.isVisible().catch(() => false)) && skillOnHost() === skillBefore, 'dismissed: nothing written to ~/.claude on the host');
} catch (e) {
  fail();
  log('ERROR', e.stack ?? e);
  const pages = browser ? browser.contexts().flatMap((c) => c.pages()) : [];
  if (pages[0]) await shot(pages[0], 'error');
} finally {
  log('\n--- remote Visual Link log (tail)\n' + remoteLog().trim());
  await browser?.close().catch(() => {});
  proc.kill();
  restoreClipboard(savedClipboard);
  await sleep(2000);
  stopRemoteServer(); // only processes started from our scratch folder
  if (!keep) {
    fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    try {
      ssh(`rm -rf ${q(RDIR)}`);
    } catch {
      // ignore
    }
  }
}
log(failureCount() ? `\n${failureCount()} check(s) failed` : '\nall checks passed');
process.exit(failureCount() ? 1 : 0);
