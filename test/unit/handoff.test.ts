import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLatest, buildSkill, emptyLatest, readRule, SKILL_MARKER } from '../../src/handoff';

test('latest.md lists absolute paths and embeds the notes', () => {
  const s = buildLatest({
    createdAt: new Date(2026, 11, 7, 16, 18),
    notes: '/global/cfs/p/paper/.visual-cue/fig5_20261207-161845.md',
    images: ['/global/cfs/p/paper/.visual-cue/fig5_20261207-161845_p1.png', '/global/cfs/p/paper/.visual-cue/fig5_20261207-161845_p2.png'],
    extras: ['/global/cfs/p/paper/.visual-cue/fig5_20261207-161845_p1_d1.png'],
    notesText: '# Visual Cue annotations — fig5.pdf\n\n1. **Box** …\n',
  });
  assert.ok(s.includes(SKILL_MARKER));
  assert.match(s, /^# Latest Visual Cue export \(2026-12-07 16:18\)$/m);
  assert.match(s, /^- Notes file: `\/global\/cfs\/p\/paper\/\.visual-cue\/fig5_20261207-161845\.md`$/m);
  assert.match(s, /^- Annotated images: `[^`]+_p1\.png`, `[^`]+_p2\.png`$/m);
  assert.match(s, /^- Also exported: `[^`]+_d1\.png`$/m);
  assert.ok(s.trimEnd().endsWith('1. **Box** …'));
  assert.ok(emptyLatest().includes('Nothing exported yet'));
});

test('read rules: home-relative, absolute, Windows', () => {
  assert.equal(readRule('/global/homes/z/u/.visual-cue/latest.md', '/global/homes/z/u', false), 'Read(~/.visual-cue/latest.md)');
  assert.equal(readRule('/pscratch/u/cue/latest.md', '/global/homes/z/u', false), 'Read(//pscratch/u/cue/latest.md)');
  assert.equal(readRule('C:\\Users\\Me\\.visual-cue\\latest.md', 'c:\\users\\me', true), 'Read(~/.visual-cue/latest.md)');
  // a sibling folder that only shares a prefix is not "inside home"
  assert.equal(readRule('/home/u2/latest.md', '/home/u', false), 'Read(//home/u2/latest.md)');
});

test('SKILL.md: frontmatter, permissions, latest path, arguments', () => {
  const s = buildSkill('/global/homes/z/u/.visual-cue/latest.md', '/global/homes/z/u', true);
  const m = /^---\n([\s\S]*?)\n---\n/.exec(s);
  assert.ok(m, 'has YAML frontmatter');
  const fm = Object.fromEntries(m[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
  assert.equal(fm.name, 'cue');
  assert.match(fm.description, /latest Visual Cue annotation/);
  assert.equal(fm['argument-hint'], '"[what to change]"'); // quoted: [..] alone would be a YAML list
  assert.equal(fm['allowed-tools'], 'Read(~/.visual-cue/latest.md), Read(//**/.visual-cue/**)');
  assert.ok(s.includes('`/global/homes/z/u/.visual-cue/latest.md`'));
  assert.ok(s.includes(SKILL_MARKER));
  assert.ok(s.trimEnd().endsWith('$ARGUMENTS'));
  // Windows: no POSIX-only absolute rule, forward slashes in the shown path
  const w = buildSkill('C:\\Users\\Me\\.visual-cue\\latest.md', 'C:\\Users\\Me', false);
  assert.match(w, /^allowed-tools: Read\(~\/\.visual-cue\/latest\.md\)$/m);
  assert.ok(w.includes('`C:/Users/Me/.visual-cue/latest.md`'));
});
