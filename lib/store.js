'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const shared = require('../public/shared');

const COMMENT_KINDS = ['issue', 'suggestion', 'question', 'nit'];
const ASSET_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const ASSET_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const ASSET_RE = /^[a-z0-9_-]+\.(png|jpe?g|webp|gif)$/i;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const GEOMETRY = shared.ELEMENT_KEYS.filter((k) => k !== 'id' && k !== 'seed');

class StoreError extends Error {

  constructor(status, message) {
    super(message);
    this.status = status;
  }

}

function home() {
  return process.env.IMAGINATION_HOME || path.join(os.homedir(), '.imagination');
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
}

function now() {
  return new Date().toISOString();
}

function cleanText(value, max) {
  const text = String(value == null ? '' : value).trim();
  if (!text) throw new StoreError(400, 'Text is required');
  return text.slice(0, max || 4000);
}

const HUMANS = new Set(['you', 'reviewer']);
const KNOWN_AGENTS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', agent: 'Agent' };

function agentName(name) {
  const clean = String(name || '').replace(/[^\w .@-]/g, '').trim().slice(0, 40);
  return clean && !HUMANS.has(clean.toLowerCase()) ? clean : 'agent';
}

function agentLabel(name) {
  return KNOWN_AGENTS[String(name).toLowerCase()] || name;
}

function isHuman(author) {
  return !author || HUMANS.has(author);
}

function cleanAuthor(author) {
  return isHuman(author) ? 'you' : agentName(author);
}

function commentAuthor(author) {
  return isHuman(author) ? 'reviewer' : agentName(author);
}

function elementSnapshot(el) {
  if (!el) return null;
  const out = {};
  for (const key of GEOMETRY) if (el[key] !== undefined) out[key] = el[key];
  return out;
}

function upgradeComment(c) {
  if (c.body !== undefined && c.status !== undefined) return c;
  const out = Object.assign({}, c);
  out.body = c.body !== undefined ? c.body : c.text;
  out.status = c.status || (c.resolved ? 'resolved' : 'open');
  out.author = commentAuthor(c.author);
  if (out.author === 'reviewer') delete out.kind;
  else if (!COMMENT_KINDS.includes(out.kind)) out.kind = 'issue';
  out.replies = (c.replies || []).map((r) => ({ author: commentAuthor(r.author), body: r.body !== undefined ? r.body : r.text, at: r.at || r.createdAt }));
  out.updatedAt = c.updatedAt || c.createdAt;
  delete out.text;
  delete out.resolved;
  return out;
}

function shortId(existing) {
  const ids = new Set(existing.map((c) => c.id));
  for (;;) {
    const id = crypto.randomBytes(3).toString('hex').slice(0, 4);
    if (!ids.has(id) && !/^\d+$/.test(id)) return id;
  }
}

class Store extends EventEmitter {

  constructor(root) {
    super();
    this.root = root || home();
    this.sketchesDir = path.join(this.root, 'sketches');
    fs.mkdirSync(this.sketchesDir, { recursive: true });
  }

  dir(id) {
    if (typeof id !== 'string' || !/^[a-z0-9-]{4,64}$/.test(id)) throw new StoreError(404, `No sketch "${id}"`);
    const dir = path.join(this.sketchesDir, id);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) throw new StoreError(404, `No sketch "${id}"`);
    return dir;
  }

  meta(id) {
    return readJson(path.join(this.dir(id), 'meta.json'));
  }

  draft(id) {
    const d = readJson(path.join(this.dir(id), 'draft.json'));
    d.layers = shared.normalizeLayers(d.layers);
    return d;
  }

  comments(id) {
    const data = readJson(path.join(this.dir(id), 'comments.json'), { next: 1, items: [] });
    data.items = data.items.map(upgradeComment);
    return data;
  }

  list() {
    return fs.readdirSync(this.sketchesDir)
      .filter((name) => fs.existsSync(path.join(this.sketchesDir, name, 'meta.json')))
      .map((name) => {
        const meta = this.meta(name);
        const draft = this.draft(name);
        const comments = this.comments(name).items;
        return Object.assign({}, meta, {
          dirty: draft.dirty,
          elementCount: draft.elements.length,
          openComments: comments.filter((c) => c.status !== 'resolved').length,
        });
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  resolve(ref) {
    if (typeof ref !== 'string' || !ref.trim()) throw new StoreError(400, 'Name a sketch by id or title');
    const wanted = ref.trim();
    const all = this.list();
    const byId = all.find((s) => s.id === wanted);
    if (byId) return byId.id;
    const byTitle = all.filter((s) => s.title.toLowerCase() === wanted.toLowerCase());
    if (byTitle.length === 1) return byTitle[0].id;
    if (byTitle.length > 1) throw new StoreError(409, `Several sketches are titled "${wanted}". Use the id instead.`);
    throw new StoreError(404, `No sketch with id or title "${wanted}"`);
  }

  create({ title, elements, layers, author, source }) {
    const id = crypto.randomBytes(5).toString('hex');
    const dir = path.join(this.sketchesDir, id);
    const at = now();
    const meta = { id, title: String(title || 'Untitled sketch').trim().slice(0, 120) || 'Untitled sketch', createdAt: at, updatedAt: at, head: 0 };
    const cleanSource = cleanSourceInfo(source);
    if (cleanSource) meta.source = cleanSource;
    const normLayers = shared.normalizeLayers(layers);
    let list = [];
    if (elements && elements.length) {
      const result = shared.applyOps([], elements.map((element) => ({ op: 'add', element })), normLayers);
      if (result.errors.length) throw new StoreError(400, result.errors.map((e) => `#${e.index}: ${e.error}`).join('; '));
      list = result.elements;
    }
    writeJson(path.join(dir, 'draft.json'), { base: 0, rev: 0, dirty: false, elements: list, layers: normLayers });
    writeJson(path.join(dir, 'comments.json'), { next: 1, items: [] });
    writeJson(path.join(dir, 'meta.json'), meta);
    if (list.length) this.commit(id, { message: 'First sketch', author });
    this.emit('change', { id, kind: 'created' });
    return this.meta(id);
  }

  rename(id, title) {
    const meta = this.meta(id);
    meta.title = cleanText(title, 120);
    meta.updatedAt = now();
    writeJson(path.join(this.dir(id), 'meta.json'), meta);
    this.emit('change', { id, kind: 'meta' });
    return meta;
  }

  remove(id) {
    const dir = this.dir(id);
    const trash = path.join(this.root, 'trash', `${id}-${Date.now()}`);
    fs.mkdirSync(path.dirname(trash), { recursive: true });
    fs.renameSync(dir, trash);
    this.emit('change', { id, kind: 'deleted' });
  }

  duplicate(id, { title } = {}) {
    const meta = this.meta(id);
    const draft = this.draft(id);
    const copyTitle = String(title || `${meta.title} (copy)`).trim().slice(0, 120);
    const created = this.create({
      title: copyTitle,
      elements: JSON.parse(JSON.stringify(draft.elements)),
      layers: JSON.parse(JSON.stringify(draft.layers)),
      author: 'you',
    });
    const srcAssets = path.join(this.dir(id), 'assets');
    if (fs.existsSync(srcAssets)) {
      const dstAssets = path.join(this.dir(created.id), 'assets');
      fs.mkdirSync(dstAssets, { recursive: true });
      for (const file of fs.readdirSync(srcAssets)) {
        if (ASSET_RE.test(file)) fs.copyFileSync(path.join(srcAssets, file), path.join(dstAssets, file));
      }
    }
    return created;
  }

  saveAsset(id, { dataUrl, mimeType, buffer } = {}) {
    const dir = this.dir(id);
    let mime = mimeType;
    let buf = buffer;
    if (typeof dataUrl === 'string') {
      const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
      if (!m) throw new StoreError(400, 'Expected a base64 PNG, JPEG, WebP or GIF data URL');
      mime = m[1];
      buf = Buffer.from(m[2], 'base64');
    }
    const ext = ASSET_EXT[mime];
    if (!ext || !Buffer.isBuffer(buf) || !buf.length) throw new StoreError(400, 'Unsupported or empty image');
    if (buf.length > MAX_ASSET_BYTES) throw new StoreError(413, 'Image exceeds 8 MB limit');
    const assetId = `img_${crypto.randomBytes(6).toString('hex')}.${ext}`;
    const assetsDir = path.join(dir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, assetId), buf);
    return { assetId, mimeType: mime, size: buf.length };
  }

  readAsset(id, assetId) {
    if (typeof assetId !== 'string' || !ASSET_RE.test(assetId)) throw new StoreError(404, 'No asset');
    const file = path.join(this.dir(id), 'assets', assetId);
    if (!fs.existsSync(file)) throw new StoreError(404, 'No asset');
    const ext = path.extname(assetId).slice(1).toLowerCase();
    return { buffer: fs.readFileSync(file), mimeType: ASSET_MIME[ext] || 'application/octet-stream' };
  }

  resolveAssetDataUri(id, assetId) {
    try {
      const { buffer, mimeType } = this.readAsset(id, assetId);
      return `data:${mimeType};base64,${buffer.toString('base64')}`;
    } catch {
      return null;
    }
  }

  touch(id) {
    const meta = this.meta(id);
    meta.updatedAt = now();
    writeJson(path.join(this.dir(id), 'meta.json'), meta);
    return meta;
  }

  applyDraftOps(id, ops, { source } = {}) {
    if (!Array.isArray(ops) || !ops.length) throw new StoreError(400, 'Send at least one op');
    const draft = this.draft(id);
    const result = shared.applyOps(draft.elements, ops, draft.layers);
    if (result.touched.length) {
      draft.elements = result.elements;
      draft.layers = result.layers;
      draft.rev += 1;
      draft.dirty = true;
      writeJson(path.join(this.dir(id), 'draft.json'), draft);
      this.touch(id);
      this.emit('change', { id, kind: 'draft', rev: draft.rev, source });
    }
    return { rev: draft.rev, errors: result.errors, touched: result.touched };
  }

  versionFile(id, n) {
    return path.join(this.dir(id), 'versions', `${String(n).padStart(4, '0')}.json`);
  }

  version(id, n) {
    const meta = this.meta(id);
    const wanted = Number(n);
    if (!Number.isInteger(wanted) || wanted < 1 || wanted > meta.head) throw new StoreError(404, `Sketch has no version ${n} (latest is ${meta.head || 'none'})`);
    const v = readJson(this.versionFile(id, wanted));
    v.layers = shared.normalizeLayers(v.layers);
    return v;
  }

  versions(id) {
    const meta = this.meta(id);
    const out = [];
    for (let n = 1; n <= meta.head; n++) {
      const v = readJson(this.versionFile(id, n));
      out.push({ n: v.n, createdAt: v.createdAt, author: v.author, message: v.message, elementCount: v.elements.length });
    }
    return out;
  }

  commit(id, { message, author } = {}) {
    const meta = this.meta(id);
    const draft = this.draft(id);
    if (meta.head && !draft.dirty) return { n: meta.head, created: false };
    const n = meta.head + 1;
    const version = {
      n,
      createdAt: now(),
      author: cleanAuthor(author),
      message: String(message || '').trim().slice(0, 300) || `Version ${n}`,
      elements: draft.elements,
      layers: draft.layers,
    };
    writeJson(this.versionFile(id, n), version);
    meta.head = n;
    meta.updatedAt = version.createdAt;
    writeJson(path.join(this.dir(id), 'meta.json'), meta);
    draft.base = n;
    draft.dirty = false;
    draft.rev += 1;
    writeJson(path.join(this.dir(id), 'draft.json'), draft);
    this.emit('change', { id, kind: 'version', n, rev: draft.rev });
    return { n, created: true };
  }

  editAsAgent(id, input, message, agent = 'agent') {
    const who = agentName(agent);
    const ops = (input || []).map((op) => {
      if (op && op.op === 'add' && op.element && !op.element.id) {
        return Object.assign({}, op, { element: Object.assign({}, op.element, { id: shared.newId(), seed: shared.newSeed() }) });
      }
      if (op && op.op === 'add_layer' && op.layer && !op.layer.id) {
        return Object.assign({}, op, { layer: Object.assign({}, op.layer, { id: shared.newId('l') }) });
      }
      return op;
    });
    const draft = this.draft(id);
    let saved = null;
    if (draft.dirty) saved = this.commit(id, { message: `Your changes, saved before ${agentLabel(who)} edited`, author: 'you' }).n;
    const check = shared.applyOps(draft.elements, ops, draft.layers);
    if (check.errors.length) {
      throw new StoreError(400, 'No changes made. ' + check.errors.map((e) => `Op #${e.index} (${e.op}${e.id ? ' ' + e.id : ''}): ${e.error}`).join('; '));
    }
    this.applyDraftOps(id, ops, { source: who });
    const { n } = this.commit(id, { message: message || `Edited by ${agentLabel(who)}`, author: who });
    return { n, savedUserDraftAs: saved, touched: check.touched };
  }

  restore(id, n, author) {
    const version = this.version(id, n);
    const draft = this.draft(id);
    if (draft.dirty) this.commit(id, { message: 'Your changes, saved before restoring', author: 'you' });
    const fresh = this.draft(id);
    fresh.elements = version.elements;
    fresh.layers = version.layers;
    fresh.dirty = true;
    fresh.rev += 1;
    writeJson(path.join(this.dir(id), 'draft.json'), fresh);
    return this.commit(id, { message: `Restored version ${version.n}`, author });
  }

  writeComments(id, data) {
    writeJson(path.join(this.dir(id), 'comments.json'), data);
    this.touch(id);
    this.emit('change', { id, kind: 'comments' });
  }

  addComment(id, { body, x, y, elementId, kind, author }) {
    const data = this.comments(id);
    const draft = this.draft(id);
    const meta = this.meta(id);
    const who = commentAuthor(author);
    if (kind != null && kind !== '' && !COMMENT_KINDS.includes(kind)) throw new StoreError(400, `Kind must be one of: ${COMMENT_KINDS.join(', ')}`);
    const at = now();
    const comment = {
      id: shortId(data.items),
      n: data.next,
      author: who,
      kind: who === 'reviewer' ? undefined : kind || 'issue',
      body: cleanText(body),
      status: 'open',
      replies: [],
      createdAt: at,
      updatedAt: at,
      version: meta.head,
    };
    const el = elementId ? draft.elements.find((e) => e.id === elementId) : null;
    if (elementId && !el) throw new StoreError(400, `No element with id ${elementId} in the current sketch`);
    const given = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
    if (el) {
      const b = shared.bbox(el);
      const px = given(x) ? Number(x) : b.x + b.w;
      const py = given(y) ? Number(y) : b.y;
      comment.elementId = el.id;
      comment.offset = [Math.round(px - b.x), Math.round(py - b.y)];
      comment.x = Math.round(px);
      comment.y = Math.round(py);
      comment.snapshot = elementSnapshot(el);
    } else {
      if (!given(x) || !given(y)) throw new StoreError(400, 'Give the comment an element_id or x and y coordinates');
      comment.x = Math.round(Number(x));
      comment.y = Math.round(Number(y));
    }
    data.items.push(comment);
    data.next += 1;
    this.writeComments(id, data);
    return comment;
  }

  findComment(data, ref) {
    const wanted = String(ref).replace(/^#/, '');
    const c = data.items.find((item) => item.id === wanted) || data.items.find((item) => String(item.n) === wanted);
    if (!c) throw new StoreError(404, `No comment "${ref}"`);
    return c;
  }

  updateComment(id, ref, { body, status, reply, author }) {
    const data = this.comments(id);
    const c = this.findComment(data, ref);
    const who = commentAuthor(author);
    const at = now();
    if (typeof body === 'string') c.body = cleanText(body);
    if (typeof reply === 'string' && reply.trim()) c.replies.push({ author: who, body: cleanText(reply), at });
    if (status === 'resolved' && c.status !== 'resolved') {
      const el = c.elementId ? this.draft(id).elements.find((e) => e.id === c.elementId) : null;
      c.resolvedSnapshot = elementSnapshot(el);
      delete c.reopenedAt;
      delete c.reopenedBy;
      c.status = 'resolved';
    } else if (status === 'open' && c.status === 'resolved') {
      c.reopenedAt = at;
      c.reopenedBy = who;
      delete c.resolvedSnapshot;
      c.status = 'open';
    }
    c.updatedAt = at;
    this.writeComments(id, data);
    return c;
  }

  replyComment(id, ref, { body, author, resolve }) {
    return this.updateComment(id, ref, { reply: cleanText(body), author, status: resolve ? 'resolved' : undefined });
  }

  setStatus(id, ref, status, author) {
    return this.updateComment(id, ref, { status, author });
  }

  deleteComment(id, ref) {
    const data = this.comments(id);
    const c = this.findComment(data, ref);
    data.items = data.items.filter((item) => item !== c);
    this.writeComments(id, data);
  }

  placedComments(id, elements) {
    return annotate(this.comments(id).items, elements || this.draft(id).elements);
  }

  full(id) {
    const draft = this.draft(id);
    return {
      meta: this.meta(id),
      draft,
      versions: this.versions(id),
      comments: this.placedComments(id, draft.elements),
    };
  }

}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function annotate(items, elements) {
  return shared.placeComments(items, elements).map((c) => {
    const out = Object.assign({}, c);
    const el = c.elementId ? elements.find((e) => e.id === c.elementId) : null;
    if (c.status === 'resolved') {
      out.changedSinceResolved = Boolean(c.elementId && c.resolvedSnapshot && !sameJson(elementSnapshot(el), c.resolvedSnapshot));
    } else {
      out.outdated = Boolean(c.elementId && !el);
    }
    return out;
  });
}

function cleanSourceInfo(source) {
  if (!source || typeof source !== 'object') return null;
  const out = {};
  for (const key of ['app', 'repo', 'root', 'branch', 'file', 'commentId']) {
    if (typeof source[key] === 'string' && source[key].trim()) out[key] = source[key].trim().slice(0, 500);
  }
  if (Number.isInteger(source.line) && source.line > 0) out.line = source.line;
  return Object.keys(out).length ? out : null;
}

module.exports = { Store, StoreError, COMMENT_KINDS, home, annotate, agentName, agentLabel };
