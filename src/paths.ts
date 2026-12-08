// Pure helpers on URI paths ("/c:/Users/x" on Windows, "/home/x" elsewhere).
// No vscode import, so they are unit-tested directly.

/**
 * Comparison key: drive letter lower-cased ("C:" from a shell vs "c:" from
 * VS Code), everything lower-cased when the file system is case-insensitive,
 * no trailing slash. Same length and segment boundaries as `p` (minus a
 * trailing slash), so offsets in the key are offsets in `p`.
 */
export function pathKey(p: string, caseInsensitive: boolean): string {
  let k = p.replace(/^\/([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}:`);
  if (caseInsensitive) k = k.toLowerCase();
  return k.length > 1 && k.endsWith('/') ? k.slice(0, -1) : k;
}

export function isInsidePath(child: string, parent: string, caseInsensitive: boolean): boolean {
  const c = pathKey(child, caseInsensitive);
  const p = pathKey(parent, caseInsensitive);
  return c === p || c.startsWith(p === '/' ? p : p + '/');
}

/**
 * `file` relative to the directory `cwd`, spelled as `file` is spelled.
 * Inside `cwd`: "sub/x.png". Outside: "../sub/x.png" when `allowUp`, else
 * undefined. Undefined on different Windows drives or when `file` is `cwd`.
 */
export function relativePath(file: string, cwd: string, caseInsensitive: boolean, allowUp: boolean): string | undefined {
  if (isInsidePath(file, cwd, caseInsensitive)) {
    const base = pathKey(cwd, caseInsensitive);
    const rel = base === '/' ? file.slice(1) : file.slice(base.length + 1);
    return rel.replace(/\/$/, '') || undefined;
  }
  if (!allowUp) return undefined;
  const a = pathKey(cwd, caseInsensitive).split('/').filter(Boolean);
  const b = pathKey(file, caseInsensitive).split('/').filter(Boolean);
  const orig = file.split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const drive = /^[a-z]:$/;
  if (i === 0 && (drive.test(a[0] ?? '') || drive.test(b[0] ?? ''))) return undefined;
  return [...Array<string>(a.length - i).fill('..'), ...orig.slice(i)].join('/') || undefined;
}
