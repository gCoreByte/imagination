'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { Store, StoreError, home } = require('./store');
const { createMcpServer } = require('./mcp');
const { renderer, sketchPng, thumbnailSvg } = require('./render');
const { createAgent } = require('./agent');
const redline = require('./redline');

const DEFAULT_PORT = 4747;
const MAX_BODY = 12 * 1024 * 1024;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const STATIC = {
  '/app.js': ['app.js', 'text/javascript'],
  '/hub.js': ['hub.js', 'text/javascript'],
  '/common.js': ['common.js', 'text/javascript'],
  '/shared.js': ['shared.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/rough.js': [require.resolve('roughjs/bundled/rough.js'), 'text/javascript'],
};

class HttpError extends Error {

  constructor(status, message) {
    super(message);
    this.status = status;
  }

}

function loadToken(root) {
  const file = path.join(root, 'token');
  try {
    const token = fs.readFileSync(file, 'utf8').trim();
    if (token.length >= 32) return token;
  } catch {
    // Missing token file: create one below.
  }
  const token = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
}

function headers(type) {
  return {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': CSP,
  };
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, headers(type));
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function hostname(value) {
  const m = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(value || '');
  return m ? m[1].toLowerCase() : null;
}

function isLocalHost(hostHeader) {
  return LOCAL_HOSTNAMES.has(hostname(hostHeader));
}

function isLocalOrigin(origin) {
  if (!origin) return true;
  try {
    return LOCAL_HOSTNAMES.has(new URL(origin).hostname.toLowerCase()) || new URL(origin).hostname === '[::1]';
  } catch {
    return false;
  }
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function createApp({ root = home(), port = DEFAULT_PORT, host = '127.0.0.1' } = {}) {
  const store = new Store(root);
  const token = loadToken(root);
  const baseUrl = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
  const streams = new Map();
  let server = null;
  const agent = createAgent({ store, root, port: () => (server && server.address() ? server.address().port : port) });

  store.on('change', (event) => {
    const listeners = streams.get(event.id);
    if (listeners) for (const res of listeners) res.write(`data: ${JSON.stringify(event)}\n\n`);
    const hub = streams.get('*');
    if (hub) for (const res of hub) res.write(`data: ${JSON.stringify(event)}\n\n`);
  });

  function page(res, file) {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8').replace('__IMAGINATION_TOKEN__', token);
    send(res, 200, html, 'text/html; charset=utf-8');
  }

  function openStream(req, res, key) {
    res.writeHead(200, Object.assign(headers('text/event-stream'), { Connection: 'keep-alive' }));
    res.write('retry: 2000\n\n');
    if (!streams.has(key)) streams.set(key, new Set());
    streams.get(key).add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ping);
      streams.get(key).delete(res);
    });
  }

  async function handleMcp(req, res) {
    if (!isLocalOrigin(req.headers.origin)) throw new HttpError(403, 'Origin not allowed');
    if (!safeEqual(req.headers.authorization, `Bearer ${token}`)) throw new HttpError(401, 'Missing or invalid bearer token');
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }));
      return;
    }
    const body = await readBody(req);
    const named = new URL(req.url, 'http://x').searchParams.get('agent') || req.headers['x-imagination-agent'];
    const server = createMcpServer({ store, baseUrl, agent: named || null });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  async function api(req, res, url, parts) {
    const queryToken = url.searchParams.get('token');
    if (!safeEqual(req.headers['x-imagination-token'] || queryToken, token)) throw new HttpError(403, 'Missing or invalid token');
    const method = req.method;
    const [, , resource, id, sub, subId, action] = parts;
    if (resource !== 'sketches' && resource !== 'redline') throw new HttpError(404, 'Not found');
    const body = method === 'GET' || method === 'DELETE' ? {} : (await readBody(req)) || {};

    if (resource === 'redline' && id === 'repos' && method === 'GET') return send(res, 200, { repos: await redline.repos() });
    if (!id) {
      if (method === 'GET') return send(res, 200, store.list());
      if (method === 'POST') return send(res, 201, store.create({ title: body.title, source: body.source, author: 'you' }));
    } else if (id === 'events' && method === 'GET') {
      return openStream(req, res, '*');
    } else if (!sub) {
      if (method === 'GET') return send(res, 200, store.full(id));
      if (method === 'PATCH') return send(res, 200, store.rename(id, body.title));
      if (method === 'DELETE') {
        store.remove(id);
        return send(res, 200, { ok: true });
      }
    } else if (sub === 'events' && method === 'GET') {
      store.meta(id);
      return openStream(req, res, id);
    } else if (sub === 'agent') {
      store.meta(id);
      if (!subId && method === 'GET') return send(res, 200, agent.snapshot(id));
      if (subId === 'start' && method === 'POST') return send(res, 202, agent.start(id, body));
      if (subId === 'stop' && method === 'POST') return send(res, 200, agent.stop(id));
      if (subId === 'permission' && method === 'POST') return send(res, 200, agent.decide(id, body.id, body.decision));
    } else if (sub === 'build' && method === 'POST') {
      store.meta(id);
      return send(res, 200, await redline.build({ repoPath: body.repoPath, sketchId: id, instructions: body.instructions, permissionMode: body.permissionMode }));
    } else if (sub === 'thumbnail' && method === 'GET') {
      const d = store.draft(id);
      return send(res, 200, thumbnailSvg(d.elements, d.layers, (a) => store.resolveAssetDataUri(id, a)), 'image/svg+xml');
    } else if (sub === 'export.png' && method === 'GET') {
      const d = store.draft(id);
      const includeComments = url.searchParams.get('comments') === '1';
      const comments = includeComments ? store.placedComments(id, d.elements).filter((c) => c.status !== 'resolved') : [];
      return send(res, 200, sketchPng(d.elements, comments, d.layers, (a) => store.resolveAssetDataUri(id, a)), 'image/png');
    } else if (sub === 'export.svg' && method === 'GET') {
      const d = store.draft(id);
      const includeComments = url.searchParams.get('comments') === '1';
      const comments = includeComments ? store.placedComments(id, d.elements).filter((c) => c.status !== 'resolved') : [];
      return send(res, 200, renderer.document(d.elements, { layers: d.layers, comments, resolveAsset: (a) => store.resolveAssetDataUri(id, a) }).svg, 'image/svg+xml; charset=utf-8');
    } else if (sub === 'assets') {
      if (!subId && method === 'POST') return send(res, 201, store.saveAsset(id, { dataUrl: body.dataUrl }));
      if (subId && method === 'GET') {
        const asset = store.readAsset(id, subId);
        return send(res, 200, asset.buffer, asset.mimeType);
      }
    } else if (sub === 'duplicate' && method === 'POST') {
      return send(res, 201, store.duplicate(id, { title: body.title }));
    } else if (sub === 'ops' && method === 'POST') {
      return send(res, 200, store.applyDraftOps(id, body.ops, { source: String(body.clientId || '') }));
    } else if (sub === 'versions') {
      if (!subId && method === 'POST') return send(res, 200, store.commit(id, { message: body.message, author: 'you' }));
      if (subId && !action && method === 'GET') return send(res, 200, store.version(id, subId));
      if (subId && action === 'restore' && method === 'POST') return send(res, 200, store.restore(id, subId, 'you'));
    } else if (sub === 'comments') {
      if (!subId && method === 'POST') {
        return send(res, 201, store.addComment(id, { body: body.body, x: body.x, y: body.y, elementId: body.elementId, author: 'reviewer' }));
      }
      if (subId && !action && method === 'PATCH') return send(res, 200, store.updateComment(id, subId, { body: body.body, status: body.status, reply: body.reply, author: 'reviewer' }));
      if (subId && !action && method === 'DELETE') {
        store.deleteComment(id, subId);
        return send(res, 200, { ok: true });
      }
    }
    throw new HttpError(404, 'Not found');
  }

  async function handle(req, res) {
    if (!isLocalHost(req.headers.host)) throw new HttpError(403, 'Use http://127.0.0.1 or http://localhost');
    const url = new URL(req.url, baseUrl);
    const parts = url.pathname.split('/').map((p) => decodeURIComponent(p));
    if (url.pathname === '/health') return send(res, 200, { ok: true, app: 'imagination' });
    if (url.pathname === '/mcp') return handleMcp(req, res);
    if (url.pathname === '/api/agent-permission' && req.method === 'POST') {
      return send(res, 200, await agent.handlePermission(req.headers['x-redline-run'], await readBody(req)));
    }
    if (parts[1] === 'api') return api(req, res, url, parts);
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    if (url.pathname === '/') return page(res, 'hub.html');
    if (parts[1] === 's' && parts[2]) {
      store.meta(parts[2]);
      return page(res, 'sketch.html');
    }
    const asset = STATIC[url.pathname];
    if (asset) {
      const file = path.isAbsolute(asset[0]) ? asset[0] : path.join(PUBLIC_DIR, asset[0]);
      return send(res, 200, fs.readFileSync(file), `${asset[1]}; charset=utf-8`);
    }
    throw new HttpError(404, 'Not found');
  }

  server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError || err instanceof StoreError || Number.isInteger(err.status) ? err.status : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: err.message });
      else res.end();
    });
  });

  server.on('listening', () => agent.setEndpoint(`http://127.0.0.1:${server.address().port}/api/agent-permission`));
  server.on('close', () => agent.stopAll());

  return { server, store, token, baseUrl, port, host, agent };
}

module.exports = { createApp, loadToken, DEFAULT_PORT };
