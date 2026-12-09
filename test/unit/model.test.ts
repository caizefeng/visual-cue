import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Annotation, SavedSession } from '../../shared/protocol';
import { DocModel, History } from '../../webview/src/model';

const rect = (id: string, note?: string): Annotation => ({ id, kind: 'rect', x: 10, y: 10, w: 50, h: 40, width: 2, color: '#E53935', ...(note ? { note } : {}) });
const image = (id: string, src: string): Annotation => ({ id, kind: 'image', x: 0, y: 0, w: 10, h: 10, src, color: '#000000' });
const session = (surfaces: Record<string, Annotation[]>, extra: Partial<SavedSession> = {}): SavedSession => ({
  version: 1,
  savedAt: 0,
  instruction: '',
  surfaces: Object.fromEntries(Object.entries(surfaces).map(([k, a]) => [k, { annotations: a }])),
  ...extra,
});
/** "key:id,id" per page, restored pages not opened yet marked "(pending)". */
const layout = (d: DocModel): string[] => {
  const out = [...d.surfaces.values()].map((s) => `${s.key}:${s.annotations.map((a) => a.id).join()}`);
  for (const k of d.pendingKeys()) out.push(`${k}(pending):${d.toSession().surfaces[k].annotations.map((a) => a.id).join()}`);
  return out;
};

test('undo snapshots include restored pages not opened yet', () => {
  const d = new DocModel('pdf');
  d.ensure('p1', 600, 800, 1);
  const empty = d.snapshot();
  d.loadSession(session({ p1: [rect('a1', 'one')], p2: [rect('a2', 'two')] }));
  const restored = d.snapshot();
  assert.deepEqual(layout(d), ['p1:a1', 'p2(pending):a2']);

  // Undoing the restore before page 2 was opened removes its marks too; redo brings them back.
  d.restoreSnapshot(empty);
  assert.deepEqual(layout(d), ['p1:']);
  assert.equal(d.count(), 0);
  d.restoreSnapshot(restored);
  assert.deepEqual(layout(d), ['p1:a1', 'p2(pending):a2']);

  // A box on page 1, then page 2 is opened: undoing the box keeps page 2's marks.
  d.surfaces.get('p1')!.annotations.push(rect(d.newId()));
  d.ensure('p2', 600, 800, 2);
  assert.deepEqual(layout(d), ['p1:a1,a3', 'p2:a2']);
  d.restoreSnapshot(restored);
  assert.deepEqual(layout(d), ['p1:a1', 'p2:a2']);
  // And undoing the restore after opening page 2 empties it.
  d.restoreSnapshot(empty);
  assert.deepEqual(layout(d), ['p1:', 'p2:']);
});

test('numbering counts restored pages not opened yet, in page order', () => {
  const d = new DocModel('pdf');
  d.ensure('p2', 600, 800, 2);
  d.loadSession(session({ p1: [rect('a1', 'x')], p2: [rect('a2', 'y'), rect('a3')], p3: [rect('a4', 'z')] }));
  assert.deepEqual([...d.numbering()], [['a1', 1], ['a2', 2], ['a4', 3]]);
  assert.deepEqual([...d.numbering('p2')], [['a2', 1]]);
});

test('restoring joins the marks already made: new ids and image keys where taken, typed text kept', () => {
  const d = new DocModel('image');
  const s = d.ensure('main', 100, 100);
  d.instruction = 'mine';
  const img = d.addImage('data:mine');
  s.annotations.push(rect(d.newId()), image(d.newId(), img));
  const saved = session({ main: [rect('a1', 'old'), image('a2', 'img:1')] }, { instruction: 'old', exportLabel: 'round2', images: { 'img:1': 'data:old' } });
  d.loadSession(saved);

  const all = d.surfaces.get('main')!.annotations;
  assert.deepEqual(
    all.map((a) => a.id),
    ['a1', 'a2', 'a3', 'a4'],
  );
  assert.equal(all[2].note, 'old');
  const [mineImg, oldImg] = [all[1], all[3]] as Extract<Annotation, { kind: 'image' }>[];
  assert.equal(d.images.get(mineImg.src), 'data:mine');
  assert.notEqual(oldImg.src, mineImg.src);
  assert.equal(d.images.get(oldImg.src), 'data:old');
  assert.equal(d.instruction, 'mine');
  assert.equal(d.label, 'round2');
  // The saved session itself is left as it was.
  assert.equal(saved.surfaces.main.annotations[0].id, 'a1');
  // New marks get ids past every one in use.
  assert.equal(d.newId(), 'a5');
});

test('restoring into an empty document keeps the saved ids', () => {
  const d = new DocModel('pdf');
  d.ensure('p1', 600, 800, 1);
  d.loadSession(session({ p1: [rect('a7', 'x')], p4: [rect('ab')] }));
  assert.deepEqual(layout(d), ['p1:a7', 'p4(pending):ab']);
  assert.equal(d.newId(), 'ac');
});

test('history: a burst of one repeated action is one step', () => {
  const h = new History();
  h.push('s0', 'nudge:a1');
  h.push('s1', 'nudge:a1');
  h.push('s2', 'nudge:a1');
  assert.equal(h.undo('now'), 's0');
  assert.equal(h.canUndo, false);
  assert.equal(h.redo('s0'), 'now');

  // Another mark, or an action without a key, starts a new step; so does an undo in between.
  const k = new History();
  k.push('s0', 'nudge:a1');
  k.push('s1', 'nudge:a2');
  k.push('s2');
  k.push('s3');
  k.push('s4', 'nudge:a2');
  assert.deepEqual([k.undo('now'), k.undo('s4'), k.undo('s3'), k.undo('s2'), k.undo('s1')], ['s4', 's3', 's2', 's1', 's0']);
  const u = new History();
  u.push('s0', 'nudge:a1');
  u.undo('s1');
  u.push('s0b', 'nudge:a1');
  assert.equal(u.undo('now'), 's0b');
});
