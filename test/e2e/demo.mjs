// Records the README demo (docs/demo.mp4 + docs/demo.gif) in a real, isolated
// VS Code, set up like vscode.mjs: the demo paper (test/fixtures/demo) in
// LaTeX Workshop's viewer → ✎ → marks with notes → Export → the reference is
// pasted into Claude Code, running in a VS Code terminal → Claude Code edits the
// figure script and the .tex file and rebuilds → LaTeX Workshop shows the new
// PDF. A drawn cursor and captions are added to the workbench DOM; the window is
// captured with the DevTools screencast and encoded with ffmpeg. Claude Code's
// thinking and processing time is fast-forwarded in the video (with a "▶▶ fast-forward"
// badge); what it shows in the terminal plays in real time.
// The demo figure has flaws to mark up: the legend in (a) covers the curves, and
// (b) uses other colours than (a). Nothing in the demo files says so: Claude Code
// learns it from the marks.
//
//   npm run package && node test/e2e/demo.mjs [--check] [--keep] [--no-encode | --encode-only]
//
// Needs ffmpeg, a local LaTeX Workshop (copied like in vscode.mjs), Claude Code
// (`claude` on PATH, logged in) and, for Claude's rebuild, pdflatex and Python
// with matplotlib: on PATH, or in .tools/tinytex and .tools/demo-py (CLAUDE.md).
//
// Claude Code runs for real, on your account (one session, usually under a minute), from
// an isolated config folder in the work folder (CLAUDE_CONFIG_DIR: none of your
// settings, CLAUDE.md, plugins, MCP servers or history, nothing written to
// ~/.claude). It gets your current access token through the environment
// (CLAUDE_CODE_OAUTH_TOKEN; set that variable yourself, e.g. from
// `claude setup-token`, to use another one). Edits and commands are allowed
// without prompts: the workspace is a throwaway copy.
// --check starts Claude Code, saves preroll.png and preroll.txt in the work
// folder and stops, without sending a prompt.
//
// The demo paper is copied to <work folder>\paper (DEMO_WS to change it; its path shows
// in Claude Code's header). Never a folder at the root of a drive. Under the home folder,
// Claude Code also loads the CLAUDE.md files of the folders above, ~/.claude/CLAUDE.md
// among them (as a project file, despite CLAUDE_CONFIG_DIR): the take's settings exclude
// them (claudeMdExcludes). Before VS Code starts, `claude -p "/context all"` (a local
// command, no prompt to the model) must list the paper's CLAUDE.md and nothing else.
// Paths under the home folder show the username. Claude Code's header shortens the home
// folder to ~, but shell commands and Claude's replies show as written: the paper's
// CLAUDE.md asks for relative paths, and a take whose commands or replies contain the
// home folder fails (its frames are kept; --encode-only encodes them anyway).
// Don't touch the mouse over the window while it records.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  annotateButton,
  annotatorFrame,
  codeCli,
  connect,
  copyLocalExtension,
  currentVsix,
  docToPage,
  CODE_DIR,
  launchCode,
  log,
  lwViewerFrame,
  quickOpen,
  restoreClipboard,
  runCommand,
  saveClipboard,
  sleep,
  waitFor,
} from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = new Set(process.argv.slice(2));
const WORK = process.env.E2E_DIR ?? path.join(os.tmpdir(), 'visual-cue-demo');
const UD = path.join(WORK, 'user-data');
const EXT = path.join(WORK, 'extensions');
const FRAMES = path.join(WORK, 'frames');
const CLAUDE_DIR = path.join(WORK, 'claude-config'); // CLAUDE_CONFIG_DIR of the demo's Claude Code
const EVENTS = path.join(WORK, 'claude-events.txt'); // its Stop hook appends here
const WS = process.env.DEMO_WS ?? path.join(WORK, 'paper');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'demo');
const OUT = path.join(ROOT, 'docs');
const PORT = 9335;
const W = 1360; // window content size in CSS px (the window is forced to 1x); the annotator toolbar fits in one row
const H = 850;
const PANEL_W = 660; // Claude Code's terminal, in the panel on the right
// Claude Code's thinking and processing time is fast-forwarded: after each new thing in its
// terminal (from the session transcript) the video plays in real time for a while, a diff
// longest; idle stretches of FF_MIN s or more play up to FF_SPEED times faster, with a badge.
const HOLD_DIFF = 3; // s of real time after an Edit/Write, which shows a diff
const HOLD_LINE = 0.8; // after another tool call or its result
const FF_MIN = 1.5;
const FF_SPEED = 8;
const FF_SHOWN = 0.6; // a fast-forwarded stretch lasts at least this long in the video, for the badge
const REQUEST = 'Please make these changes and rebuild the PDF.';
const FIXTURE_PREFIX = '/work/paper/./'; // SyncTeX input prefix in the fixture

// pdflatex and Python with matplotlib for Claude's rebuild (TinyTeX + a venv, see CLAUDE.md)
const TOOL_DIRS = [path.join(ROOT, '.tools', 'tinytex', 'bin', 'windows'), path.join(ROOT, '.tools', 'demo-py', 'Scripts')].filter((d) =>
  fs.existsSync(d),
);
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
const TOOL_ENV = { [PATH_KEY]: [...TOOL_DIRS, process.env[PATH_KEY]].join(path.delimiter) };
// On Windows, Claude Code's Bash tool starts from the registry PATH (+ ~/.bashrc), not
// the PATH it inherits; a SessionStart hook adds the tools through $CLAUDE_ENV_FILE.
const ENV_SH = path.join(WORK, 'claude-path.sh');
const posixPath = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

// The terminal runs PowerShell without your profile (conda, prompt themes…), so it
// loads VS Code's shell integration itself: Visual Cue sees `claude` running there.
// Its prompt names only the paper's folder: the full path is under the home folder
// (it would show the username) and too long for the panel. Shell integration wraps
// the prompt function it finds, so that is defined first.
function terminalCommand() {
  const q = (s) => s.replace(/'/g, "''");
  return `function global:prompt { 'PS ${q(path.basename(WS))}> ' }; . '${q(shellIntegrationScript())}'`;
}

function shellIntegrationScript() {
  const rel = path.join('resources', 'app', 'out', 'vs', 'workbench', 'contrib', 'terminal', 'common', 'scripts', 'shellIntegration.ps1');
  const dirs = ['', ...fs.readdirSync(CODE_DIR)].map((d) => path.join(CODE_DIR, d, rel));
  const found = dirs.find((f) => fs.existsSync(f));
  if (!found) throw new Error(`VS Code's shellIntegration.ps1 not found under ${CODE_DIR}`);
  return found;
}

// ------------------------------------------------------------------ setup

function checkTools() {
  const run = (cmd, a) => execFileSync(cmd, a, { env: { ...process.env, ...TOOL_ENV }, stdio: 'pipe', timeout: 60000 }).toString();
  try {
    run('pdflatex', ['--version']);
  } catch {
    throw new Error('pdflatex not found: put TinyTeX in .tools/tinytex (see CLAUDE.md) or a TeX distribution on PATH');
  }
  try {
    run('python', ['-c', 'import matplotlib, numpy']);
  } catch {
    throw new Error('Python with matplotlib not found: make the .tools/demo-py venv (see CLAUDE.md)');
  }
  try {
    return run('claude', ['--version']).trim().split(/\s/)[0];
  } catch {
    throw new Error('Claude Code (claude) not found on PATH');
  }
}

/** The access token of the logged-in Claude Code, for the demo's isolated instance (never printed). */
function claudeToken() {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const file = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), '.credentials.json');
  let oauth;
  try {
    oauth = JSON.parse(fs.readFileSync(file, 'utf8')).claudeAiOauth;
  } catch {
    oauth = undefined;
  }
  if (!oauth?.accessToken) throw new Error('Claude Code is not logged in here: run claude and /login, or set CLAUDE_CODE_OAUTH_TOKEN');
  const min = (oauth.expiresAt - Date.now()) / 60000;
  if (!(min > 25)) {
    throw new Error(`Claude Code's access token expires in ${Math.round(min)} min: record once Claude Code has refreshed it, or set CLAUDE_CODE_OAUTH_TOKEN`);
  }
  return oauth.accessToken;
}

function setup(claudeVersion) {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.rmSync(WS, { recursive: true, force: true });
  fs.mkdirSync(path.join(UD, 'User'), { recursive: true });
  fs.mkdirSync(EXT, { recursive: true });
  fs.mkdirSync(FRAMES, { recursive: true });
  fs.mkdirSync(path.join(WS, 'figures'), { recursive: true });

  for (const f of ['paper.tex', 'paper.pdf', 'make_figure.py']) fs.copyFileSync(path.join(FIXTURES, f), path.join(WS, f));
  fs.copyFileSync(path.join(FIXTURES, 'figures', 'cycling.png'), path.join(WS, 'figures', 'cycling.png'));
  fs.writeFileSync(
    path.join(WS, 'CLAUDE.md'),
    [
      '# Paper',
      '',
      '- `python make_figure.py` writes `figures/cycling.png`.',
      '- Build the PDF with `pdflatex -synctex=1 -interaction=nonstopmode paper.tex`, twice.',
      '- `.visual-cue/` holds my annotated pages: read the `.md` notes and look at the `.png` before editing.',
      '  Numbered marks in the image match the numbered notes.',
      '- Change files with the Edit tool (not scripts), so I can follow each diff.',
      '- The shell starts in this folder: run commands with relative paths, without `cd`.',
      '',
    ].join('\n'),
  );
  const sync = zlib.gunzipSync(fs.readFileSync(path.join(FIXTURES, 'paper.synctex.gz'))).toString('utf8');
  fs.writeFileSync(path.join(WS, 'paper.synctex.gz'), zlib.gzipSync(sync.split(FIXTURE_PREFIX).join(WS.replace(/\\/g, '/') + '/./')));

  fs.writeFileSync(
    path.join(UD, 'User', 'settings.json'),
    JSON.stringify(
      {
        'security.workspace.trust.enabled': false,
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'workbench.layoutControl.enabled': false,
        'workbench.editor.enablePreview': false,
        'workbench.editor.empty.hint': 'hidden',
        'workbench.editorAssociations': { '*.pdf': 'latex-workshop-pdf-hook' },
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'workbench.panel.defaultLocation': 'right',
        'window.menuStyle': 'custom',
        'window.restoreWindows': 'none',
        'window.commandCenter': false,
        'window.dialogStyle': 'custom',
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'extensions.autoCheckUpdates': false,
        'extensions.ignoreRecommendations': true,
        'telemetry.telemetryLevel': 'off',
        'git.enabled': false,
        'chat.disableAIFeatures': true,
        'editor.minimap.enabled': false,
        'breadcrumbs.enabled': false,
        'terminal.integrated.profiles.windows': {
          PowerShell: { path: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', terminalCommand()] },
        },
        'terminal.integrated.defaultProfile.windows': 'PowerShell',
        'terminal.integrated.gpuAcceleration': 'off', // DOM renderer: the script reads the terminal text
        'terminal.integrated.fontSize': 13,
        'terminal.integrated.stickyScroll.enabled': false,
        'terminal.integrated.suggest.enabled': false,
        'terminal.integrated.enablePersistentSessions': false,
        'latex-workshop.view.pdf.viewer': 'tab',
        'latex-workshop.latex.autoBuild.run': 'never', // Claude Code builds
        'latex-workshop.message.update.show': false,
        'visualCue.retentionDays': 0,
        'visualCue.latestFile': '', // no "/cue skill" offer in the video
      },
      null,
      1,
    ),
  );

  // Claude Code's own config: model, no prompts in a throwaway folder, the tools on
  // its Bash PATH, a Stop hook that tells the script it is done, no first-run screens.
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'echo stop >> "$VC_DEMO_EVENTS"' }] }] };
  if (TOOL_DIRS.length) {
    fs.writeFileSync(ENV_SH, `export PATH="${TOOL_DIRS.map(posixPath).join(':')}:$PATH"\n`);
    hooks.SessionStart = [{ hooks: [{ type: 'command', command: 'cat "$VC_DEMO_ENV_SH" >> "$CLAUDE_ENV_FILE"' }] }];
  }
  fs.writeFileSync(
    path.join(CLAUDE_DIR, 'settings.json'),
    JSON.stringify(
      {
        model: process.env.DEMO_MODEL ?? 'opus',
        // accept-edits mode (the footer shows it) instead of the default auto mode; the allow
        // list already lets every tool run without asking. CLAUDE.md asks for Edit-tool changes,
        // so the video shows diffs (otherwise Claude may apply them all in one Python script).
        permissions: { allow: ['Bash', 'PowerShell', 'Edit', 'Write'], defaultMode: 'acceptEdits' },
        hooks,
        spinnerTipsEnabled: false,
        claudeMdExcludes: claudeMdExcludes(),
      },
      null,
      1,
    ),
  );
  const trusted = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
  fs.writeFileSync(
    path.join(CLAUDE_DIR, '.claude.json'),
    JSON.stringify(
      {
        hasCompletedOnboarding: true,
        theme: 'dark',
        lastReleaseNotesSeen: claudeVersion,
        lastClawdEntranceVersion: claudeVersion, // no mascot animation
        hasSeenAutoDefaultNotice: true, // no "auto mode is now the default" notice
        autoModeOptInDismissed: true, // no "make auto mode your default?" (startClaude declines it otherwise)
        officialMarketplaceAutoInstallAttempted: true, // no plugin marketplace download
        projects: { [WS.replace(/\\/g, '/')]: trusted, [WS]: trusted },
      },
      null,
      1,
    ),
  );

  const vsix = currentVsix(ROOT);
  if (!vsix) throw new Error('package first: npm run package');
  codeCli(['--user-data-dir', UD, '--extensions-dir', EXT, '--install-extension', path.join(ROOT, 'dist-vsix', vsix), '--force'], { stdio: 'pipe' });
  if (!copyLocalExtension(EXT, 'james-yu.latex-workshop')) throw new Error('the demo needs LaTeX Workshop installed in your VS Code');
}

/** Instruction files the take's Claude Code must not load: CLAUDE.md files in the folders above
 *  the demo paper, which under the home folder include ~/.claude/CLAUDE.md, the developer's own.
 *  Patterns are globs on absolute paths, with / and both drive-letter cases. */
function claudeMdExcludes() {
  const glob = (p) => p.replace(/\\/g, '/').replace(/[()[\]{}!*?+@]/g, '\\$&');
  const out = new Set(['**/.claude/CLAUDE.md', '**/.claude/rules/**']);
  for (let dir = path.dirname(WS); ; dir = path.dirname(dir)) {
    const base = glob(dir).replace(/\/$/, '');
    const forms = /^[A-Za-z]:/.test(base) ? [base[0].toUpperCase() + base.slice(1), base[0].toLowerCase() + base.slice(1)] : [base];
    for (const b of forms) for (const f of ['CLAUDE.md', 'CLAUDE.local.md']) out.add(`${b}/${f}`);
    if (path.dirname(dir) === dir) break;
  }
  return [...out];
}

/** The instruction files Claude Code loads in the demo paper with the take's settings, from
 *  `claude -p "/context all"` (a local command: no prompt goes to the model). Throws unless the
 *  paper's own CLAUDE.md is the only one. It runs on a copy of the config folder, so the take's
 *  gets no extra session (encode() reads the take's transcript from there). */
function checkInstructionFiles(token) {
  const dir = path.join(WORK, 'claude-preflight');
  fs.cpSync(CLAUDE_DIR, dir, { recursive: true });
  let out;
  try {
    out = execFileSync('claude', ['-p', '/context all'], {
      cwd: WS,
      env: { ...process.env, ...claudeEnv(token), CLAUDE_CONFIG_DIR: dir },
      stdio: 'pipe',
      timeout: 120000,
    }).toString();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  // rows of the "Memory files" table: | Project | C:\…\paper\CLAUDE.md | 24 |
  const files = out
    .split('\n')
    .filter((l) => l.trim().startsWith('|'))
    .map((l) => l.split('|').map((c) => c.trim()).find((c) => /CLAUDE(\.local)?\.md$|[\\/]rules[\\/]/i.test(c)))
    .filter(Boolean);
  const inPaper = (f) => {
    const rel = path.relative(WS, f);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  log(`instruction files: ${files.join(', ') || 'none'}`);
  const foreign = files.filter((f) => !inPaper(f));
  if (foreign.length) throw new Error(`Claude Code would load instruction files from outside the demo paper: ${foreign.join(', ')}`);
  if (!files.some((f) => inPaper(f) && path.basename(f) === 'CLAUDE.md')) throw new Error("Claude Code doesn't load the demo paper's CLAUDE.md");
}

/** The shell commands and replies in Claude Code's transcript that contain the home folder (any
 *  slash style or case). Claude Code shows them as written; its file tools show relative paths. */
function homeShown(transcript) {
  const home = os.homedir();
  const forms = [home, home.replace(/\\/g, '/'), `/${home[0]}${home.slice(2).replace(/\\/g, '/')}`].map((s) => s.toLowerCase());
  const shown = [];
  for (const line of fs.readFileSync(transcript, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.type !== 'assistant' || !Array.isArray(m.message?.content)) continue;
    for (const b of m.message.content) {
      const text = b.type === 'text' ? b.text : b.type === 'tool_use' && typeof b.input?.command === 'string' ? b.input.command : undefined;
      if (text && forms.some((f) => text.toLowerCase().includes(f))) shown.push(text.replace(/\s+/g, ' ').slice(0, 160));
    }
  }
  return shown;
}

/** Environment of the demo's VS Code, inherited by its terminal and the Claude Code in it. */
function claudeEnv(token) {
  return {
    ...TOOL_ENV,
    CLAUDE_CONFIG_DIR: CLAUDE_DIR,
    CLAUDE_CODE_OAUTH_TOKEN: token,
    CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1', // it would install its VS Code extension with your own `code`
    CLAUDE_CODE_AUTO_CONNECT_IDE: 'false',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    VC_DEMO_EVENTS: EVENTS.replace(/\\/g, '/'),
    VC_DEMO_ENV_SH: ENV_SH.replace(/\\/g, '/'),
  };
}

/** Size the window so its content is W x H CSS px (Windows; physical px = CSS px at 1x). */
function moveWindow(pid, outerW, outerH) {
  const ps = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class CueDemoWin {
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
"@
[CueDemoWin]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$hwnd = (Get-Process -Id ${pid}).MainWindowHandle
if ($hwnd -eq [IntPtr]::Zero) { throw 'no window yet' }
[CueDemoWin]::ShowWindow($hwnd, 9) | Out-Null
[CueDemoWin]::MoveWindow($hwnd, 80, 60, ${outerW}, ${outerH}, $true) | Out-Null
[CueDemoWin]::SetForegroundWindow($hwnd) | Out-Null`;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 30000, stdio: 'pipe' });
}

async function sizeWindow(page, pid) {
  let outer = { w: W + 16, h: H + 8 };
  for (let i = 0; i < 3; i++) {
    await waitFor(
      () => {
        try {
          moveWindow(pid, outer.w, outer.h);
          return true;
        } catch {
          return false;
        }
      },
      'VS Code window handle',
      30000,
      1000,
    );
    await sleep(800);
    const inner = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }));
    if (inner.w === W && inner.h === H) return inner;
    outer = { w: outer.w + (W - inner.w), h: outer.h + (H - inner.h) };
  }
  return page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }));
}

// ------------------------------------------------------------------ the terminal with Claude Code

/** Visible lines of the terminal in the panel (DOM renderer). */
const termLines = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.part.panel .terminal-wrapper.active .xterm-rows > div')].map((d) => d.textContent ?? ''));

const panelBox = (page) =>
  page.evaluate(() => {
    const p = document.querySelector('.part.panel');
    const r = p?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : undefined;
  });

/** Start `claude` in a new terminal (panel on the right) and wait for its prompt. */
async function startClaude(page) {
  await runCommand(page, 'Terminal: Create New Terminal');
  await waitFor(async () => (await termLines(page)).some((l) => /^PS [^>]*>/.test(l.trim())), 'PowerShell prompt', 60000, 500);
  await page.keyboard.type('claude', { delay: 20 });
  await page.keyboard.press('Enter');
  let quiet = 0;
  return waitFor(
    async () => {
      const lines = await termLines(page);
      const text = lines.join('\n');
      if (/trust the files|Do you trust/i.test(text)) {
        await page.keyboard.press('Enter'); // folder trust, should the pre-seeded config not cover it
        await sleep(1500);
        quiet = 0;
        return undefined;
      }
      if (/Make auto mode your default|Esc to decline/i.test(text)) {
        await page.keyboard.press('Escape'); // keep accept-edits mode
        await sleep(1500);
        quiet = 0;
        return undefined;
      }
      // the empty input line (not a menu's "❯ option"), stable for 2 s: no dialog came up meanwhile
      quiet = lines.some((l) => /^❯\s*$/.test(l)) && /Claude Code v/.test(text) ? quiet + 1 : 0;
      return quiet >= 4 ? text : undefined;
    },
    'Claude Code prompt',
    90000,
    500,
  );
}

/** Drag the sash between the editors and the panel so the panel is `width` px wide. */
async function setPanelWidth(page, width) {
  const p = await panelBox(page);
  if (!p) throw new Error('the panel is not visible');
  const sash = await page.evaluate((left) => {
    const s = [...document.querySelectorAll('.monaco-sash.vertical')]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.height > 200 && Math.abs(r.x + r.width / 2 - left) < 6)[0];
    return s && { x: s.x + s.width / 2, y: s.y + s.height / 2 };
  }, p.x);
  if (!sash) throw new Error('no sash at the panel edge');
  await page.mouse.move(sash.x, sash.y);
  await page.mouse.down();
  await page.mouse.move(W - width, sash.y, { steps: 10 });
  await page.mouse.up();
  await sleep(500);
  return panelBox(page);
}

// ------------------------------------------------------------------ overlay: cursor, clicks, captions

async function installOverlay(page) {
  await page.evaluate(() => {
    document.getElementById('cue-demo-overlay')?.remove();
    const NS = 'http://www.w3.org/2000/svg';
    const root = document.createElement('div');
    root.id = 'cue-demo-overlay';
    Object.assign(root.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483647' });

    const ring = document.createElement('div');
    Object.assign(ring.style, {
      position: 'absolute',
      width: '34px',
      height: '34px',
      marginLeft: '-17px',
      marginTop: '-17px',
      borderRadius: '50%',
      background: 'rgba(255, 196, 0, 0.45)',
      border: '2px solid rgba(255, 170, 0, 0.9)',
      opacity: '0',
      transform: 'scale(0.4)',
    });

    const cursor = document.createElementNS(NS, 'svg');
    cursor.setAttribute('width', '24');
    cursor.setAttribute('height', '30');
    cursor.setAttribute('viewBox', '0 0 24 30');
    const arrow = document.createElementNS(NS, 'path');
    arrow.setAttribute('d', 'M2 2 L2 23 L7.5 17.8 L11.2 26.5 L15 24.9 L11.4 16.4 L18.6 16.4 Z');
    arrow.setAttribute('fill', '#ffffff');
    arrow.setAttribute('stroke', '#111111');
    arrow.setAttribute('stroke-width', '1.6');
    arrow.setAttribute('stroke-linejoin', 'round');
    cursor.appendChild(arrow);
    Object.assign(cursor.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      marginLeft: '-2px',
      marginTop: '-2px',
      filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.55))',
      transformOrigin: '2px 2px',
    });

    const caption = document.createElement('div');
    Object.assign(caption.style, {
      position: 'absolute',
      left: '50%',
      bottom: '4px', // over the status bar, clear of the editors' controls
      transform: 'translateX(-50%)',
      maxWidth: '86%',
      background: 'rgba(16, 18, 24, 0.94)',
      color: '#ffffff',
      font: '600 17px/1.3 "Segoe UI", system-ui, sans-serif',
      padding: '7px 18px',
      borderRadius: '12px',
      border: '1px solid rgba(255,255,255,0.14)',
      boxShadow: '0 6px 24px rgba(0,0,0,0.45)',
      whiteSpace: 'nowrap',
      opacity: '0',
      transition: 'opacity 0.25s ease',
    });

    root.append(ring, caption, cursor);
    document.body.appendChild(root);
    window.__demo = {
      move(x, y) {
        cursor.style.left = `${x}px`;
        cursor.style.top = `${y}px`;
      },
      press(down) {
        cursor.style.transform = down ? 'scale(0.86)' : '';
      },
      click(x, y) {
        ring.style.left = `${x}px`;
        ring.style.top = `${y}px`;
        ring.animate(
          [
            { opacity: 1, transform: 'scale(0.4)' },
            { opacity: 0, transform: 'scale(1.5)' },
          ],
          { duration: 450, easing: 'ease-out' },
        );
      },
      caption(text) {
        if (!text) {
          caption.style.opacity = '0';
          return;
        }
        caption.textContent = text;
        caption.style.opacity = '1';
      },
    };
  });
}

// ------------------------------------------------------------------ recording

async function startRecording(page) {
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  const writes = [];
  const marks = {};
  let resized;
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = `f${String(frames.length).padStart(5, '0')}.png`;
    frames.push({ file, t: metadata?.timestamp ?? Date.now() / 1000 });
    if (!resized && metadata && (Math.round(metadata.deviceWidth) !== W || Math.round(metadata.deviceHeight) !== H)) {
      resized = `${Math.round(metadata.deviceWidth)}x${Math.round(metadata.deviceHeight)} at ${(frames.at(-1).t - frames[0].t).toFixed(1)} s`;
    }
    writes.push(fs.promises.writeFile(path.join(FRAMES, file), Buffer.from(data, 'base64')));
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  return {
    /** Remember a moment (same clock as the frame timestamps). */
    mark(name) {
      marks[name] = Date.now() / 1000;
    },
    async stop() {
      // one last frame so the final hold is long enough
      await sleep(300);
      await cdp.send('Page.stopScreencast').catch(() => {});
      await Promise.all(writes);
      frames.push({ ...frames.at(-1), t: Date.now() / 1000 + 0.5, hold: true });
      fs.writeFileSync(path.join(FRAMES, 'frames.json'), JSON.stringify({ frames, marks }));
      // Something outside the script (a click on the window, Win+Up…) resized it.
      if (resized) throw new Error(`the window changed size during the recording (${resized}); record again`);
      return frames;
    },
  };
}

function ffmpeg(argv) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...argv], { cwd: FRAMES, stdio: 'inherit' });
}

/** When Claude Code's terminal showed something new (wall-clock s, from the session transcript), and for how long to keep it in real time. */
function claudeEvents() {
  const file = path.join(WORK, 'claude-session.jsonl');
  if (!fs.existsSync(file)) return [];
  const tools = new Map(); // tool_use id → tool name
  const events = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    const t = Date.parse(m.timestamp ?? '') / 1000;
    const blocks = m.message?.content;
    if (!Number.isFinite(t) || !Array.isArray(blocks)) continue;
    for (const b of blocks) {
      if (b.type === 'tool_use') tools.set(b.id, b.name);
      const tool = b.type === 'tool_use' ? b.name : b.type === 'tool_result' ? tools.get(b.tool_use_id) : undefined;
      if (tool) events.push({ t, hold: /^(Edit|MultiEdit|Write)$/.test(tool) ? HOLD_DIFF : HOLD_LINE });
      else if (m.type === 'assistant' && b.type === 'text' && b.text.trim()) events.push({ t, hold: Math.min(4, 1.2 + b.text.length * 0.03) });
    }
  }
  return events;
}

/** Claude Code's idle stretches between fastStart and fastEnd: [from, to, speed] in recording time. */
function idleStretches(fastStart, fastEnd, events) {
  if (!events.length) return []; // no transcript: real time
  const busy = events.map((e) => [e.t - 0.25, e.t + e.hold]).sort((a, b) => a[0] - b[0]);
  const idle = [];
  let at = fastStart;
  for (const [from, to] of [...busy, [fastEnd, fastEnd]]) {
    const end = Math.min(from, fastEnd);
    if (end - at >= FF_MIN) idle.push([at, end]);
    at = Math.max(at, to);
    if (at >= fastEnd) break;
  }
  return idle.map(([a, b]) => [a, b, (b - a) / Math.max(FF_SHOWN, (b - a) / FF_SPEED)]);
}

function encode() {
  const data = JSON.parse(fs.readFileSync(path.join(FRAMES, 'frames.json'), 'utf8'));
  const frames = Array.isArray(data) ? data : data.frames;
  const { fastStart, fastEnd } = Array.isArray(data) ? {} : data.marks;
  const idle = fastStart && fastEnd ? idleStretches(fastStart, fastEnd, claudeEvents()) : [];
  const speed = (t) => idle.find(([a, b]) => t >= a && t < b)?.[2] ?? 1;
  let list = 'ffconcat version 1.0\n';
  let out = 0;
  const shown = []; // the fast-forwarded stretches in video time, for the badge
  for (let i = 0; i < frames.length - 1; i++) {
    const s = speed(frames[i].t);
    if (s > 1 && !(i > 0 && speed(frames[i - 1].t) > 1)) shown.push([out, out]);
    const d = Math.max(0.001, (frames[i + 1].t - frames[i].t) / s);
    out += d;
    if (s > 1) shown.at(-1)[1] = out;
    list += `file '${frames[i].file}'\nduration ${d.toFixed(4)}\n`;
  }
  list += `file '${frames.at(-1).file}'\n`;
  fs.writeFileSync(path.join(FRAMES, 'list.txt'), list);
  if (fastStart && fastEnd) {
    const cut = idle.reduce((sum, [a, b, s]) => sum + (b - a) * (1 - 1 / s), 0);
    log(`Claude Code: ${(fastEnd - fastStart).toFixed(1)} s, shown in ${(fastEnd - fastStart - cut).toFixed(1)} s (${idle.length} idle stretches fast-forwarded)`);
  }
  // Segoe UI Symbol: Segoe UI Bold has no ▶
  const font = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'seguisym.ttf').replace(/\\/g, '/').replace(':', '\\:');
  const badge = shown.length
    ? `drawtext=fontfile='${font}':text='▶▶ fast-forward':fontsize=21:fontcolor=0x111111:box=1:boxcolor=0xFFB000@0.95:boxborderw=9:` +
      `x=w-tw-26:y=9:enable='${shown.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+')}',`
    : '';
  fs.mkdirSync(OUT, { recursive: true });
  const mp4 = path.join(OUT, 'demo.mp4');
  const gif = path.join(OUT, 'demo.gif');
  ffmpeg(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-vf', `${badge}fps=30,format=yuv420p`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-movflags', '+faststart', mp4]);
  ffmpeg([
    '-f', 'concat', '-safe', '0', '-i', 'list.txt',
    '-vf', `${badge}fps=12,split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
    '-loop', '0', gif,
  ]);
  for (const f of [mp4, gif]) log(`${path.relative(ROOT, f)}: ${(fs.statSync(f).size / 1e6).toFixed(2)} MB`);
}

// ------------------------------------------------------------------ the demo

async function demo(page, lw, rec) {
  let mouse = { x: W * 0.62, y: H * 0.45 };
  const overlay = (fn, ...a) => page.evaluate(([f, b]) => window.__demo[f](...b), [fn, a]);
  const caption = (text) => overlay('caption', text);
  const moveTo = async (x, y, ms = 450) => {
    const steps = Math.max(6, Math.round(ms / 16));
    const { x: x0, y: y0 } = mouse;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const px = x0 + (x - x0) * e;
      const py = y0 + (y - y0) * e;
      await page.mouse.move(px, py);
      await overlay('move', px, py);
    }
    mouse = { x, y };
  };
  const click = async (x, y) => {
    await moveTo(x, y);
    await sleep(150);
    await overlay('click', x, y);
    await page.mouse.down();
    await sleep(70);
    await page.mouse.up();
  };
  const clickOn = async (locator) => {
    const b = await locator.boundingBox();
    await click(b.x + b.width / 2, b.y + b.height / 2);
  };
  const drag = async (from, to, ms) => {
    await moveTo(from.x, from.y);
    await sleep(180);
    await page.mouse.down();
    await overlay('press', true);
    await moveTo(to.x, to.y, ms);
    await sleep(100);
    await page.mouse.up();
    await overlay('press', false);
  };
  const type = (text, delay = 30) => page.keyboard.type(text, { delay });
  const editorBox = () => page.locator('.editor-group-container.active .editor-container').first().boundingBox();
  /** Evaluate `fn(arg)` in LaTeX Workshop's viewer frame (found again if it was replaced). */
  const viewer = async (fn, arg) => {
    try {
      return await lw.evaluate(fn, arg);
    } catch {
      lw = await lwViewerFrame(page);
      return lw.evaluate(fn, arg);
    }
  };
  /** Wheel-scroll LaTeX Workshop's viewer so `y` pt of page `n` is at the top. */
  const scrollViewer = async (n, y) => {
    const ed = await editorBox();
    await moveTo(ed.x + ed.width * 0.55, ed.y + ed.height * 0.55, 500);
    const dy = await viewer(
      ([i, top]) => {
        const v = window.PDFViewerApplication.pdfViewer;
        return v.getPageView(i - 1).div.offsetTop + (top * v.currentScale * 96) / 72 - document.getElementById('viewerContainer').scrollTop;
      },
      [n, y],
    );
    const notches = Math.max(1, Math.round(Math.abs(dy) / 100));
    for (let i = 0; i < notches; i++) {
      await page.mouse.wheel(0, dy / notches);
      await sleep(55);
    }
  };

  await overlay('move', mouse.x, mouse.y);
  await sleep(500);

  // 1. the paper in LaTeX Workshop's viewer: scroll to the top of page 2
  await caption('A LaTeX paper in LaTeX Workshop’s PDF viewer');
  await sleep(1800);
  await scrollViewer(2, -4.5);
  await sleep(1300); // LaTeX Workshop reports its position on 'scrollend'

  // 2. ✎ opens that page
  await caption('Click ✎ in the editor title bar (or press Ctrl+Alt+A)');
  await sleep(900);
  await clickOn(annotateButton(page));
  const f = await annotatorFrame(page);
  await waitFor(() => f.evaluate(() => window.__visualCue.page === 2), 'annotator on page 2', 15000);
  await caption('Visual Cue opens the page you were reading, page 2 only');
  await sleep(2000);

  // Zoom (Ctrl+wheel) so the figure and the paragraph under it fill the view:
  // doc y 58..400 pt, page centred. The point under the cursor stays put, so
  // pick it to land exactly on that view.
  const vp = await f.locator('.viewport').boundingBox();
  const t0 = await f.evaluate(() => {
    const e = window.__visualCue.editor;
    return { z: e.z, tx: e.tx, ty: e.ty };
  });
  const z1 = Math.min(1.75, (vp.height - 12) / 342, (vp.width - 40) / 453.5);
  const k = z1 / t0.z;
  const tx1 = (vp.width - 595.28 * z1) / 2;
  const ty1 = 6 - 58 * z1;
  await moveTo(vp.x + (tx1 - t0.tx * k) / (1 - k), vp.y + (ty1 - t0.ty * k) / (1 - k), 500);
  await page.keyboard.down('Control');
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, -Math.log(k) / 0.0018 / 8);
    await sleep(45);
  }
  await page.keyboard.up('Control');
  await sleep(700);

  const tool = (id) => f.locator(`header.toolbar button.tool[data-tool="${id}"]`);
  const marks = () => f.evaluate(() => window.__visualCue.doc.current().annotations.length);
  const mark = async (id, from, to, ms, text) => {
    const before = await marks();
    await clickOn(tool(id));
    await drag(await docToPage(f, from[0], from[1]), await docToPage(f, to[0], to[1]), ms);
    await waitFor(async () => (await marks()) > before, `${id} mark drawn`, 5000);
    await sleep(250);
    await f.locator('.viewport').focus();
    await page.keyboard.press('Enter');
    await waitFor(() => f.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'), `note editor for the ${id}`, 5000);
    await sleep(250);
    await type(text);
    await sleep(450);
    await page.keyboard.press('Control+Enter'); // closes the note
    await sleep(600);
  };

  // 3-5. marks with notes
  await caption('Box what you mean, press Enter, write a note');
  await mark('rect', [147, 88], [221, 131], 700, 'Legend hides the curves: move it below the plot');
  await caption('Arrows, highlights, guides, pins… each can carry a note');
  await mark('arrow', [372, 168], [328, 119], 600, 'Add a legend here and use the colours of (a)');
  await caption('Highlight text: the notes quote it and give its LaTeX line');
  await mark('highlighter', [88, 384.5], [523, 384.5], 1000, 'Too long: split this sentence in two');

  // 6. export: the reference goes into Claude Code's prompt (the terminal opens on the right)
  await caption('Export for Claude (Ctrl+Enter)');
  await clickOn(f.locator('aside.sidebar button.export'));
  await waitFor(async () => /Saved/.test((await f.locator('.toast').allTextContents()).join(' ')), 'export toast', 20000);
  await waitFor(async () => /visual-cue|\[Image #\d|\[Pasted text/.test((await termLines(page)).join('\n')), 'reference in Claude Code’s prompt', 15000);
  await caption('The marked-up page and its notes are pasted into Claude Code');
  const ed0 = await editorBox();
  await moveTo(ed0.x + ed0.width * 0.5, ed0.y + ed0.height * 0.45, 600); // out of the terminal
  await sleep(2400);

  // 7. the request; Claude Code works (its idle time fast-forwarded in the video) while the PDF stays in view
  await caption('Add a request and press Enter');
  await type(REQUEST, 40);
  await sleep(700);
  await page.keyboard.press('Enter');
  await sleep(1200);
  await caption('Claude Code reads the notes, edits make_figure.py and paper.tex, and rebuilds the PDF');
  const tab = page.locator('.tabs-container .tab', { hasText: 'p. 2' }).first();
  await clickOn(tab.locator('.tab-actions .action-label').first()); // close the annotator: LaTeX Workshop's viewer is under it
  await sleep(1200);
  const before = await viewer(() => window.PDFViewerApplication.pdfDocument.fingerprints[0]);
  await scrollViewer(2, 52);
  await sleep(600);
  rec.mark('fastStart');
  const t1 = Date.now();
  let prompts = 0;
  for (;;) {
    if (fs.existsSync(EVENTS) && /stop/.test(fs.readFileSync(EVENTS, 'utf8'))) break;
    if (Date.now() - t1 > 15 * 60e3) throw new Error('Claude Code did not finish within 15 minutes');
    const text = (await termLines(page)).join('\n');
    if (/Do you want to (proceed|make this edit|create)/.test(text) && prompts < 10) {
      // not expected (edits and commands are allowed in its settings): accept
      prompts++;
      log('answering a permission prompt:', text.split('\n').filter((l) => l.trim()).slice(-8).join(' | '));
      await page.locator('.part.panel .xterm-screen').first().click({ position: { x: 40, y: 40 } });
      await page.keyboard.press('Enter');
      await sleep(1500);
    }
    await sleep(500);
  }
  rec.mark('fastEnd');
  log(`Claude Code finished after ${((Date.now() - t1) / 1000).toFixed(0)} s`);

  // 8. the result
  await waitFor(
    async () => (await viewer(() => window.PDFViewerApplication.pdfDocument?.fingerprints?.[0])) !== before,
    'LaTeX Workshop to reload the rebuilt PDF',
    30000,
  );
  await caption('Done. LaTeX Workshop reloads the rebuilt PDF');
  await sleep(3800);
  await clickOn(page.locator('.part.panel [aria-label^="Hide Panel"]').first());
  const ed1 = await editorBox(); // off the editor's title buttons, which now sit under the cursor
  await moveTo(ed1.x + ed1.width * 0.5, ed1.y + ed1.height * 0.45, 500);
  await sleep(700);
  await scrollViewer(2, 50);
  await caption('The rebuilt page, with all three changes');
  await sleep(5200);
  await caption('Claude Code in another terminal? Paste the reference or type /cue. Works over Remote-SSH too.');
  await sleep(3800);
}

// ------------------------------------------------------------------ main

if (args.has('--encode-only')) {
  encode();
  process.exit(0);
}

const claudeVersion = checkTools();
const token = claudeToken();
setup(claudeVersion);
checkInstructionFiles(token);
const savedClipboard = saveClipboard();
const proc = launchCode(
  [WS, '--user-data-dir', UD, '--extensions-dir', EXT, '--force-device-scale-factor=1', '--disable-features=CalculateNativeWinOcclusion'],
  PORT,
  claudeEnv(token),
);
let browser;
let failed = false;
let recorded = false;
try {
  let page;
  ({ browser, page } = await connect(PORT));
  const size = await sizeWindow(page, proc.pid);
  log(`window content ${size.w}x${size.h} @${size.dpr}x`);
  await sleep(3000);
  // The empty secondary side bar (chat) takes 300 px: hide it (Ctrl+Alt+B toggles it).
  const auxWidth = () => page.evaluate(() => document.querySelector('.part.auxiliarybar')?.getBoundingClientRect().width ?? 0);
  if ((await auxWidth()) > 0) {
    await page.keyboard.press('Control+Alt+B');
    await sleep(800);
  }
  if ((await auxWidth()) > 0) throw new Error('the secondary side bar is still visible');
  await quickOpen(page, 'paper.pdf');
  const lw = await lwViewerFrame(page);
  await runCommand(page, 'View: Close Primary Side Bar');

  // Claude Code in a terminal on the right, started before the recording
  const prompt = await startClaude(page);
  const panel = await setPanelWidth(page, PANEL_W);
  log(`Claude Code is ready; panel ${Math.round(panel.width)}x${Math.round(panel.height)}`);
  await sleep(1500);
  if (args.has('--check')) {
    await page.screenshot({ path: path.join(WORK, 'preroll.png') });
    fs.writeFileSync(path.join(WORK, 'preroll.txt'), (await termLines(page)).join('\n'));
    const actions = await page.evaluate(() =>
      [...document.querySelectorAll('.part.panel .composite.title [aria-label]')].map((e) => `${e.getAttribute('aria-label')} <${e.className}>`),
    );
    log('panel actions:', actions.join(' | '));
    const decorations = await page.evaluate(() => document.querySelectorAll('.part.panel .terminal-command-decoration').length);
    log(`shell integration: ${decorations} command decoration(s)`);
    const envDir = path.join(CLAUDE_DIR, 'session-env');
    for (const f of fs.existsSync(envDir) ? fs.readdirSync(envDir, { recursive: true }) : []) {
      const p = path.join(envDir, String(f));
      if (fs.statSync(p).isFile()) log(`session env ${f}: ${fs.readFileSync(p, 'utf8').trim()}`);
    }
    log(`--check: ${path.join(WORK, 'preroll.png')} and preroll.txt (${prompt.length} chars)`);
  } else {
    // hide the panel; the export shows it again
    await page.locator('.part.panel [aria-label^="Hide Panel"]').first().click();
    await sleep(800);
    if (await panelBox(page)) throw new Error('the panel is still visible');
    await lw.evaluate(() => {
      window.PDFViewerApplication.page = 1;
    });
    await runCommand(page, 'Notifications: Clear All Notifications');
    await sleep(1500);
    await installOverlay(page);
    const rec = await startRecording(page);
    await demo(page, lw, rec);
    const frames = await rec.stop();
    recorded = true;
    log(`${frames.length} frames, ${(frames.at(-1).t - frames[0].t).toFixed(1)} s`);
  }
} catch (e) {
  failed = true;
  log('ERROR', e.stack ?? e);
  const page = browser?.contexts().flatMap((c) => c.pages()).find((p) => /workbench/.test(p.url()));
  if (page) {
    await page.screenshot({ path: path.join(WORK, 'error.png') }).catch(() => {});
    const dom = await page
      .evaluate(() => ({
        panel: document.querySelector('.part.panel')?.className,
        terminals: [...document.querySelectorAll('.terminal-wrapper')].map((t) => t.className),
        rows: [...document.querySelectorAll('.xterm-rows > div')].map((d) => d.textContent).filter((s) => s.trim()).slice(-12),
        canvases: document.querySelectorAll('.xterm canvas').length,
      }))
      .catch(() => undefined);
    log('state:', JSON.stringify(dom), `(screenshot: ${path.join(WORK, 'error.png')})`);
  }
} finally {
  await browser?.close().catch(() => {});
  try {
    execFileSync('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'pipe' }); // VS Code, its terminal and Claude Code
  } catch {
    proc.kill();
  }
  restoreClipboard(savedClipboard);
  await sleep(1500);
  // what Claude Code changed and said, for review (kept with --keep); encode() times the fast-forward with it
  const session = fs.existsSync(path.join(CLAUDE_DIR, 'projects'))
    ? fs
        .readdirSync(path.join(CLAUDE_DIR, 'projects'), { recursive: true })
        .find((f) => String(f).endsWith('.jsonl') && String(f).split(/[\\/]/).length === 2) // <project>/<session>.jsonl, not a subagent's
    : undefined;
  if (session) fs.copyFileSync(path.join(CLAUDE_DIR, 'projects', String(session)), path.join(WORK, 'claude-session.jsonl'));
  const shown = recorded && session ? homeShown(path.join(WORK, 'claude-session.jsonl')) : [];
  if (shown.length) {
    log(`FAIL: the take shows your home folder, which holds your username:\n  ${shown.join('\n  ')}`);
    log(`Not encoded. The frames stay in ${WORK}: --encode-only encodes them anyway.`);
    failed = true;
  }
  for (const f of ['make_figure.py', 'paper.tex']) {
    const changed = fs.existsSync(path.join(WS, f)) && fs.readFileSync(path.join(WS, f), 'utf8') !== fs.readFileSync(path.join(FIXTURES, f), 'utf8');
    if (recorded) log(`${f}: ${changed ? 'edited' : 'NOT edited'}`);
  }
  if (!args.has('--keep') && !args.has('--check')) {
    fs.rmSync(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    try {
      fs.rmdirSync(path.dirname(WS)); // only if empty
    } catch {
      // not ours or not empty
    }
  }
}
if (failed) process.exit(1);
if (args.has('--check')) process.exit(0);
if (!args.has('--no-encode')) encode();
if (!args.has('--keep')) fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
