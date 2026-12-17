'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/server');

async function withServer(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imagination-'));
  const app = createApp({ root, port: 0 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await fn({ app, base });
  } finally {
    app.server.close();
  }
}

function mcp(base, token, method, params) {
  return fetch(`${base}/mcp?agent=tester`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }).then((r) => r.json());
}

test('API and MCP endpoints require the token', async () => {
  await withServer(async ({ base }) => {
    assert.strictEqual((await fetch(`${base}/api/sketches`)).status, 403);
    assert.strictEqual((await fetch(`${base}/mcp`, { method: 'POST', body: '{}' })).status, 401);
    const status = await new Promise((resolve, reject) => {
      http.get(`${base}/`, { headers: { Host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.strictEqual(status, 403);
  });
});

test('MCP tools: create, read with a picture, edit, compare, comment', async () => {
  await withServer(async ({ app, base }) => {
    const tools = await mcp(base, app.token, 'tools/list', {});
    const names = tools.result.tools.map((t) => t.name);
    for (const name of ['list_sketches', 'read_sketch', 'create_sketch', 'edit_sketch', 'compare_versions', 'add_comment', 'reply_comment', 'resolve_comment', 'restore_version', 'list_versions']) {
      assert.ok(names.includes(name), name);
    }

    const call = (name, args) => mcp(base, app.token, 'tools/call', { name, arguments: args }).then((r) => r.result);
    const created = JSON.parse((await call('create_sketch', { title: 'Home', elements: [{ id: 'hero', type: 'rect', x: 0, y: 0, w: 200, h: 100, label: 'hero' }] })).content[0].text);
    assert.match(created.url, /\/s\//);

    const read = await call('read_sketch', { sketch: 'Home' });
    assert.strictEqual(read.content[1].type, 'image');
    assert.ok(Buffer.from(read.content[1].data, 'base64').subarray(1, 4).toString() === 'PNG');

    const edited = await call('edit_sketch', { sketch: created.id, message: 'Add CTA', ops: [{ op: 'add', element: { type: 'rect', x: 20, y: 120, w: 80, h: 30, text: 'Buy' } }] });
    assert.strictEqual(JSON.parse(edited.content[0].text).version, 2);

    const layered = await call('edit_sketch', {
      sketch: created.id,
      message: 'Add overlay layer',
      ops: [
        { op: 'add_layer', layer: { id: 'overlay', name: 'Overlay' } },
        { op: 'add', element: { id: 'modal', type: 'rect', x: 10, y: 10, w: 100, h: 60, layerId: 'overlay' } },
      ],
    });
    assert.strictEqual(JSON.parse(layered.content[0].text).version, 3);
    const readLayered = JSON.parse((await call('read_sketch', { sketch: created.id })).content[0].text);
    assert.strictEqual(readLayered.layers.length, 2);
    assert.strictEqual(readLayered.layers[1].name, 'Overlay');

    const compared = JSON.parse((await call('compare_versions', { sketch: created.id, from: 1, to: 2 })).content[0].text);
    assert.strictEqual(compared.added.length, 1);

    const comment = JSON.parse((await call('add_comment', { sketch: created.id, text: 'Make it bigger', element_id: 'hero', kind: 'suggestion' })).content[0].text);
    assert.strictEqual(comment.comment.author, 'tester');
    assert.strictEqual(comment.comment.kind, 'suggestion');

    const fromCodex = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${app.token}`, 'X-Imagination-Agent': 'codex' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'reply_comment', arguments: { sketch: created.id, comment: comment.comment.id, text: 'Done' } } }),
    }).then((r) => r.json());
    assert.ok(!fromCodex.result.isError, JSON.stringify(fromCodex));
    const versions = JSON.parse((await call('read_sketch', { sketch: created.id })).content.find((c) => c.type === 'text').text);
    assert.strictEqual(versions.comments.find((c) => c.id === comment.comment.id).replies[0].author, 'codex');

    const resolved = JSON.parse((await call('resolve_comment', { sketch: created.id, comment: comment.comment.id })).content[0].text);
    assert.strictEqual(resolved.comment.status, 'resolved');

    const bad = await call('edit_sketch', { sketch: created.id, message: 'x', ops: [{ op: 'delete', id: 'missing' }] });
    assert.strictEqual(bad.isError, true);
  });
});

test('UI ops endpoint applies drawing and saves versions', async () => {
  await withServer(async ({ app, base }) => {
    const headers = { 'Content-Type': 'application/json', 'X-Imagination-Token': app.token };
    const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers, body: JSON.stringify(body) }).then((r) => r.json());
    const { id } = await post('/api/sketches', { title: 'Doodle' });
    const res = await post(`/api/sketches/${id}/ops`, { ops: [{ op: 'add', element: { type: 'freehand', points: [[0, 0], [5, 5], [9, 2]] } }] });
    assert.deepStrictEqual(res.errors, []);
    assert.deepStrictEqual(await post(`/api/sketches/${id}/versions`, { message: 'first' }), { n: 1, created: true });
    const page = await fetch(`${base}/s/${id}`).then((r) => r.text());
    assert.ok(page.includes(app.token));

    const png = Buffer.from(await fetch(`${base}/api/sketches/${id}/export.png`, { headers }).then((r) => r.arrayBuffer()));
    assert.strictEqual(png.subarray(1, 4).toString(), 'PNG');
    const svg = await fetch(`${base}/api/sketches/${id}/export.svg`, { headers }).then((r) => r.text());
    assert.ok(svg.startsWith('<svg'));
    const dup = await post(`/api/sketches/${id}/duplicate`, {});
    assert.strictEqual(dup.title, 'Doodle (copy)');

    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const { assetId } = await post(`/api/sketches/${id}/assets`, { dataUrl: tinyPng });
    assert.match(assetId, /^img_[0-9a-f]+\.png$/);
    const assetRes = await fetch(`${base}/api/sketches/${id}/assets/${assetId}`, { headers });
    assert.strictEqual(assetRes.status, 200);
    assert.strictEqual(assetRes.headers.get('content-type'), 'image/png');
  });
});

test('UI comments use the redline model and agent routes answer', async () => {
  await withServer(async ({ app, base }) => {
    const headers = { 'Content-Type': 'application/json', 'X-Imagination-Token': app.token };
    const req = (method, url, body) => fetch(`${base}${url}`, { method, headers, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const { body: meta } = await req('POST', '/api/sketches', { title: 'Panel' });
    const { body: c } = await req('POST', `/api/sketches/${meta.id}/comments`, { body: 'Bigger', x: 5, y: 5 });
    assert.strictEqual(c.author, 'reviewer');
    const { body: updated } = await req('PATCH', `/api/sketches/${meta.id}/comments/${c.id}`, { reply: 'Why?', status: 'resolved' });
    assert.deepStrictEqual([updated.status, updated.replies.length], ['resolved', 1]);
    const { body: snap } = await req('GET', `/api/sketches/${meta.id}/agent`);
    assert.strictEqual(snap.status, 'idle');
    assert.ok('agentInfo' in snap);
    const { status } = await req('POST', `/api/sketches/${meta.id}/agent/start`, {});
    assert.strictEqual(status, 422);
    const denied = await fetch(`${base}/api/agent-permission`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());
    assert.strictEqual(denied.behavior, 'deny');
  });
});
