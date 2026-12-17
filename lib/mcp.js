'use strict';

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const shared = require('../public/shared');
const { sketchPng, diffPng } = require('./render');
const { COMMENT_KINDS, annotate, agentName } = require('./store');

function agentFromClient(info, env = process.env) {
  if (env.IMAGINATION_AGENT || env.REDLINE_AGENT) return agentName(env.IMAGINATION_AGENT || env.REDLINE_AGENT);
  const name = String((info && info.name) || '').toLowerCase();
  for (const known of ['claude', 'codex', 'gemini', 'cursor']) if (name.includes(known)) return known;
  return agentName(name || 'agent');
}

const INSTRUCTIONS = `imagination holds rough sketches the user draws in their browser to show what they're imagining: screens, layouts, diagrams, flows.

- Start with list_sketches, then read_sketch. It returns the elements as JSON and a picture of the sketch. Look at the picture to understand intent; use the JSON for exact ids and coordinates.
- Coordinates are canvas pixels: x grows to the right, y grows downward. Boxes (rect, ellipse, text) use x, y for the top-left corner; line, arrow and freehand use points [[x, y], ...].
- Sketches are deliberately rough. Treat wobbly lines as intended straight lines and read freehand scribbles as best you can; labels and text carry the user's meaning.
- edit_sketch saves your change as a new version, so the user can compare it with theirs. Keep the rough style: add rect/ellipse/arrow/text elements with a "label" saying what each one is. Only change what you were asked to change.
- Use add_comment for review feedback (issue, suggestion, question or nit) instead of editing, unless the user asked you to change the sketch. Pin each comment to the element it's about.
- Comments by "reviewer" are the user's requests. When you handle one, resolve it with resolve_comment, or reply_comment with resolve: true to say what you did. If you disagree or need a decision, reply without resolving. A comment marked "reopened" was resolved before: read the latest reply. One marked "changedSinceResolved" points at an element that changed after it was resolved, so check the fix is still there.
- A sketch's "source" says where it came from, for example a redline code review comment in a repository.
- Always give the user the sketch URL so they can open it.`;

const pointSchema = z.array(z.number()).min(2).max(2);

const elementSchema = z.object({
  id: z.string().optional().describe('Leave out to get a generated id'),
  type: z.enum(shared.TYPES),
  x: z.number().optional().describe('Left edge (rect, ellipse, diamond, frame, text)'),
  y: z.number().optional().describe('Top edge (rect, ellipse, diamond, frame, text)'),
  w: z.number().optional().describe('Width (rect, ellipse, diamond, frame)'),
  h: z.number().optional().describe('Height (rect, ellipse, diamond, frame)'),
  points: z.array(pointSchema).optional().describe('[[x, y], ...] for line, arrow (head at the last point) and freehand'),
  text: z.string().optional().describe('Text for text, caption for rect/ellipse/diamond, title for frame, or midpoint label for line/arrow. Use \\n for line breaks.'),
  fontSize: z.number().optional().describe('Font size in px (6-200). Default 20 for text, 16 for captions, 14 for frames/arrows'),
  fontFamily: z.enum(shared.FONT_NAMES).optional().describe('Font family: hand (default), sans, mono, or serif'),
  textAlign: z.enum(shared.TEXT_ALIGNS).optional().describe('Text alignment: left, center, or right'),
  color: z.string().optional().describe('Hex stroke/text color, default #1e1e1e'),
  fill: z.string().optional().describe('Hex fill color for rect/ellipse/diamond/frame'),
  fillStyle: z.enum(shared.FILL_STYLES).optional().describe('Fill pattern: hachure (default), solid, cross-hatch, or dots'),
  strokeWidth: z.number().optional(),
  strokeStyle: z.enum(shared.STROKE_STYLES).optional().describe('Stroke pattern: solid (default), dashed, or dotted'),
  connector: z.enum(shared.CONNECTOR_STYLES).optional().describe('For line/arrow: straight (default), elbow, or curved'),
  arrowStart: z.enum(shared.ARROW_HEADS).optional().describe('Start marker for line/arrow: none (default), arrow, dot, or diamond'),
  arrowEnd: z.enum(shared.ARROW_HEADS).optional().describe('End marker for line/arrow: none, arrow, dot, or diamond'),
  startBinding: z.object({ elementId: z.string() }).optional().describe('Attach connector start to a shape id so it follows moves/resizes'),
  endBinding: z.object({ elementId: z.string() }).optional().describe('Attach connector end to a shape id so it follows moves/resizes'),
  assetId: z.string().optional().describe('Asset filename for an image element'),
  opacity: z.number().optional().describe('Opacity from 0.05 to 1 (default 1)'),
  roughness: z.number().optional().describe('Roughness 0 (clean) to 3 (sketchy), default 1.1'),
  radius: z.number().optional().describe('Corner radius in px for rect/frame (0-80)'),
  layerId: z.string().optional().describe('Layer id (defaults to the first layer)'),
  groupId: z.string().optional().describe('Group id shared by grouped elements'),
  locked: z.boolean().optional().describe('Prevent accidental editing in the UI'),
  label: z.string().optional().describe('What this element represents, e.g. "login button". Not drawn.'),
}).passthrough();

const layerSchema = z.object({
  id: z.string().optional().describe('Leave out to get a generated id'),
  name: z.string().describe('Layer name, e.g. "Base Screen", "Modal Overlay", "Annotations"'),
  visible: z.boolean().optional(),
  locked: z.boolean().optional(),
  opacity: z.number().optional().describe('Layer opacity 0.05 to 1'),
});

const opSchema = z.object({
  op: z.enum(['add', 'update', 'move', 'delete', 'reorder', 'add_layer', 'update_layer', 'reorder_layer', 'delete_layer']),
  id: z.string().optional().describe('Element or layer id'),
  element: elementSchema.optional().describe('For add'),
  layer: layerSchema.optional().describe('For add_layer'),
  set: z.record(z.string(), z.any()).optional().describe('For update or update_layer: fields to change. Set a field to null to remove it.'),
  dx: z.number().optional().describe('For move'),
  dy: z.number().optional().describe('For move'),
  to: z.enum(['front', 'back', 'forward', 'backward']).optional().describe('For reorder or reorder_layer'),
  index: z.number().int().optional().describe('For add, reorder, add_layer or reorder_layer: exact stacking index'),
  deleteElements: z.boolean().optional().describe('For delete_layer: delete elements on that layer instead of moving them'),
});

function text(value) {
  return { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) };
}

function image(png) {
  return { type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' };
}

function fail(err) {
  return { isError: true, content: [text(err.message || String(err))] };
}

function guard(fn) {
  return async (args) => {
    try {
      return await fn(args || {});
    } catch (err) {
      return fail(err);
    }
  };
}

function summarizeComment(c) {
  const out = { id: c.id, n: c.n, author: c.author, body: c.body, status: c.status, x: c.x, y: c.y, onVersion: c.version };
  if (c.kind) out.kind = c.kind;
  if (c.elementId) out.elementId = c.elementId;
  if (c.reopenedAt) out.reopened = `by ${c.reopenedBy} after it was resolved; read the latest reply`;
  if (c.outdated) out.outdated = 'the element it was pinned to has been deleted';
  if (c.changedSinceResolved) out.changedSinceResolved = true;
  if (c.replies && c.replies.length) out.replies = c.replies.map((r) => ({ author: r.author, body: r.body }));
  return out;
}

function elementsAt(store, id, version) {
  if (version === undefined || version === null || version === 'draft' || version === 'current') {
    const d = store.draft(id);
    return { label: 'current', elements: d.elements, layers: d.layers };
  }
  const v = store.version(id, version);
  return { label: `v${v.n}`, elements: v.elements, layers: v.layers };
}

function createMcpServer({ store, baseUrl, agent: named = null }) {
  const server = new McpServer({ name: 'imagination', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  const agent = () => (named ? agentName(named) : agentFromClient(server.server.getClientVersion()));
  const urlFor = (id) => `${baseUrl}/s/${id}`;
  const sketchRef = z.string().describe('Sketch id or exact title');

  server.registerTool('list_sketches', {
    title: 'List sketches',
    description: 'List the user\'s sketches, most recently changed first.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, guard(async () => {
    const list = store.list().map((s) => ({
      id: s.id, title: s.title, updatedAt: s.updatedAt, latestVersion: s.head, unsavedChanges: s.dirty,
      elements: s.elementCount, openComments: s.openComments, url: urlFor(s.id),
    }));
    return { content: [text(list.length ? list : 'No sketches yet. Create one with create_sketch, or ask the user to draw one at ' + baseUrl)] };
  }));

  server.registerTool('read_sketch', {
    title: 'Read a sketch',
    description: 'Get a sketch as a picture plus its elements as JSON, with comments and version history. Reads the current state (including the user\'s unsaved drawing) unless you pass a version number.',
    inputSchema: {
      sketch: sketchRef,
      version: z.union([z.number().int(), z.literal('current')]).optional().describe('Version number to read; default is the current state'),
      include_resolved: z.boolean().optional().describe('Include resolved comments (default false)'),
    },
    annotations: { readOnlyHint: true },
  }, guard(async ({ sketch, version, include_resolved }) => {
    const id = store.resolve(sketch);
    const meta = store.meta(id);
    const draft = store.draft(id);
    const { label, elements, layers } = elementsAt(store, id, version);
    const allComments = annotate(store.comments(id).items, elements);
    const comments = allComments.filter((c) => include_resolved || c.status !== 'resolved' || c.changedSinceResolved);
    const summary = {
      id, title: meta.title, url: urlFor(id), source: meta.source, showing: label, latestVersion: meta.head,
      unsavedUserChanges: label === 'current' ? draft.dirty : undefined,
      layers,
      outline: elements.map((e) => `${e.id}: ${shared.describe(e)}`),
      elements: elements.map(({ seed, ...rest }) => rest),
      comments: comments.map(summarizeComment),
      versions: store.versions(id).map((v) => `v${v.n} by ${v.author} at ${v.createdAt}: ${v.message}`),
    };
    return { content: [text(summary), image(sketchPng(elements, comments.filter((c) => c.status !== 'resolved'), layers, (a) => store.resolveAssetDataUri(id, a)))] };
  }));

  server.registerTool('create_sketch', {
    title: 'Create a sketch',
    description: 'Start a new sketch, optionally with elements and layers already drawn. Returns its id and URL.',
    inputSchema: {
      title: z.string().describe('Short title'),
      elements: z.array(elementSchema).optional(),
      layers: z.array(layerSchema).optional(),
    },
  }, guard(async ({ title, elements, layers }) => {
    const meta = store.create({ title, elements, layers, author: agent() });
    return { content: [text({ id: meta.id, title: meta.title, url: urlFor(meta.id), version: meta.head })] };
  }));

  server.registerTool('edit_sketch', {
    title: 'Edit a sketch',
    description: 'Change a sketch with a list of ops, saved together as one new version authored by your agent. If the user has unsaved drawing, it is saved as its own version first, so both stay comparable. All ops must succeed or nothing changes. Returns the new version number and a picture of the result.',
    inputSchema: {
      sketch: sketchRef,
      ops: z.array(opSchema).min(1),
      message: z.string().describe('One line saying what you changed, shown in the version history'),
    },
  }, guard(async ({ sketch, ops, message }) => {
    const id = store.resolve(sketch);
    const result = store.editAsAgent(id, ops, message, agent());
    const d = store.draft(id);
    const comments = annotate(store.comments(id).items.filter((c) => c.status !== 'resolved'), d.elements);
    const info = { version: result.n, changedIds: result.touched, url: urlFor(id) };
    if (result.savedUserDraftAs) info.note = `The user's unsaved drawing was saved first as v${result.savedUserDraftAs}.`;
    return { content: [text(info), image(sketchPng(d.elements, comments, d.layers, (a) => store.resolveAssetDataUri(id, a)))] };
  }));

  server.registerTool('list_versions', {
    title: 'List versions',
    description: 'List a sketch\'s saved versions, oldest first.',
    inputSchema: { sketch: sketchRef },
    annotations: { readOnlyHint: true },
  }, guard(async ({ sketch }) => {
    const id = store.resolve(sketch);
    const draft = store.draft(id);
    return { content: [text({ versions: store.versions(id), unsavedUserChanges: draft.dirty })] };
  }));

  server.registerTool('compare_versions', {
    title: 'Compare versions',
    description: 'Compare two versions of a sketch. Returns what was added, removed and changed, plus an overlay picture: green is added, orange changed, red dashed removed, grey unchanged.',
    inputSchema: {
      sketch: sketchRef,
      from: z.union([z.number().int(), z.literal('current')]).describe('Older version number'),
      to: z.union([z.number().int(), z.literal('current')]).optional().describe('Newer version number, default the current state'),
    },
    annotations: { readOnlyHint: true },
  }, guard(async ({ sketch, from, to }) => {
    const id = store.resolve(sketch);
    const a = elementsAt(store, id, from);
    const b = elementsAt(store, id, to);
    const { diff, png } = diffPng(a.elements, b.elements, b.layers, (asset) => store.resolveAssetDataUri(id, asset));
    const summary = {
      from: a.label,
      to: b.label,
      added: diff.added.map((e) => `${e.id}: ${shared.describe(e)}`),
      removed: diff.removed.map((e) => `${e.id}: ${shared.describe(e)}`),
      changed: diff.changed.map((c) => `${c.id}: ${c.fields.join(', ')} changed. Now ${shared.describe(c.after)}`),
    };
    return { content: [text(summary), image(png)] };
  }));

  server.registerTool('restore_version', {
    title: 'Restore a version',
    description: 'Make an older version the current sketch again, saved as a new version. Nothing is lost.',
    inputSchema: { sketch: sketchRef, version: z.number().int() },
  }, guard(async ({ sketch, version }) => {
    const id = store.resolve(sketch);
    const { n } = store.restore(id, version, agent());
    return { content: [text({ version: n, restoredFrom: version, url: urlFor(id) })] };
  }));

  server.registerTool('add_comment', {
    title: 'Add a review comment',
    description: 'Pin a review comment on the sketch, shown to the user as yours. Pin it to an element with element_id (it follows the element when moved), or to a spot with x and y.',
    inputSchema: {
      sketch: sketchRef,
      text: z.string(),
      kind: z.enum(COMMENT_KINDS).optional().describe('issue (a real problem), suggestion, question or nit. Default issue.'),
      element_id: z.string().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
    },
  }, guard(async ({ sketch, text: body, kind, element_id, x, y }) => {
    const id = store.resolve(sketch);
    const c = store.addComment(id, { body, kind, elementId: element_id, x, y, author: agent() });
    return { content: [text({ comment: summarizeComment(c), url: urlFor(id) })] };
  }));

  server.registerTool('reply_comment', {
    title: 'Reply to a comment',
    description: 'Reply to a comment thread, optionally resolving it.',
    inputSchema: {
      sketch: sketchRef,
      comment: z.string().describe('Comment id, or its pin number such as "3"'),
      text: z.string(),
      resolve: z.boolean().optional(),
    },
  }, guard(async ({ sketch, comment, text: body, resolve }) => {
    const id = store.resolve(sketch);
    const c = store.replyComment(id, comment, { body, author: agent(), resolve });
    return { content: [text({ comment: summarizeComment(c) })] };
  }));

  server.registerTool('resolve_comment', {
    title: 'Resolve a comment',
    description: 'Mark a comment as resolved, or reopen it.',
    inputSchema: {
      sketch: sketchRef,
      comment: z.string().describe('Comment id, or its pin number'),
      reopen: z.boolean().optional(),
    },
  }, guard(async ({ sketch, comment, reopen }) => {
    const id = store.resolve(sketch);
    const c = store.setStatus(id, comment, reopen ? 'open' : 'resolved', agent());
    return { content: [text({ comment: summarizeComment(c) })] };
  }));

  return server;
}

module.exports = { createMcpServer, agentFromClient, INSTRUCTIONS };
