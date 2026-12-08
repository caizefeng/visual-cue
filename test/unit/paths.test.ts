import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isInsidePath, pathKey, relativePath } from '../../src/paths';

test('pathKey normalizes drive letters, case and trailing slashes', () => {
  assert.equal(pathKey('/C:/Users/A/', false), '/c:/Users/A');
  assert.equal(pathKey('/C:/Users/A', true), '/c:/users/a');
  assert.equal(pathKey('/', false), '/');
  assert.equal(pathKey('/home/u/Paper', false), '/home/u/Paper');
});

test('isInsidePath: Windows drive/case differences, POSIX case sensitivity', () => {
  // shell integration reports "C:\..." while VS Code uses "c:/..."
  assert.ok(isInsidePath('/c:/Users/A/proj/.visual-link/x.png', '/C:/Users/A/proj', true));
  assert.ok(isInsidePath('/c:/users/a/PROJ/x.png', '/C:/Users/A/proj/', true));
  assert.ok(!isInsidePath('/c:/Users/A/project2/x.png', '/c:/Users/A/proj', true));
  assert.ok(!isInsidePath('/home/u/Paper/x.png', '/home/u/paper', false));
  assert.ok(isInsidePath('/home/u/paper', '/home/u/paper', false));
  assert.ok(isInsidePath('/x/y', '/', false));
});

test('relativePath keeps the file spelling and handles ../, drives and roots', () => {
  assert.equal(relativePath('/c:/Users/A/proj/.visual-link/X.png', '/C:/users/a/proj', true, false), '.visual-link/X.png');
  assert.equal(relativePath('/home/u/paper/.visual-link/f.md', '/home/u/paper/', false, false), '.visual-link/f.md');
  assert.equal(relativePath('/x/y.png', '/', false, false), 'x/y.png');
  assert.equal(relativePath('/home/u/a/b/x.png', '/home/u/a/c', false, false), undefined);
  assert.equal(relativePath('/home/u/a/b/x.png', '/home/u/a/c', false, true), '../b/x.png');
  assert.equal(relativePath('/home/u/a/B/x.png', '/home/u/a/b/c', false, true), '../../B/x.png');
  assert.equal(relativePath('/d:/data/x.png', '/c:/work', true, true), undefined);
  assert.equal(relativePath('/home/u/paper', '/home/u/paper', false, true), undefined);
  assert.equal(relativePath('/scratch/x.png', '/home/u', false, true), '../../scratch/x.png');
});
