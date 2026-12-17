'use strict';

const fs = require('fs');
const path = require('path');
const { choose, info, AgentRunner, setPermissionEndpoint, handlePermissionRequest } = require('redline/lib/agents/index.js');
const { loadConfig } = require('redline/lib/config.js');

const BIN = path.join(__dirname, '..', 'bin', 'imagination');
const PROMPT = path.join(__dirname, '..', 'prompts', 'sketch-comments.md');
const TOOLS = ['read_sketch', 'edit_sketch', 'add_comment', 'reply_comment', 'resolve_comment', 'list_versions', 'compare_versions']
  .map((tool) => ({ server: 'imagination', tool }));
const NO_LOCAL = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash'];

function wrapAdapter(base) {
  return {
    ...base,
    startMessage: () => `Sending your sketch comments to ${base.product}…`,
    build(task, options) {
      const built = base.build(task, options);
      if (base.id === 'claude') {
        return { ...built, args: [...built.args, '--disallowedTools', NO_LOCAL.join(',')] };
      }
      return built;
    },
  };
}

function sketchHelp(adapter) {
  if (!adapter) return {};
  const name = adapter.name;
  const product = adapter.product;
  if (adapter.id === 'claude') {
    return {
      'sketch-comments': {
        acceptEdits: `${name} reads the sketch and your open comments, changes the drawing, and resolves or replies to each comment. Its edits are saved as versions you can compare. It works only through imagination; anything else needs your approval here.`,
        auto: `${name} reads the sketch and your open comments, changes the drawing, and resolves or replies to each comment. Its edits are saved as versions you can compare. ${product}'s auto mode decides for itself whether to allow each action.`,
      },
      build: {
        acceptEdits: `redline attaches this sketch to the repository's review and ${name} builds what it shows there. Follow the run, answer its questions and review its changes in redline.`,
        auto: `redline attaches this sketch to the repository's review and ${name} builds what it shows there, in auto mode. Follow the run and review its changes in redline.`,
      },
    };
  }
  if (adapter.id === 'codex') {
    return {
      'sketch-comments': {
        sandbox: `${name} reads the sketch and your open comments, changes the drawing, and resolves or replies to each comment. Its edits are saved as versions you can compare. It runs in ${product}'s sandbox and doesn't ask before it acts.`,
      },
      build: {
        sandbox: `redline attaches this sketch to the repository's review and ${name} builds what it shows there in ${product}'s sandbox. Follow the run and review its changes in redline.`,
      },
    };
  }
  return {
    'sketch-comments': {
      default: `${name} reads the sketch and your open comments, changes the drawing, and resolves or replies to each comment. Its edits are saved as versions you can compare.`,
    },
    build: {
      default: `redline attaches this sketch to the repository's review and ${name} builds what it shows there. Follow the run and review its changes in redline.`,
    },
  };
}

function modeNote(adapter, mode) {
  if (adapter.id === 'claude') {
    if (mode === 'auto') return `This run uses ${adapter.product}'s auto mode. Work only through the imagination tools: you have no files to edit and no commands to run.`;
    return 'Work only through the imagination tools: you have no files to edit and no commands to run. Anything else needs the user\'s approval in imagination, and they may say no.';
  }
  return 'Work only through the imagination tools: you have no files to edit and no commands to run.';
}

function createAgent({ store, root, port }) {
  const runners = new Map();
  const runsDir = path.join(root, 'runs');

  function current() {
    const config = loadConfig();
    const adapter = choose(config);
    return { config, adapter };
  }

  function agentMeta() {
    const { config, adapter } = current();
    if (!adapter) return null;
    const base = info(adapter, config);
    return { ...base, help: sketchHelp(adapter) };
  }

  function runnerFor(id, config) {
    if (!runners.has(id)) runners.set(id, new AgentRunner({ root: runsDir, config }));
    else if (config) runners.get(id).config = config;
    return runners.get(id);
  }

  function snapshot(id) {
    const r = runners.get(id);
    const base = r ? r.snapshot() : { status: 'idle', log: [], pending: [] };
    return { ...base, agentInfo: agentMeta() };
  }

  function start(id, body = {}) {
    const { config, adapter } = current();
    if (!adapter) throw Object.assign(new Error('Agent runs are turned off in redline\'s settings.'), { status: 422 });
    const meta = store.meta(id);
    const open = store.comments(id).items.filter((c) => c.status !== 'resolved');
    if (!open.length) throw Object.assign(new Error('There are no open comments to send. Add a comment first.'), { status: 422 });
    const runner = runnerFor(id, config);
    if (runner.snapshot().running) throw Object.assign(new Error(`${adapter.name} is already working on this sketch`), { status: 409 });
    fs.mkdirSync(runsDir, { recursive: true });
    const mode = adapter.resolveMode(body.permissionMode, 'sketch-comments', config);
    const instructions = typeof body.instructions === 'string' && body.instructions.trim() ? `Extra instructions from the user:\n${body.instructions.trim()}` : '';
    const prompt = [
      fs.readFileSync(PROMPT, 'utf8').trim(),
      `The sketch: "${meta.title}" (id \`${id}\`).`,
      modeNote(adapter, mode),
      instructions,
    ].filter(Boolean).join('\n\n');
    const snap = runner.start(wrapAdapter(adapter), {
      kind: 'sketch-comments',
      edits: false,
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
    return { ...snap, agentInfo: agentMeta() };
  }

  function stop(id) {
    const r = runners.get(id);
    const base = r ? r.stop() : { status: 'idle', log: [], pending: [] };
    return { ...base, agentInfo: agentMeta() };
  }

  function decide(id, permissionId, decision) {
    const r = runners.get(id);
    const base = r ? r.decide(String(permissionId), decision) : { status: 'idle', log: [], pending: [] };
    return { ...base, agentInfo: agentMeta() };
  }

  function setEndpoint(url) {
    setPermissionEndpoint(url);
  }

  function stopAll() {
    for (const r of runners.values()) r.stop();
  }

  return { snapshot, start, stop, decide, setEndpoint, stopAll, handlePermission: handlePermissionRequest, agentInfo: agentMeta };
}

module.exports = { createAgent };
