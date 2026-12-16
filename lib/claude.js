'use strict';

const fs = require('fs');
const path = require('path');
const { AgentRunner, setPermissionEndpoint, handlePermissionRequest } = require('redline/lib/agents/runner.js');
const claudeAdapter = require('redline/lib/agents/claude.js');
const { loadConfig } = require('redline/lib/config.js');

const BIN = path.join(__dirname, '..', 'bin', 'imagination');
const PROMPT = path.join(__dirname, '..', 'claude', 'sketch-comments.md');
const TOOLS = ['read_sketch', 'edit_sketch', 'add_comment', 'reply_comment', 'resolve_comment', 'list_versions', 'compare_versions']
  .map((tool) => ({ server: 'imagination', tool }));
const NO_LOCAL = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash'];
const adapter = {
  ...claudeAdapter,
  startMessage: () => 'Sending your sketch comments to Claude Code…',
  build(task, options) {
    const built = claudeAdapter.build(task, options);
    return { ...built, args: [...built.args, '--disallowedTools', NO_LOCAL.join(',')] };
  },
};

function modeNote(mode) {
  if (mode === 'auto') return 'This run uses Claude Code\'s auto mode. Work only through the imagination tools: you have no files to edit and no commands to run.';
  return 'Work only through the imagination tools: you have no files to edit and no commands to run. Anything else needs the user\'s approval in imagination, and they may say no.';
}

function createClaude({ store, root, port }) {
  const config = loadConfig();
  const runners = new Map();
  const runsDir = path.join(root, 'runs');

  function runnerFor(id) {
    if (!runners.has(id)) runners.set(id, new AgentRunner({ root: runsDir, config }));
    return runners.get(id);
  }

  function snapshot(id) {
    const r = runners.get(id);
    return r ? r.snapshot() : { status: 'idle', log: [], pending: [] };
  }

  function start(id, body) {
    const meta = store.meta(id);
    const open = store.comments(id).items.filter((c) => c.status !== 'resolved');
    if (!open.length) throw Object.assign(new Error('There are no open comments to send. Add a comment first.'), { status: 422 });
    const runner = runnerFor(id);
    if (runner.snapshot().running) throw Object.assign(new Error('Claude is already working on this sketch'), { status: 409 });
    fs.mkdirSync(runsDir, { recursive: true });
    const mode = claudeAdapter.resolveMode(body.permissionMode, 'sketch-comments', config);
    const instructions = typeof body.instructions === 'string' && body.instructions.trim() ? `Extra instructions from the user:\n${body.instructions.trim()}` : '';
    const prompt = [
      fs.readFileSync(PROMPT, 'utf8').trim(),
      `The sketch: "${meta.title}" (id \`${id}\`).`,
      modeNote(mode),
      instructions,
    ].filter(Boolean).join('\n\n');
    return runner.start(adapter, {
      kind: 'sketch-comments',
      prompt,
      cwd: runsDir,
      mode,
      mcpTools: TOOLS,
      mcpServers: {
        imagination: {
          command: process.execPath,
          args: [BIN, 'mcp'],
          env: { IMAGINATION_HOME: root, IMAGINATION_PORT: String(typeof port === 'function' ? port() : port) },
        },
      },
    });
  }

  function stop(id) {
    const r = runners.get(id);
    return r ? r.stop() : snapshot(id);
  }

  function decide(id, permissionId, decision) {
    const r = runners.get(id);
    return r ? r.decide(String(permissionId), decision) : snapshot(id);
  }

  function setEndpoint(url) {
    setPermissionEndpoint(url);
  }

  function stopAll() {
    for (const r of runners.values()) r.stop();
  }

  return { snapshot, start, stop, decide, setEndpoint, stopAll, handlePermission: handlePermissionRequest, defaultMode: claudeAdapter.defaultMode(config) };
}

module.exports = { createClaude };
