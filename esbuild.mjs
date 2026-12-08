// Build script: extension host bundle, webview bundle, pdf.js assets, tests.
//   node esbuild.mjs               development build (source maps)
//   node esbuild.mjs --production  minified build used for packaging
//   node esbuild.mjs --watch       rebuild on change
//   node esbuild.mjs --tests       also bundle unit tests into out-test/
import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const tests = process.argv.includes('--tests');

const pdfjsRoot = join('node_modules', 'pdfjs-dist');
const pdfjsOut = join('media', 'pdfjs');

function copyPdfjsAssets() {
  rmSync(pdfjsOut, { recursive: true, force: true });
  mkdirSync(pdfjsOut, { recursive: true });
  cpSync(join(pdfjsRoot, 'build', 'pdf.worker.min.mjs'), join(pdfjsOut, 'pdf.worker.min.mjs'));
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    const src = join(pdfjsRoot, dir);
    if (existsSync(src)) cpSync(src, join(pdfjsOut, dir), { recursive: true });
  }
  cpSync(join(pdfjsRoot, 'LICENSE'), join(pdfjsOut, 'LICENSE'));
}

if (production) {
  // Stale development source maps must not end up in the VSIX.
  for (const f of ['media/webview.js.map', 'media/webview.css.map', 'dist/extension.js.map']) rmSync(f, { force: true });
}

const common = {
  bundle: true,
  minify: production,
  sourcemap: production ? false : 'linked',
  logLevel: 'info',
  legalComments: 'none',
};

const extensionCtx = await esbuild.context({
  ...common,
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
});

const webviewCtx = await esbuild.context({
  ...common,
  entryPoints: { webview: 'webview/src/main.ts' },
  outdir: 'media',
  platform: 'browser',
  format: 'esm',
  target: ['chrome120'],
  loader: { '.css': 'css' },
  // pdf.js references Node modules behind runtime checks; never bundle them.
  external: ['canvas', 'fs', 'http', 'https', 'url', 'path', 'zlib', 'stream', 'module'],
});

const cssCtx = await esbuild.context({
  ...common,
  sourcemap: false,
  entryPoints: { webview: 'webview/src/style.css' },
  outdir: 'media',
});

async function buildTests() {
  const dir = join('test', 'unit');
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir)
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => join(dir, f));
  if (!entries.length) return;
  rmSync('out-test', { recursive: true, force: true });
  await esbuild.build({
    entryPoints: entries,
    outdir: 'out-test',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    sourcemap: 'inline',
    external: ['vscode'],
    logLevel: 'warning',
  });
}

copyPdfjsAssets();
if (watch) {
  await Promise.all([extensionCtx.watch(), webviewCtx.watch(), cssCtx.watch()]);
} else {
  await Promise.all([extensionCtx.rebuild(), webviewCtx.rebuild(), cssCtx.rebuild()]);
  await Promise.all([extensionCtx.dispose(), webviewCtx.dispose(), cssCtx.dispose()]);
  if (tests) await buildTests();
}
