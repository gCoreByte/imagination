'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const shared = require('../public/shared');
const { Store } = require('../lib/store');

function tempStore() {
  return new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'imagination-')));
}

test('applyOps adds, moves, updates and deletes elements', () => {
  let { elements, errors } = shared.applyOps([], [
    { op: 'add', element: { id: 'a', type: 'rect', x: 0, y: 0, w: 10, h: 10 } },
    { op: 'add', element: { id: 'b', type: 'arrow', points: [[0, 0], [5, 5]] } },
  ]);
  assert.deepStrictEqual(errors, []);
  ({ elements, errors } = shared.applyOps(elements, [
    { op: 'move', id: 'a', dx: 5, dy: 1 },
    { op: 'move', id: 'b', dx: 1, dy: 1 },
    { op: 'update', id: 'a', set: { text: 'Hi', label: 'box' } },
  ]));
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(elements[0].x, 5);
  assert.strictEqual(elements[0].text, 'Hi');
  assert.deepStrictEqual(elements[1].points, [[1, 1], [6, 6]]);
  ({ elements, errors } = shared.applyOps(elements, [{ op: 'update', id: 'a', set: { label: null } }, { op: 'delete', id: 'b' }]));
  assert.strictEqual(elements.length, 1);
  assert.strictEqual(elements[0].label, undefined);
});

test('applyOps reports bad ops without throwing', () => {
  const { errors } = shared.applyOps([], [{ op: 'delete', id: 'x' }, { op: 'add', element: { type: 'blob' } }]);
  assert.strictEqual(errors.length, 2);
});

test('applyOps add with index restores stacking order', () => {
  const base = shared.applyOps([], ['a', 'b', 'c'].map((id) => ({ op: 'add', element: { id, type: 'rect' } }))).elements;
  const removed = shared.applyOps(base, [{ op: 'delete', id: 'b' }]).elements;
  const restored = shared.applyOps(removed, [{ op: 'add', element: base[1], index: 1 }]).elements;
  assert.deepStrictEqual(restored.map((e) => e.id), ['a', 'b', 'c']);
});

test('diffElements finds added, removed and changed elements', () => {
  const before = shared.applyOps([], [
    { op: 'add', element: { id: 'a', type: 'rect', x: 0, y: 0 } },
    { op: 'add', element: { id: 'b', type: 'rect', x: 0, y: 0 } },
  ]).elements;
  const after = shared.applyOps(before, [
    { op: 'move', id: 'a', dx: 10, dy: 0 },
    { op: 'delete', id: 'b' },
    { op: 'add', element: { id: 'c', type: 'text', text: 'new' } },
  ]).elements;
  const diff = shared.diffElements(before, after);
  assert.deepStrictEqual(diff.added.map((e) => e.id), ['c']);
  assert.deepStrictEqual(diff.removed.map((e) => e.id), ['b']);
  assert.deepStrictEqual(diff.changed.map((c) => [c.id, c.fields]), [['a', ['x']]]);
  assert.strictEqual(shared.movedGhosts(diff).length, 1);
});

test('renderer escapes user text', () => {
  const r = shared.createRenderer(require('roughjs'));
  const el = shared.normalizeElement({ type: 'text', text: '<script>alert(1)</script>' });
  assert.ok(!r.scene([el]).includes('<script>'));
});

test('versions: commit, agent edits save the user draft first, restore', () => {
  const store = tempStore();
  const { id } = store.create({ title: 'Flow' });
  store.applyDraftOps(id, [{ op: 'add', element: { id: 'u1', type: 'rect' } }]);
  assert.deepStrictEqual(store.commit(id, { message: 'first' }), { n: 1, created: true });
  assert.deepStrictEqual(store.commit(id, {}), { n: 1, created: false });

  store.applyDraftOps(id, [{ op: 'add', element: { id: 'u2', type: 'ellipse' } }]);
  const result = store.editAsAgent(id, [{ op: 'add', element: { type: 'text', text: 'from agent' } }], 'add caption', 'codex');
  assert.strictEqual(result.savedUserDraftAs, 2);
  assert.strictEqual(result.n, 3);
  const added = store.version(id, 3).elements.find((e) => e.type === 'text');
  assert.deepStrictEqual(result.touched, [added.id]);
  assert.strictEqual(store.version(id, 3).author, 'codex');
  assert.strictEqual(store.version(id, 2).elements.length, 2);

  assert.throws(() => store.editAsAgent(id, [{ op: 'delete', id: 'nope' }], 'x'), /No changes made/);
  assert.strictEqual(store.meta(id).head, 3);

  store.restore(id, 1, 'you');
  assert.strictEqual(store.meta(id).head, 4);
  assert.deepStrictEqual(store.draft(id).elements.map((e) => e.id), ['u1']);
});

test('comments follow their element and support replies', () => {
  const store = tempStore();
  const { id } = store.create({ title: 'Screen', elements: [{ id: 'btn', type: 'rect', x: 10, y: 10, w: 50, h: 20 }] });
  const c = store.addComment(id, { body: 'Too small', elementId: 'btn', kind: 'issue', author: 'claude' });
  assert.deepStrictEqual([c.x, c.y, c.author, c.kind, c.status], [60, 10, 'claude', 'issue', 'open']);
  assert.match(c.id, /^[0-9a-f]{4}$/);
  store.applyDraftOps(id, [{ op: 'move', id: 'btn', dx: 100, dy: 0 }]);
  const placed = store.full(id).comments[0];
  assert.deepStrictEqual([placed.x, placed.y], [160, 10]);
  store.replyComment(id, '1', { body: 'Fixed', author: 'you', resolve: true });
  const saved = store.comments(id).items[0];
  assert.strictEqual(saved.status, 'resolved');
  assert.deepStrictEqual(saved.replies.map((r) => [r.author, r.body]), [['reviewer', 'Fixed']]);
  assert.throws(() => store.addComment(id, { body: 'where?' }), /element_id or x and y/);
});

test('reviewer comments have no kind, like redline', () => {
  const store = tempStore();
  const { id } = store.create({ title: 'Screen' });
  const c = store.addComment(id, { body: 'Make this a modal', x: 1, y: 2, author: 'reviewer', kind: 'issue' });
  assert.strictEqual(c.author, 'reviewer');
  assert.strictEqual(c.kind, undefined);
});

test('resolved comments flag later changes, reopened comments are marked', () => {
  const store = tempStore();
  const { id } = store.create({ title: 'Screen', elements: [{ id: 'btn', type: 'rect', x: 0, y: 0, w: 50, h: 20 }] });
  const c = store.addComment(id, { body: 'Label it', elementId: 'btn', author: 'reviewer' });
  store.setStatus(id, c.id, 'resolved', 'claude');
  assert.strictEqual(store.full(id).comments[0].changedSinceResolved, false);
  store.applyDraftOps(id, [{ op: 'update', id: 'btn', set: { text: 'Buy' } }]);
  assert.strictEqual(store.full(id).comments[0].changedSinceResolved, true);
  store.setStatus(id, c.id, 'open', 'reviewer');
  const reopened = store.full(id).comments[0];
  assert.strictEqual(reopened.reopenedBy, 'reviewer');
  store.applyDraftOps(id, [{ op: 'delete', id: 'btn' }]);
  assert.strictEqual(store.full(id).comments[0].outdated, true);
});

test('old-style comments are upgraded on read', () => {
  const store = tempStore();
  const { id } = store.create({ title: 'Old' });
  fs.writeFileSync(path.join(store.dir(id), 'comments.json'), JSON.stringify({ next: 2, items: [{ id: 'abcd', n: 1, author: 'you', kind: 'note', text: 'Hi', resolved: true, x: 0, y: 0, createdAt: '2026-01-01T00:00:00.000Z', replies: [{ author: 'claude', text: 'Ok', createdAt: '2026-01-01T00:00:00.000Z' }] }] }));
  const [c] = store.comments(id).items;
  assert.deepStrictEqual([c.author, c.kind, c.body, c.status, c.replies[0].body], ['reviewer', undefined, 'Hi', 'resolved', 'Ok']);
});

test('sketches remember where they came from', () => {
  const store = tempStore();
  const meta = store.create({ title: 'From review', source: { app: 'redline', repo: 'shop', file: 'app/x.rb', line: 4, junk: { a: 1 } } });
  assert.deepStrictEqual(meta.source, { app: 'redline', repo: 'shop', file: 'app/x.rb', line: 4 });
});

test('resolve finds sketches by id or title', () => {
  const store = tempStore();
  const { id } = store.create({ title: 'Checkout' });
  assert.strictEqual(store.resolve('checkout'), id);
  assert.strictEqual(store.resolve(id), id);
  assert.throws(() => store.resolve('missing'), /No sketch/);
});

test('agent names come from the environment or the MCP client', () => {
  const { agentFromClient } = require('../lib/mcp');
  assert.strictEqual(agentFromClient({ name: 'claude-code' }, {}), 'claude');
  assert.strictEqual(agentFromClient({ name: 'codex-mcp-client' }, {}), 'codex');
  assert.strictEqual(agentFromClient({ name: 'my-llm' }, {}), 'my-llm');
  assert.strictEqual(agentFromClient(undefined, {}), 'agent');
  assert.strictEqual(agentFromClient({ name: 'claude-code' }, { REDLINE_AGENT: 'qwen' }), 'qwen');
  assert.strictEqual(agentFromClient({ name: 'reviewer' }, {}), 'agent');
});

test('typography, fill/stroke styles, roughness, radius and opacity normalize, render and diff', () => {
  const { sketchPng } = require('../lib/render');
  const r = shared.createRenderer(require('roughjs'));
  const t = shared.normalizeElement({ id: 't1', type: 'text', x: 10, y: 10, text: 'const x = 1', fontFamily: 'mono', fontSize: 28, textAlign: 'center', opacity: 0.7 });
  assert.deepStrictEqual([t.fontFamily, t.fontSize, t.textAlign, t.opacity], ['mono', 28, 'center', 0.7]);
  const box = shared.normalizeElement({ id: 'b1', type: 'rect', x: 0, y: 0, w: 120, h: 60, color: '#1971c2', fill: '#dbe4ff', fillStyle: 'solid', strokeStyle: 'dashed', roughness: 0, radius: 12, text: 'Save', fontFamily: 'sans' });
  assert.deepStrictEqual([box.fill, box.fillStyle, box.strokeStyle, box.roughness, box.radius, box.fontFamily], ['#dbe4ff', 'solid', 'dashed', 0, 12, 'sans']);
  const svg = r.scene([box, t]);
  assert.ok(svg.includes('rx="12"'));
  assert.ok(svg.includes('stroke-dasharray'));
  assert.ok(svg.includes('Menlo'));
  assert.ok(svg.includes('Helvetica Neue'));
  assert.ok(svg.includes('opacity="0.7"'));
  const png = sketchPng([box, t]);
  assert.strictEqual(png.subarray(1, 4).toString(), 'PNG');

  const updated = shared.applyOps([box], [{ op: 'update', id: 'b1', set: { fontFamily: 'serif', radius: 0 } }]).elements;
  const diff = shared.diffElements([box], updated);
  assert.deepStrictEqual(diff.changed[0].fields.sort(), ['fontFamily', 'radius']);
});

test('reorder supports forward, backward, front, back and exact index', () => {
  const base = shared.applyOps([], ['a', 'b', 'c', 'd'].map((id) => ({ op: 'add', element: { id, type: 'rect' } }))).elements;
  const ids = (list) => list.map((e) => e.id);
  const f = shared.applyOps(base, [{ op: 'reorder', id: 'b', to: 'forward' }]).elements;
  assert.deepStrictEqual(ids(f), ['a', 'c', 'b', 'd']);
  const bk = shared.applyOps(f, [{ op: 'reorder', id: 'b', to: 'backward' }]).elements;
  assert.deepStrictEqual(ids(bk), ['a', 'b', 'c', 'd']);
  const front = shared.applyOps(bk, [{ op: 'reorder', id: 'b', to: 'front' }]).elements;
  assert.deepStrictEqual(ids(front), ['a', 'c', 'd', 'b']);
  const restored = shared.applyOps(front, [{ op: 'reorder', id: 'b', index: 1 }]).elements;
  assert.deepStrictEqual(ids(restored), ['a', 'b', 'c', 'd']);
});

test('layers: add, update, reorder, delete, render visibility and opacity', () => {
  const store = tempStore();
  const { id } = store.create({ title: 'Layered' });
  assert.strictEqual(store.draft(id).layers.length, 1);
  assert.strictEqual(store.draft(id).layers[0].id, 'default');

  const res = store.applyDraftOps(id, [
    { op: 'add_layer', layer: { id: 'l2', name: 'Modal', opacity: 0.8 } },
    { op: 'add', element: { id: 'base', type: 'rect', x: 0, y: 0, w: 100, h: 100 } },
    { op: 'add', element: { id: 'dialog', type: 'rect', x: 20, y: 20, w: 60, h: 60, layerId: 'l2' } },
  ]);
  assert.deepStrictEqual(res.errors, []);
  let draft = store.draft(id);
  assert.deepStrictEqual(draft.layers.map((l) => l.id), ['default', 'l2']);

  const r = shared.createRenderer(require('roughjs'));
  const svgAll = r.scene(draft.elements, { layers: draft.layers });
  assert.ok(svgAll.includes('data-layer="default"'));
  assert.ok(svgAll.includes('data-layer="l2" opacity="0.8"'));

  // Hide l2 -> omitted from rendered scene and visible elements
  store.applyDraftOps(id, [{ op: 'update_layer', id: 'l2', set: { visible: false } }]);
  draft = store.draft(id);
  const svgHidden = r.scene(draft.elements, { layers: draft.layers });
  assert.ok(!svgHidden.includes('data-id="dialog"'));
  assert.deepStrictEqual(shared.orderedElements(draft.elements, draft.layers, { onlyVisible: true }).map((e) => e.id), ['base']);

  // Lock default -> omitted from unlocked elements
  store.applyDraftOps(id, [{ op: 'update_layer', id: 'default', set: { locked: true } }]);
  draft = store.draft(id);
  assert.deepStrictEqual(shared.orderedElements(draft.elements, draft.layers, { onlyVisible: true, onlyUnlocked: true }), []);

  // Reorder and commit/restore preserve layers
  store.applyDraftOps(id, [{ op: 'reorder_layer', id: 'l2', to: 'back' }]);
  store.commit(id, { message: 'layered v1' });
  assert.deepStrictEqual(store.version(id, 1).layers.map((l) => l.id), ['l2', 'default']);

  // Deleting a layer moves its elements to the remaining layer by default
  store.applyDraftOps(id, [{ op: 'delete_layer', id: 'l2' }]);
  draft = store.draft(id);
  assert.strictEqual(draft.layers.length, 1);
  assert.strictEqual(draft.elements.length, 2);
  assert.strictEqual(draft.elements.find((e) => e.id === 'dialog').layerId, undefined);

  // Cannot delete the last layer
  const errRes = store.applyDraftOps(id, [{ op: 'delete_layer', id: 'default' }]);
  assert.strictEqual(errRes.errors.length, 1);
});

test('diamond, frame, connectors, arrowheads and duplicate sketch work', () => {
  const { sketchPng } = require('../lib/render');
  const r = shared.createRenderer(require('roughjs'));
  const d = shared.normalizeElement({ id: 'd1', type: 'diamond', x: 0, y: 0, w: 100, h: 80, text: 'OK?', fill: '#fff3bf' });
  const f = shared.normalizeElement({ id: 'f1', type: 'frame', x: -20, y: -20, w: 300, h: 200, text: 'Checkout' });
  const a = shared.normalizeElement({ id: 'a1', type: 'arrow', points: [[100, 40], [220, 120]], connector: 'elbow', arrowStart: 'dot', arrowEnd: 'diamond', text: 'yes' });
  const c = shared.normalizeElement({ id: 'c1', type: 'arrow', points: [[10, 10], [180, 90]], connector: 'curved' });
  assert.strictEqual(shared.hitTest(d, 50, 40), true);
  assert.strictEqual(shared.hitTest(f, 10, -30), true); // title tab
  assert.strictEqual(shared.hitTest(f, 120, 80), false); // interior clicks pass through
  const svg = r.scene([f, d, a, c]);
  assert.ok(svg.includes('Checkout'));
  assert.ok(svg.includes('yes'));
  assert.ok(svg.includes('<circle'));
  assert.ok(svg.includes('<polygon'));
  const png = sketchPng([f, d, a, c]);
  assert.strictEqual(png.subarray(1, 4).toString(), 'PNG');

  const store = tempStore();
  const orig = store.create({ title: 'Original', elements: [d, f, a] });
  const copy = store.duplicate(orig.id);
  assert.strictEqual(copy.title, 'Original (copy)');
  assert.strictEqual(store.draft(copy.id).elements.length, 3);
});

test('grouping, locking, bound connectors and image assets work end to end', () => {
  const { sketchPng } = require('../lib/render');
  const store = tempStore();
  const { id } = store.create({
    title: 'Connected',
    elements: [
      { id: 'a', type: 'rect', x: 0, y: 0, w: 100, h: 60, groupId: 'g1' },
      { id: 'b', type: 'rect', x: 200, y: 0, w: 100, h: 60, groupId: 'g1', locked: true },
      { id: 'arr', type: 'arrow', points: [[100, 30], [200, 30]], startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } },
    ],
  });
  let draft = store.draft(id);
  assert.strictEqual(draft.elements.find((e) => e.id === 'b').locked, true);
  assert.strictEqual(draft.elements.find((e) => e.id === 'a').groupId, 'g1');

  // Moving box b automatically updates bound arrow's end point
  store.applyDraftOps(id, [{ op: 'move', id: 'b', dx: 0, dy: 100 }]);
  draft = store.draft(id);
  const arrow = draft.elements.find((e) => e.id === 'arr');
  assert.ok(arrow.points[1][1] > 90, `Expected arrow end y > 90, got ${arrow.points[1][1]}`);

  // Deleting box b clears endBinding without deleting the arrow
  store.applyDraftOps(id, [{ op: 'delete', id: 'b' }]);
  draft = store.draft(id);
  assert.strictEqual(draft.elements.find((e) => e.id === 'arr').endBinding, undefined);

  // Image asset storage, data URI resolution, PNG render and duplication
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const { assetId } = store.saveAsset(id, { dataUrl: `data:image/png;base64,${tinyPng.toString('base64')}` });
  store.applyDraftOps(id, [{ op: 'add', element: { id: 'img1', type: 'image', assetId, x: 10, y: 10, w: 100, h: 80 } }]);
  const d = store.draft(id);
  const rendered = sketchPng(d.elements, [], d.layers, (a) => store.resolveAssetDataUri(id, a));
  assert.strictEqual(rendered.subarray(1, 4).toString(), 'PNG');

  const dup = store.duplicate(id);
  assert.strictEqual(store.readAsset(dup.id, assetId).mimeType, 'image/png');
});
