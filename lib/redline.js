'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const REDLINE_BIN = path.join(path.dirname(require.resolve('redline/package.json')), 'bin', 'redline');

function hubFile() {
  const home = process.env.REDLINE_HOME || path.join(os.homedir(), '.redline');
  return path.join(home, 'hub.json');
}

function unavailable(message) {
  return Object.assign(new Error(message), { status: 422 });
}

async function readHub() {
  try {
    const hub = JSON.parse(fs.readFileSync(hubFile(), 'utf8'));
    const res = await fetch(new URL('api/ping', hub.url), { signal: AbortSignal.timeout(1000) });
    const ping = await res.json();
    return ping.redline ? hub : null;
  } catch {
    return null;
  }
}

async function hub() {
  let found = await readHub();
  if (found) return found;
  await new Promise((resolve) => {
    execFile(process.execPath, [REDLINE_BIN, 'start'], { timeout: 15000 }, () => resolve());
  });
  found = await readHub();
  if (!found) throw unavailable('redline isn\'t running. Start it with `redline start`.');
  return found;
}

async function call(method, url, body) {
  const h = await hub();
  const res = await fetch(new URL(url.replace(/^\//, ''), h.url), {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Redline-Token': h.token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `redline answered ${res.status}`), { status: res.status === 409 ? 409 : 422 });
  return { data, hubUrl: h.url };
}

async function repos() {
  const { data } = await call('GET', '/api/hub/repos');
  return data.repos.map((r) => ({ id: r.id, name: r.name, path: r.path, rel: r.rel, branch: r.branch, changed: r.changed, open: r.open }));
}

async function build({ repoPath, sketchId, instructions, permissionMode }) {
  if (typeof repoPath !== 'string' || !repoPath.trim()) throw unavailable('Pick a repository');
  const { data: opened, hubUrl } = await call('POST', '/api/hub/open', { path: repoPath.trim() });
  await call('POST', `${opened.url}api/claude/start`, { kind: 'sketch', sketchId, instructions, permissionMode });
  return { url: `${new URL(opened.url, hubUrl).toString()}#claude` };
}

module.exports = { repos, build };
