(function () {
  'use strict';

  const S = window.ImaginationShared;
  const { api, events, h, timeAgo, toast } = window.Common;
  const renderer = S.createRenderer(window.rough);
  const sketchId = decodeURIComponent(location.pathname.split('/')[2]);
  const base = `/api/sketches/${sketchId}`;
  const clientId = Math.random().toString(36).slice(2);

  const STROKE_COLORS = [
    '#1e1e1e', '#495057', '#868e96', '#e03131', '#e64980', '#9c36b5', '#4f46e5',
    '#1971c2', '#0c8599', '#2f9e44', '#66a80f', '#f08c00', '#d9480f', '#8d5524',
  ];
  const FILL_COLORS = [
    '#f1f3f5', '#ffe3e3', '#ffdeeb', '#f3d9fa', '#dbe4ff',
    '#d0ebff', '#c3fae8', '#d3f9d8', '#fff3bf', '#ffe8cc',
  ];
  const WIDTHS = [[1.5, 'Thin'], [2.5, 'Med'], [4.5, 'Bold'], [7, 'Heavy']];
  const FONT_LABELS = { hand: 'Hand', sans: 'Sans', mono: 'Mono', serif: 'Serif' };
  const FONT_SIZES = [12, 16, 20, 28, 40];
  const ROUGHNESS_PRESETS = [[0, 'Clean'], [1.1, 'Rough'], [2.2, 'Sketchy']];
  const RADIUS_PRESETS = [[0, 'Sharp'], [10, 'Round'], [24, 'Pill']];
  const KIND_LABELS = { issue: 'Issue', suggestion: 'Suggestion', question: 'Question', nit: 'Nit' };
  const isResolved = (c) => c.status === 'resolved';
  const SHORTCUTS = { v: 'select', p: 'pen', m: 'highlighter', r: 'rect', o: 'ellipse', d: 'diamond', k: 'frame', a: 'arrow', l: 'line', t: 'text', e: 'eraser', c: 'comment', h: 'hand' };
  const TEXT_CAPABLE = new Set(['text', 'rect', 'ellipse', 'diamond', 'frame', 'line', 'arrow']);
  const RESIZABLE_BOX = new Set(['rect', 'ellipse', 'diamond', 'frame', 'image']);
  const BINDABLE_BOX = new Set(['rect', 'ellipse', 'diamond', 'frame', 'image']);
  const resolveAsset = (assetId) => (assetId ? `${base}/assets/${encodeURIComponent(assetId)}?token=${encodeURIComponent(window.Common.token)}` : null);

  const $ = (id) => document.getElementById(id);
  const svg = $('canvas');
  const svgB = $('canvas-b');
  const stage = $('stage');
  const layers = { content: $('layer-content'), overlay: $('layer-overlay'), pins: $('layer-pins'), contentB: $('layer-content-b') };

  const state = {
    meta: null,
    elements: [],
    layers: S.defaultLayers(),
    activeLayerId: S.DEFAULT_LAYER_ID,
    dirty: false,
    versions: [],
    comments: [],
    mode: 'edit',
    viewVersion: null,
    compare: null,
    tool: 'pen',
    color: STROKE_COLORS[0],
    fill: null,
    fillStyle: 'hachure',
    width: 2.5,
    strokeStyle: 'solid',
    opacity: 1,
    roughness: 1.1,
    radius: 0,
    connector: 'straight',
    arrowStart: 'none',
    arrowEnd: 'arrow',
    fontFamily: S.DEFAULT_FONT,
    fontSize: 20,
    textAlign: 'left',
    recentColors: [],
    inspectorOpen: true,
    snapGrid: false,
    selection: new Set(),
    view: { x: -100, y: -100, zoom: 1 },
    showResolved: false,
    activeComment: null,
  };
  let gesture = null;
  let spaceHeld = false;
  let undoStack = [];
  let redoStack = [];
  let syncChain = Promise.resolve();
  let refreshWanted = false;
  let commentDraft = null;
  let textEdit = null;
  let lastVersionSeen = 0;

  // ---------- server sync ----------

  function queue(task) {
    syncChain = syncChain.then(task).catch((err) => toast(err.message));
    return syncChain;
  }

  function ensureActiveLayer() {
    if (!state.layers.some((l) => l.id === state.activeLayerId)) {
      const open = state.layers.find((l) => l.visible && !l.locked);
      state.activeLayerId = (open || state.layers[0]).id;
    }
  }

  function activeDrawableLayer() {
    ensureActiveLayer();
    const cur = state.layers.find((l) => l.id === state.activeLayerId);
    if (cur && cur.visible && !cur.locked) return cur;
    const alt = state.layers.find((l) => l.visible && !l.locked);
    if (alt) {
      state.activeLayerId = alt.id;
      return alt;
    }
    return null;
  }

  function editableElements() {
    return S.orderedElements(state.elements, state.layers, { onlyVisible: true, onlyUnlocked: true });
  }

  function visibleElements(list, layerList) {
    return S.orderedElements(list || state.elements, layerList || state.layers, { onlyVisible: true });
  }

  function applyLocal(ops) {
    const result = S.applyOps(state.elements, ops, state.layers);
    state.elements = result.elements;
    state.layers = result.layers;
    ensureActiveLayer();
    const editableIds = new Set(editableElements().map((e) => e.id));
    for (const id of [...state.selection]) if (!editableIds.has(id)) state.selection.delete(id);
    state.dirty = true;
    return result;
  }

  function commit(ops, inverse) {
    if (!ops.length) return;
    applyLocal(ops);
    undoStack.push({ ops, inverse });
    if (undoStack.length > 200) undoStack.shift();
    redoStack = [];
    send(ops);
    renderChrome();
    render();
  }

  function send(ops) {
    queue(() => api('POST', `${base}/ops`, { ops, clientId }));
  }

  function undo() {
    const entry = undoStack.pop();
    if (!entry) return;
    applyLocal(entry.inverse);
    send(entry.inverse);
    redoStack.push(entry);
    renderChrome();
    render();
  }

  function redo() {
    const entry = redoStack.pop();
    if (!entry) return;
    applyLocal(entry.ops);
    send(entry.ops);
    undoStack.push(entry);
    renderChrome();
    render();
  }

  function refresh() {
    if (gesture) {
      refreshWanted = true;
      return Promise.resolve();
    }
    return queue(async () => {
      const data = await api('GET', base);
      state.meta = data.meta;
      state.elements = data.draft.elements;
      state.layers = S.normalizeLayers(data.draft.layers);
      ensureActiveLayer();
      state.dirty = data.draft.dirty;
      state.versions = data.versions;
      state.comments = data.comments;
      const editableIds = new Set(editableElements().map((e) => e.id));
      for (const id of [...state.selection]) if (!editableIds.has(id)) state.selection.delete(id);
      announceNewVersions();
      renderChrome();
      render();
      if (state.agent) renderAgent();
    });
  }

  function announceNewVersions() {
    const latest = state.versions[state.versions.length - 1];
    if (latest && lastVersionSeen && latest.n > lastVersionSeen && isAgent(latest.author)) {
      toast(`${who(latest.author)} saved v${latest.n}: ${latest.message}`, [['Compare with previous', () => openCompare(Math.max(1, latest.n - 1), latest.n)]]);
    }
    lastVersionSeen = latest ? latest.n : 0;
  }

  // ---------- element ops helpers ----------

  function inverseOf(op) {
    const index = state.elements.findIndex((e) => e.id === op.id);
    const el = state.elements[index];
    if (op.op === 'delete') return { op: 'add', element: el, index };
    if (op.op === 'move') return { op: 'move', id: op.id, dx: -op.dx, dy: -op.dy };
    if (op.op === 'update') {
      const set = {};
      for (const key of Object.keys(op.set)) set[key] = el[key] === undefined ? null : el[key];
      return { op: 'update', id: op.id, set };
    }
    if (op.op === 'reorder') return { op: 'reorder', id: op.id, index };
    if (op.op === 'add_layer') return { op: 'delete_layer', id: op.layer.id };
    if (op.op === 'update_layer') {
      const layer = state.layers.find((l) => l.id === op.id);
      if (!layer) return null;
      const set = {};
      for (const key of Object.keys(op.set || {})) set[key] = layer[key];
      return { op: 'update_layer', id: op.id, set };
    }
    if (op.op === 'reorder_layer') {
      const li = state.layers.findIndex((l) => l.id === op.id);
      return li >= 0 ? { op: 'reorder_layer', id: op.id, index: li } : null;
    }
    if (op.op === 'delete_layer') {
      const li = state.layers.findIndex((l) => l.id === op.id);
      return li >= 0 ? { op: 'add_layer', layer: Object.assign({}, state.layers[li]), index: li } : null;
    }
    return null;
  }

  function change(ops) {
    const inverse = ops.map(inverseOf).filter(Boolean).reverse();
    commit(ops, inverse);
  }

  function addElement(input) {
    const layer = activeDrawableLayer();
    if (!layer) {
      toast('Unlock or show a layer before drawing.');
      return null;
    }
    const withLayer = Object.assign({ layerId: layer.id }, input);
    const el = S.normalizeElement(withLayer);
    commit([{ op: 'add', element: el }], [{ op: 'delete', id: el.id }]);
    return el;
  }

  function selectedElements() {
    return state.elements.filter((e) => state.selection.has(e.id));
  }

  // ---------- viewport ----------

  function size(el) {
    const r = el.getBoundingClientRect();
    return { w: Math.max(r.width, 1), h: Math.max(r.height, 1), left: r.left, top: r.top };
  }

  function applyView() {
    const { x, y, zoom } = state.view;
    for (const target of [svg, svgB]) {
      const s = size(target);
      target.setAttribute('viewBox', `${x} ${y} ${s.w / zoom} ${s.h / zoom}`);
    }
    const grid = 24 * zoom;
    for (const pane of [$('pane-a'), $('pane-b')]) {
      pane.style.backgroundSize = `${grid}px ${grid}px`;
      pane.style.backgroundPosition = `${-x * zoom}px ${-y * zoom}px`;
    }
    $('zoom-label').textContent = `${Math.round(zoom * 100)}%`;
    positionTextEditor();
  }

  function toWorld(evt, target) {
    const s = size(target || svg);
    return [state.view.x + (evt.clientX - s.left) / state.view.zoom, state.view.y + (evt.clientY - s.top) / state.view.zoom];
  }

  function toScreen(x, y) {
    const s = size(svg);
    const st = stage.getBoundingClientRect();
    return [s.left - st.left + (x - state.view.x) * state.view.zoom, s.top - st.top + (y - state.view.y) * state.view.zoom];
  }

  function zoomAt(factor, clientX, clientY) {
    const s = size(svg);
    const zoom = Math.min(5, Math.max(0.15, state.view.zoom * factor));
    const wx = state.view.x + (clientX - s.left) / state.view.zoom;
    const wy = state.view.y + (clientY - s.top) / state.view.zoom;
    state.view = { zoom, x: wx - (clientX - s.left) / zoom, y: wy - (clientY - s.top) / zoom };
    applyView();
  }

  function fit(elements) {
    const list = elements || visibleElements(displayedElements(), displayedLayers());
    const box = S.unionBBox(list.map(S.bbox));
    const s = size(svg);
    if (!box) {
      state.view = { x: -s.w / 2, y: -s.h / 2, zoom: 1 };
    } else {
      const zoom = Math.min(2, Math.max(0.15, Math.min((s.w - 120) / Math.max(box.w, 1), (s.h - 120) / Math.max(box.h, 1))));
      state.view = { zoom, x: box.x + box.w / 2 - s.w / zoom / 2, y: box.y + box.h / 2 - s.h / zoom / 2 };
    }
    applyView();
  }

  // ---------- rendering ----------

  function versionData(n) {
    return (state.versionCache && state.versionCache[n]) || { elements: [], layers: S.defaultLayers() };
  }

  function versionElements(n) {
    return versionData(n).elements;
  }

  function displayedLayers() {
    if (state.mode === 'view') return versionData(state.viewVersion).layers;
    if (state.mode === 'compare') return compareSides().afterLayers;
    return state.layers;
  }

  function displayedElements() {
    if (state.mode === 'view') return versionElements(state.viewVersion);
    if (state.mode === 'compare') return compareSides().after;
    return gesturePreview(state.elements);
  }

  function gesturePreview(elements) {
    if (!gesture) return elements;
    if (gesture.kind === 'move' && (gesture.dx || gesture.dy)) {
      const moved = elements.map((e) => (state.selection.has(e.id) && !e.locked ? S.translate(e, gesture.dx, gesture.dy) : e));
      return S.syncBindings(moved);
    }
    if (gesture.kind === 'resize' && gesture.preview) {
      return S.syncBindings(elements.map((e) => (e.id === gesture.id ? gesture.preview : e)));
    }
    if (gesture.kind === 'point' && gesture.preview) {
      return elements.map((e) => (e.id === gesture.id ? gesture.preview : e));
    }
    if (gesture.kind === 'erase') return elements.filter((e) => !gesture.hits.has(e.id));
    return elements;
  }

  function compareSides() {
    const c = state.compare;
    const side = (ref) => (ref === 'current' ? { elements: state.elements, layers: state.layers } : versionData(ref));
    const before = side(c.from);
    const after = side(c.to);
    return { before: before.elements, after: after.elements, beforeLayers: before.layers, afterLayers: after.layers };
  }

  function render() {
    applyView();
    layers.overlay.innerHTML = '';
    layers.pins.innerHTML = '';
    layers.contentB.innerHTML = '';
    if (state.mode === 'compare') return renderCompare();
    const elements = displayedElements();
    const activeLayers = displayedLayers();
    layers.content.innerHTML = renderer.scene(elements, { layers: activeLayers, resolveAsset });
    if (state.mode === 'edit') {
      renderOverlay(elements);
      const hiddenLayerIds = new Set(activeLayers.filter((l) => !l.visible).map((l) => l.id));
      const fallbackId = activeLayers[0].id;
      const comments = S.placeComments(state.comments, elements).filter((c) => {
        if (!state.showResolved && isResolved(c)) return false;
        if (c.elementId) {
          const target = elements.find((e) => e.id === c.elementId);
          if (target && hiddenLayerIds.has(target.layerId || fallbackId)) return false;
        }
        return true;
      });
      layers.pins.innerHTML = comments.map((c) => renderer.commentPin(c, c.n, isResolved(c))).join('');
      if (state.activeComment) {
        const pin = layers.pins.querySelector(`[data-comment="${CSS.escape(state.activeComment)}"]`);
        if (pin) pin.classList.add('active');
      }
    }
    renderSelectionPanel();
  }

  function renderCompare() {
    const { before, after, beforeLayers, afterLayers } = compareSides();
    const diff = S.diffElements(before, after);
    if (state.compare.layout === 'overlay') {
      layers.content.innerHTML = renderer.scene(after, { layers: afterLayers, resolveAsset, removed: diff.removed, ghosts: S.movedGhosts(diff), styleFor: S.diffStyle(diff) });
    } else {
      const removedIds = new Set(diff.removed.map((e) => e.id));
      const changedIds = new Set(diff.changed.map((c) => c.id));
      layers.content.innerHTML = renderer.scene(before, {
        layers: beforeLayers,
        resolveAsset,
        styleFor: (el) => (removedIds.has(el.id) ? { color: '#dc2626' } : changedIds.has(el.id) ? { color: '#ea580c' } : { opacity: 0.45 }),
      });
      layers.contentB.innerHTML = renderer.scene(after, { layers: afterLayers, resolveAsset, styleFor: S.diffStyle(diff) });
    }
    const summary = $('compare-summary');
    if (summary) summary.textContent = `${diff.added.length} added · ${diff.changed.length} changed · ${diff.removed.length} removed`;
    renderSelectionPanel();
  }

  function rectSvg(b, cls) {
    return `<rect class="${cls}" x="${b.x}" y="${b.y}" width="${Math.max(b.w, 1)}" height="${Math.max(b.h, 1)}"/>`;
  }

  function boxHandles(el) {
    const mx = el.x + el.w / 2;
    const my = el.y + el.h / 2;
    return [
      { kind: 'nw', x: el.x, y: el.y },
      { kind: 'n', x: mx, y: el.y },
      { kind: 'ne', x: el.x + el.w, y: el.y },
      { kind: 'e', x: el.x + el.w, y: my },
      { kind: 'se', x: el.x + el.w, y: el.y + el.h },
      { kind: 's', x: mx, y: el.y + el.h },
      { kind: 'sw', x: el.x, y: el.y + el.h },
      { kind: 'w', x: el.x, y: my },
    ];
  }

  function renderOverlay(elements) {
    const parts = [];
    const pad = 5 / state.view.zoom;
    for (const el of elements) {
      if (!state.selection.has(el.id)) continue;
      const b = S.bbox(el);
      parts.push(rectSvg({ x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 }, el.locked ? 'sel-box is-locked' : 'sel-box'));
    }
    const single = state.selection.size === 1 && elements.find((e) => state.selection.has(e.id));
    if (single && !single.locked && RESIZABLE_BOX.has(single.type)) {
      const r = 4.5 / state.view.zoom;
      for (const hd of boxHandles(single)) {
        parts.push(`<rect class="sel-handle h-${hd.kind}" x="${hd.x - r}" y="${hd.y - r}" width="${r * 2}" height="${r * 2}"/>`);
      }
    } else if (single && !single.locked && (single.type === 'line' || single.type === 'arrow') && single.points && single.points.length >= 2) {
      const r = 5 / state.view.zoom;
      const ends = [0, single.points.length - 1];
      for (const idx of ends) {
        const [px, py] = single.points[idx];
        parts.push(`<circle class="sel-handle h-pt" cx="${px}" cy="${py}" r="${r}"/>`);
      }
    }
    if (gesture && gesture.bindTarget) {
      const b = S.bbox(gesture.bindTarget);
      parts.push(rectSvg({ x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 }, 'bind-target'));
    }
    if (gesture && gesture.guides) {
      for (const g of gesture.guides) {
        if (g.axis === 'x') parts.push(`<line class="snap-guide" x1="${g.pos}" y1="${g.min}" x2="${g.pos}" y2="${g.max}"/>`);
        else parts.push(`<line class="snap-guide" x1="${g.min}" y1="${g.pos}" x2="${g.max}" y2="${g.pos}"/>`);
      }
    }
    if (gesture && gesture.draft) parts.push(renderer.element(gesture.draft, { opacity: 0.85 }));
    if (gesture && gesture.kind === 'marquee') parts.push(rectSvg(normRect(gesture.start, gesture.end), 'marquee'));
    if (gesture && gesture.kind === 'erase') {
      for (const id of gesture.hits) {
        const el = state.elements.find((e) => e.id === id);
        if (el) parts.push(renderer.element(el, { color: '#e03131', opacity: 0.25 }));
      }
    }
    layers.overlay.innerHTML = parts.join('');
  }

  function normRect(a, b) {
    return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
  }

  // ---------- chrome: status, tools, sidebar ----------

  function renderChrome() {
    if (document.activeElement !== $('title')) $('title').value = state.meta.title;
    document.title = `${state.meta.title} · imagination`;
    const head = state.meta.head;
    $('status').textContent = head ? `v${head}${state.dirty ? ' · unsaved changes' : ' · saved'}` : (state.elements.length ? 'Not saved yet' : 'Empty');
    $('status').classList.toggle('dirty', state.dirty);
    $('save-button').disabled = !(state.dirty || (!head && state.elements.length));
    const open = state.comments.filter((c) => !isResolved(c)).length;
    const source = state.meta.source;
    $('source').hidden = !source;
    if (source) {
      const where = source.file ? `${source.file}${source.line ? `:${source.line}` : ''}` : source.branch ? `on ${source.branch}` : '';
      $('source').textContent = `From redline: ${source.repo || 'a review'}${where ? ` · ${where}` : ''}`;
      $('source').title = source.commentId ? `Drawn for review comment #${source.commentId} in ${source.root || source.repo}` : `Attached to the code review of ${source.root || source.repo}`;
    }
    $('comment-count').textContent = open || '';
    if ($('layer-count')) $('layer-count').textContent = state.layers.length > 1 ? state.layers.length : '';
    $('version-count').textContent = head || '';
    renderComments();
    renderLayers();
    renderVersions();
    renderModeBar();
  }

  function renderTools() {
    for (const btn of document.querySelectorAll('[data-tool]')) btn.classList.toggle('active', btn.dataset.tool === state.tool);
    if ($('snap-toggle')) $('snap-toggle').classList.toggle('active', state.snapGrid);
    svg.dataset.tool = spaceHeld ? 'hand' : state.tool;
  }

  function setTool(tool) {
    if (state.mode !== 'edit' && tool !== 'hand') return;
    state.tool = tool;
    if (tool !== 'select') state.selection.clear();
    closeComment();
    renderTools();
    render();
  }

  function rememberColor(hex) {
    if (!hex || STROKE_COLORS.includes(hex) || FILL_COLORS.includes(hex)) return;
    state.recentColors = [hex, ...state.recentColors.filter((c) => c !== hex)].slice(0, 6);
  }

  function buildToolbar() {
    for (const btn of document.querySelectorAll('[data-tool]')) btn.addEventListener('click', () => setTool(btn.dataset.tool));
    $('snap-toggle').addEventListener('click', () => {
      state.snapGrid = !state.snapGrid;
      renderTools();
    });
    $('undo').addEventListener('click', undo);
    $('redo').addEventListener('click', redo);
    $('zoom-fit').addEventListener('click', () => fit());
  }

  function restyleSelection(changes) {
    if (state.mode !== 'edit' || !state.selection.size) return;
    const ops = [];
    for (const el of selectedElements()) {
      const set = {};
      if ('color' in changes) set.color = changes.color;
      if ('strokeWidth' in changes && el.type !== 'text') set.strokeWidth = changes.strokeWidth;
      if ('strokeStyle' in changes && el.type !== 'text') set.strokeStyle = changes.strokeStyle === 'solid' ? null : changes.strokeStyle;
      if ('fill' in changes && S.BOX_TYPES.has(el.type)) {
        set.fill = changes.fill;
        if (changes.fill && state.fillStyle !== 'hachure' && !el.fillStyle) set.fillStyle = state.fillStyle;
      }
      if ('fillStyle' in changes && S.BOX_TYPES.has(el.type)) {
        set.fillStyle = changes.fillStyle === 'hachure' ? null : changes.fillStyle;
        if (!el.fill) set.fill = state.fill || FILL_COLORS[4];
      }
      if ('opacity' in changes) set.opacity = changes.opacity >= 1 ? null : changes.opacity;
      if ('roughness' in changes && el.type !== 'text' && el.type !== 'freehand') set.roughness = changes.roughness === 1.1 ? null : changes.roughness;
      if ('radius' in changes && (el.type === 'rect' || el.type === 'frame')) set.radius = changes.radius > 0 ? changes.radius : null;
      if ('connector' in changes && (el.type === 'line' || el.type === 'arrow')) set.connector = changes.connector === 'straight' ? null : changes.connector;
      if ('arrowStart' in changes && (el.type === 'line' || el.type === 'arrow')) set.arrowStart = changes.arrowStart === 'none' ? null : changes.arrowStart;
      if ('arrowEnd' in changes && (el.type === 'line' || el.type === 'arrow')) {
        const def = el.type === 'arrow' ? 'arrow' : 'none';
        set.arrowEnd = changes.arrowEnd === def ? null : changes.arrowEnd;
      }
      if ('fontFamily' in changes && (el.type === 'text' || el.text || el.type === 'frame')) set.fontFamily = changes.fontFamily === S.DEFAULT_FONT ? null : changes.fontFamily;
      if ('fontSize' in changes && (el.type === 'text' || el.text || el.type === 'frame')) set.fontSize = changes.fontSize;
      if ('textAlign' in changes && (el.type === 'text' || el.text)) {
        const def = el.type === 'text' || el.type === 'frame' ? 'left' : 'center';
        set.textAlign = changes.textAlign === def ? null : changes.textAlign;
      }
      if (Object.keys(set).length) ops.push({ op: 'update', id: el.id, set });
    }
    change(ops);
  }

  function activeStyle(els) {
    const first = els.length ? els[0] : null;
    if (!first) {
      return {
        color: state.color,
        fill: state.fill,
        fillStyle: state.fillStyle,
        strokeWidth: state.width,
        strokeStyle: state.strokeStyle,
        opacity: state.opacity,
        roughness: state.roughness,
        radius: state.radius,
        connector: state.connector,
        arrowStart: state.arrowStart,
        arrowEnd: state.tool === 'line' ? 'none' : state.arrowEnd,
        fontFamily: state.fontFamily,
        fontSize: state.fontSize,
        textAlign: state.textAlign,
      };
    }
    return {
      color: first.color || S.DEFAULT_COLOR,
      fill: first.fill || null,
      fillStyle: first.fillStyle || 'hachure',
      strokeWidth: first.strokeWidth != null ? first.strokeWidth : state.width,
      strokeStyle: first.strokeStyle || 'solid',
      opacity: first.opacity != null ? first.opacity : 1,
      roughness: first.roughness != null ? first.roughness : (first.type === 'frame' ? 0 : 1.1),
      radius: first.radius || 0,
      connector: first.connector || 'straight',
      arrowStart: first.arrowStart || 'none',
      arrowEnd: first.arrowEnd || (first.type === 'arrow' ? 'arrow' : 'none'),
      fontFamily: first.fontFamily || S.DEFAULT_FONT,
      fontSize: first.fontSize != null ? first.fontSize : (first.type === 'text' ? 20 : 16),
      textAlign: first.textAlign || (first.type === 'text' ? 'left' : 'center'),
    };
  }

  function colorSwatchRow(colors, current, { allowNone, onPick }) {
    const nodes = [];
    if (allowNone) {
      nodes.push(h('button', {
        type: 'button',
        class: `swatch-btn none${!current ? ' active' : ''}`,
        title: 'No fill',
        onclick: () => onPick(null),
      }));
    }
    for (const c of colors) {
      const btn = h('button', {
        type: 'button',
        class: `swatch-btn${current && current.toLowerCase() === c.toLowerCase() ? ' active' : ''}`,
        title: c,
        onclick: () => onPick(c),
      });
      btn.style.setProperty('--swatch', c);
      nodes.push(btn);
    }
    const picker = h('input', { type: 'color', value: current || '#4f46e5', title: 'Custom color' });
    picker.addEventListener('input', () => {
      rememberColor(picker.value);
      onPick(picker.value);
    });
    nodes.push(h('label', { class: 'color-picker-wrap', title: 'Custom color' }, picker));
    return h('div', { class: 'swatch-grid' }, ...nodes);
  }

  function renderSelectionPanel() {
    const panel = $('selection-panel');
    if (state.mode !== 'edit') {
      panel.hidden = true;
      return;
    }
    const els = selectedElements();
    const sig = els.map((e) => e.id).join(',');
    if (panel.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON' && panel.dataset.for === sig) return;
    panel.dataset.for = sig;
    panel.hidden = false;

    const title = !els.length ? 'Style' : els.length === 1 ? `Selected ${els[0].type}` : `${els.length} selected`;
    const toggle = h('button', {
      type: 'button',
      class: 'link',
      text: state.inspectorOpen ? 'Hide' : 'Show',
      onclick: () => {
        state.inspectorOpen = !state.inspectorOpen;
        panel.dataset.for = '';
        renderSelectionPanel();
      },
    });
    const children = [h('div', { class: 'panel-head' }, h('h3', { text: title }), toggle)];
    if (!state.inspectorOpen) {
      panel.replaceChildren(...children);
      return;
    }

    const cur = activeStyle(els);
    const hasShapes = !els.length ? S.BOX_TYPES.has(state.tool) : els.some((e) => S.BOX_TYPES.has(e.type));
    const hasRect = !els.length ? ['rect', 'frame'].includes(state.tool) : els.some((e) => e.type === 'rect' || e.type === 'frame');
    const hasConnector = !els.length ? ['line', 'arrow'].includes(state.tool) : els.some((e) => e.type === 'line' || e.type === 'arrow');
    const hasStroke = !els.length ? state.tool !== 'text' : els.some((e) => e.type !== 'text');
    const hasRough = !els.length ? !['text', 'pen', 'highlighter'].includes(state.tool) : els.some((e) => e.type !== 'text' && e.type !== 'freehand');
    const hasText = !els.length ? TEXT_CAPABLE.has(state.tool) : els.some((e) => TEXT_CAPABLE.has(e.type));

    // Stroke / text color
    children.push(h('div', { class: 'prop-group' },
      h('div', { class: 'prop-label' }, h('span', { text: els.length && els.every((e) => e.type === 'text') ? 'Text color' : 'Color' }), h('span', { text: cur.color })),
      colorSwatchRow(STROKE_COLORS.concat(state.recentColors), cur.color, {
        allowNone: false,
        onPick: (c) => {
          state.color = c;
          restyleSelection({ color: c });
          renderSelectionPanel();
        },
      })));

    // Fill color & style
    if (hasShapes) {
      children.push(h('div', { class: 'prop-group' },
        h('div', { class: 'prop-label' }, h('span', { text: 'Fill' }), h('span', { text: cur.fill || 'None' })),
        colorSwatchRow(FILL_COLORS.concat(state.recentColors), cur.fill, {
          allowNone: true,
          onPick: (c) => {
            state.fill = c;
            restyleSelection({ fill: c });
            renderSelectionPanel();
          },
        }),
        cur.fill ? h('div', { class: 'prop-row' },
          ...[['hachure', 'Hachure'], ['solid', 'Solid'], ['cross-hatch', 'Cross'], ['dots', 'Dots']].map(([fs, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.fillStyle === fs ? ' active' : ''}`,
            text: lbl,
            onclick: () => {
              state.fillStyle = fs;
              restyleSelection({ fillStyle: fs });
              renderSelectionPanel();
            },
          }))) : null));
    }

    // Stroke width & style
    if (hasStroke) {
      children.push(h('div', { class: 'prop-group' },
        h('div', { class: 'prop-label' }, h('span', { text: 'Stroke' })),
        h('div', { class: 'prop-row' },
          ...WIDTHS.map(([w, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.strokeWidth === w ? ' active' : ''}`,
            text: lbl,
            onclick: () => {
              state.width = w;
              restyleSelection({ strokeWidth: w });
              renderSelectionPanel();
            },
          }))),
        h('div', { class: 'prop-row' },
          ...[['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']].map(([st, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.strokeStyle === st ? ' active' : ''}`,
            text: lbl,
            onclick: () => {
              state.strokeStyle = st;
              restyleSelection({ strokeStyle: st });
              renderSelectionPanel();
            },
          })))));
    }

    // Roughness & corners
    if (hasRough || hasRect) {
      children.push(h('div', { class: 'prop-group' },
        h('div', { class: 'prop-label' }, h('span', { text: 'Edges' })),
        hasRough ? h('div', { class: 'prop-row' },
          ...ROUGHNESS_PRESETS.map(([r, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.roughness === r ? ' active' : ''}`,
            text: lbl,
            onclick: () => {
              state.roughness = r;
              restyleSelection({ roughness: r });
              renderSelectionPanel();
            },
          }))) : null,
        hasRect ? h('div', { class: 'prop-row' },
          ...RADIUS_PRESETS.map(([rad, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.radius === rad ? ' active' : ''}`,
            text: lbl,
            onclick: () => {
              state.radius = rad;
              restyleSelection({ radius: rad });
              renderSelectionPanel();
            },
          }))) : null));
    }

    // Connector routing & arrowheads
    if (hasConnector) {
      children.push(h('div', { class: 'prop-group' },
        h('div', { class: 'prop-label' }, h('span', { text: 'Connector' })),
        h('div', { class: 'prop-row' },
          ...[['straight', 'Straight'], ['elbow', 'Elbow'], ['curved', 'Curved']].map(([cn, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.connector === cn ? ' active' : ''}`,
            text: lbl,
            onclick: () => {
              state.connector = cn;
              restyleSelection({ connector: cn });
              renderSelectionPanel();
            },
          }))),
        h('div', { class: 'prop-row' },
          h('span', { class: 'muted', text: 'Start' }),
          ...[['none', '—'], ['arrow', '←'], ['dot', '●'], ['diamond', '◆']].map(([hd, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.arrowStart === hd ? ' active' : ''}`,
            title: `Start: ${hd}`,
            text: lbl,
            onclick: () => {
              state.arrowStart = hd;
              restyleSelection({ arrowStart: hd });
              renderSelectionPanel();
            },
          }))),
        h('div', { class: 'prop-row' },
          h('span', { class: 'muted', text: 'End' }),
          ...[['none', '—'], ['arrow', '→'], ['dot', '●'], ['diamond', '◆']].map(([hd, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.arrowEnd === hd ? ' active' : ''}`,
            title: `End: ${hd}`,
            text: lbl,
            onclick: () => {
              state.arrowEnd = hd;
              restyleSelection({ arrowEnd: hd });
              renderSelectionPanel();
            },
          })))));
    }

    // Typography
    if (hasText) {
      const sizeInput = h('input', { type: 'number', min: 6, max: 200, value: cur.fontSize, title: 'Font size in px' });
      sizeInput.addEventListener('change', () => {
        const fs = Math.max(6, Math.min(200, Math.round(Number(sizeInput.value) || 20)));
        state.fontSize = fs;
        restyleSelection({ fontSize: fs });
      });
      children.push(h('div', { class: 'prop-group' },
        h('div', { class: 'prop-label' }, h('span', { text: 'Font' })),
        h('div', { class: 'prop-row' },
          ...S.FONT_NAMES.map((fn) => h('button', {
            type: 'button',
            class: `small${cur.fontFamily === fn ? ' active' : ''}`,
            text: FONT_LABELS[fn],
            onclick: () => {
              state.fontFamily = fn;
              restyleSelection({ fontFamily: fn });
              renderSelectionPanel();
            },
          }))),
        h('div', { class: 'prop-row' },
          ...FONT_SIZES.map((fs) => h('button', {
            type: 'button',
            class: `small${cur.fontSize === fs ? ' active' : ''}`,
            text: String(fs),
            onclick: () => {
              state.fontSize = fs;
              restyleSelection({ fontSize: fs });
              renderSelectionPanel();
            },
          })),
          sizeInput),
        h('div', { class: 'prop-row' },
          ...[['left', 'Left'], ['center', 'Center'], ['right', 'Right']].map(([al, lbl]) => h('button', {
            type: 'button',
            class: `small${cur.textAlign === al ? ' active' : ''}`,
            text: lbl,
            onclick: () => {
              state.textAlign = al;
              restyleSelection({ textAlign: al });
              renderSelectionPanel();
            },
          })))));
    }

    // Opacity
    const opPct = Math.round(cur.opacity * 100);
    const opSlider = h('input', { type: 'range', min: 10, max: 100, step: 5, value: opPct });
    const opLabel = h('span', { class: 'prop-val', text: `${opPct}%` });
    opSlider.addEventListener('input', () => {
      const val = Math.round(Number(opSlider.value)) / 100;
      opLabel.textContent = `${Math.round(val * 100)}%`;
      state.opacity = val;
      restyleSelection({ opacity: val });
    });
    children.push(h('div', { class: 'prop-group' },
      h('div', { class: 'prop-label' }, h('span', { text: 'Opacity' })),
      h('div', { class: 'prop-row' }, opSlider, opLabel)));

    // Selection-specific fields
    if (els.length === 1) {
      const el = els[0];
      const label = h('input', { type: 'text', value: el.label || '', placeholder: 'e.g. login button', maxlength: 200 });
      label.addEventListener('change', () => change([{ op: 'update', id: el.id, set: { label: label.value.trim() || null } }]));
      children.push(h('label', { class: 'field' }, h('span', { text: 'Label' }), label));
      if (TEXT_CAPABLE.has(el.type)) {
        const text = h('textarea', { rows: 2 });
        text.value = el.text || '';
        text.addEventListener('change', () => {
          const value = text.value;
          if (el.type === 'text' && !value.trim()) change([{ op: 'delete', id: el.id }]);
          else change([{ op: 'update', id: el.id, set: { text: value || null } }]);
        });
        const fieldTitle = el.type === 'text' ? 'Text' : el.type === 'frame' ? 'Title' : (el.type === 'line' || el.type === 'arrow') ? 'Arrow label' : 'Caption';
        children.push(h('label', { class: 'field' }, h('span', { text: fieldTitle }), text));
      }
    }
    if (els.length && state.layers.length > 1) {
      const firstLid = S.elementLayerId(els[0], state.layers);
      const layerSel = h('select', { title: 'Move selection to layer' },
        ...state.layers.slice().reverse().map((l) => h('option', { value: l.id, text: l.name })));
      layerSel.value = firstLid;
      layerSel.addEventListener('change', () => moveSelectionToLayer(layerSel.value));
      children.push(h('label', { class: 'field' }, h('span', { text: 'Layer' }), layerSel));
    }
    if (els.length >= 2) {
      children.push(h('div', { class: 'prop-group' },
        h('div', { class: 'prop-label' }, h('span', { text: 'Align' })),
        h('div', { class: 'prop-row' },
          h('button', { type: 'button', class: 'small', title: 'Align left', text: '⫷ L', onclick: () => alignSelection('left') }),
          h('button', { type: 'button', class: 'small', title: 'Align center horizontally', text: '⫶ C', onclick: () => alignSelection('centerX') }),
          h('button', { type: 'button', class: 'small', title: 'Align right', text: '⫸ R', onclick: () => alignSelection('right') }),
          h('button', { type: 'button', class: 'small', title: 'Align top', text: '⊤ T', onclick: () => alignSelection('top') }),
          h('button', { type: 'button', class: 'small', title: 'Align middle vertically', text: '⋯ M', onclick: () => alignSelection('centerY') }),
          h('button', { type: 'button', class: 'small', title: 'Align bottom', text: '⊥ B', onclick: () => alignSelection('bottom') })),
        els.length >= 3 ? h('div', { class: 'prop-row' },
          h('button', { type: 'button', class: 'small', text: 'Distribute H', onclick: () => distributeSelection('x') }),
          h('button', { type: 'button', class: 'small', text: 'Distribute V', onclick: () => distributeSelection('y') })) : null));
    }
    if (els.length) {
      const anyLocked = els.some((e) => e.locked);
      const anyGrouped = els.some((e) => e.groupId);
      children.push(h('div', { class: 'prop-group' },
        h('div', { class: 'prop-label' }, h('span', { text: 'Actions' })),
        h('div', { class: 'prop-row' },
          els.length >= 2 ? h('button', { type: 'button', class: 'small', title: 'Group (⌘G)', text: 'Group', onclick: groupSelection }) : null,
          anyGrouped ? h('button', { type: 'button', class: 'small', title: 'Ungroup (⇧⌘G)', text: 'Ungroup', onclick: ungroupSelection }) : null,
          h('button', { type: 'button', class: `small${anyLocked ? ' active' : ''}`, title: 'Toggle lock (⌘L)', text: anyLocked ? 'Unlock' : 'Lock', onclick: toggleLockSelection }))));
      children.push(h('div', { class: 'prop-group' },
        h('div', { class: 'prop-label' }, h('span', { text: 'Order' })),
        h('div', { class: 'prop-row' },
          h('button', { type: 'button', class: 'small', title: 'Bring to front', text: 'Front', onclick: () => change(selectedElements().map((e) => ({ op: 'reorder', id: e.id, to: 'front' }))) }),
          h('button', { type: 'button', class: 'small', title: 'Bring forward', text: 'Forward', onclick: () => change(selectedElements().slice().reverse().map((e) => ({ op: 'reorder', id: e.id, to: 'forward' }))) }),
          h('button', { type: 'button', class: 'small', title: 'Send backward', text: 'Back 1', onclick: () => change(selectedElements().map((e) => ({ op: 'reorder', id: e.id, to: 'backward' }))) }),
          h('button', { type: 'button', class: 'small', title: 'Send to back', text: 'Back', onclick: () => change(selectedElements().slice().reverse().map((e) => ({ op: 'reorder', id: e.id, to: 'back' }))) }),
          h('button', { type: 'button', class: 'small danger', text: 'Delete', onclick: deleteSelection }))));
    }
    panel.replaceChildren(...children);
  }

  function alignSelection(mode) {
    const els = selectedElements();
    if (els.length < 2) return;
    const boxes = els.map((e) => ({ el: e, b: S.bbox(e) }));
    const union = S.unionBBox(boxes.map((x) => x.b));
    const ops = [];
    for (const { el, b } of boxes) {
      let dx = 0;
      let dy = 0;
      if (mode === 'left') dx = union.x - b.x;
      else if (mode === 'right') dx = (union.x + union.w) - (b.x + b.w);
      else if (mode === 'centerX') dx = (union.x + union.w / 2) - (b.x + b.w / 2);
      else if (mode === 'top') dy = union.y - b.y;
      else if (mode === 'bottom') dy = (union.y + union.h) - (b.y + b.h);
      else if (mode === 'centerY') dy = (union.y + union.h / 2) - (b.y + b.h / 2);
      dx = Math.round(dx * 10) / 10;
      dy = Math.round(dy * 10) / 10;
      if (dx || dy) ops.push({ op: 'move', id: el.id, dx, dy });
    }
    change(ops);
  }

  function distributeSelection(axis) {
    const els = selectedElements();
    if (els.length < 3) return;
    const items = els.map((el) => ({ el, b: S.bbox(el) }))
      .sort((a, b) => (axis === 'x' ? (a.b.x + a.b.w / 2) - (b.b.x + b.b.w / 2) : (a.b.y + a.b.h / 2) - (b.b.y + b.b.h / 2)));
    const first = items[0].b;
    const last = items[items.length - 1].b;
    const totalSize = items.reduce((sum, x) => sum + (axis === 'x' ? x.b.w : x.b.h), 0);
    const span = axis === 'x' ? (last.x + last.w - first.x) : (last.y + last.h - first.y);
    const gap = (span - totalSize) / (items.length - 1);
    let cursor = axis === 'x' ? first.x : first.y;
    const ops = [];
    for (const { el, b } of items) {
      const target = cursor;
      const delta = Math.round((target - (axis === 'x' ? b.x : b.y)) * 10) / 10;
      if (delta) ops.push({ op: 'move', id: el.id, dx: axis === 'x' ? delta : 0, dy: axis === 'y' ? delta : 0 });
      cursor += (axis === 'x' ? b.w : b.h) + gap;
    }
    change(ops);
  }

  function deleteSelection() {
    const deletable = selectedElements().filter((e) => !e.locked);
    if (!deletable.length) {
      if (state.selection.size) toast('Unlock selected elements (⌘L) before deleting.');
      return;
    }
    change(deletable.map((e) => ({ op: 'delete', id: e.id })));
    for (const e of deletable) state.selection.delete(e.id);
    render();
  }

  function groupSelection() {
    const els = selectedElements();
    if (els.length < 2) return;
    const gid = S.newId('g');
    change(els.map((e) => ({ op: 'update', id: e.id, set: { groupId: gid } })));
  }

  function ungroupSelection() {
    const els = selectedElements().filter((e) => e.groupId);
    if (!els.length) return;
    change(els.map((e) => ({ op: 'update', id: e.id, set: { groupId: null } })));
  }

  function toggleLockSelection() {
    const els = selectedElements();
    if (!els.length) return;
    const unlock = els.some((e) => e.locked);
    change(els.map((e) => ({ op: 'update', id: e.id, set: { locked: unlock ? null : true } })));
  }

  function expandGroupIds(hit) {
    if (!hit.groupId) return [hit.id];
    const ids = editableElements().filter((e) => e.groupId === hit.groupId).map((e) => e.id);
    return ids.length ? ids : [hit.id];
  }

  function bindTargetAt(x, y, excludeId) {
    const pad = 12 / state.view.zoom;
    let best = null;
    let bestArea = Infinity;
    for (const el of visibleElements()) {
      if (el.id === excludeId || !BINDABLE_BOX.has(el.type)) continue;
      const b = S.bbox(el);
      if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) {
        const area = b.w * b.h;
        if (area < bestArea) {
          bestArea = area;
          best = el;
        }
      }
    }
    return best;
  }

  async function uploadAndPlaceImage(file, pos) {
    if (state.mode !== 'edit') return;
    if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      toast('Only PNG, JPEG, WebP and GIF images are supported.');
      return;
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read image'));
      reader.readAsDataURL(file);
    });
    const dims = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth || 300, h: img.naturalHeight || 200 });
      img.onerror = () => resolve({ w: 300, h: 200 });
      img.src = dataUrl;
    });
    const maxW = 560;
    const scale = dims.w > maxW ? maxW / dims.w : 1;
    const w = Math.max(20, Math.round(dims.w * scale));
    const hVal = Math.max(20, Math.round(dims.h * scale));
    const { assetId } = await api('POST', `${base}/assets`, { dataUrl });
    const s = size(svg);
    const center = pos || [state.view.x + s.w / state.view.zoom / 2, state.view.y + s.h / state.view.zoom / 2];
    const el = addElement({
      type: 'image',
      assetId,
      x: Math.round(center[0] - w / 2),
      y: Math.round(center[1] - hVal / 2),
      w,
      h: hVal,
      opacity: state.opacity,
      label: file.name ? file.name.slice(0, 100) : 'reference image',
    });
    if (el) {
      setTool('select');
      state.selection = new Set([el.id]);
      render();
    }
  }

  function moveSelectionToLayer(layerId) {
    if (!state.selection.size) return;
    const targetVal = layerId === S.DEFAULT_LAYER_ID ? null : layerId;
    change(selectedElements().map((e) => ({ op: 'update', id: e.id, set: { layerId: targetVal } })));
    state.activeLayerId = layerId;
    renderLayers();
  }

  function addLayer() {
    if (state.mode !== 'edit') return;
    const layer = S.normalizeLayer({ id: S.newId('l'), name: `Layer ${state.layers.length + 1}` });
    commit([{ op: 'add_layer', layer }], [{ op: 'delete_layer', id: layer.id }]);
    state.activeLayerId = layer.id;
    renderLayers();
  }

  function deleteLayer(layerId) {
    if (state.layers.length <= 1) return;
    const li = state.layers.findIndex((l) => l.id === layerId);
    if (li < 0) return;
    const layer = Object.assign({}, state.layers[li]);
    const oldFallback = state.layers[0].id;
    const affected = state.elements.filter((e) => (e.layerId || oldFallback) === layerId).map((e) => ({ id: e.id, prev: e.layerId === undefined ? null : e.layerId }));
    const inverse = [{ op: 'add_layer', layer, index: li }];
    for (const a of affected) inverse.push({ op: 'update', id: a.id, set: { layerId: a.prev } });
    commit([{ op: 'delete_layer', id: layerId }], inverse);
  }

  function renderLayers() {
    const list = $('layer-list');
    if (!list) return;
    ensureActiveLayer();
    const fallbackId = state.layers[0].id;
    const counts = new Map(state.layers.map((l) => [l.id, 0]));
    for (const el of state.elements) {
      const lid = el.layerId && counts.has(el.layerId) ? el.layerId : fallbackId;
      counts.set(lid, counts.get(lid) + 1);
    }
    const items = state.layers.slice().reverse().map((layer, revIdx) => {
      const idx = state.layers.length - 1 - revIdx;
      const isActive = layer.id === state.activeLayerId;
      const nameNode = h('span', { class: 'layer-name', text: layer.name, title: 'Double-click to rename' });
      const startRename = (e) => {
        e.stopPropagation();
        const input = h('input', { type: 'text', class: 'layer-name-input', value: layer.name, maxlength: 80 });
        const finish = (save) => {
          const next = input.value.trim();
          if (save && next && next !== layer.name) change([{ op: 'update_layer', id: layer.id, set: { name: next } }]);
          else renderLayers();
        };
        input.addEventListener('blur', () => finish(true));
        input.addEventListener('keydown', (ke) => {
          if (ke.key === 'Enter') { ke.preventDefault(); input.blur(); }
          if (ke.key === 'Escape') { ke.preventDefault(); finish(false); }
          ke.stopPropagation();
        });
        nameNode.replaceWith(input);
        input.focus();
        input.select();
      };
      nameNode.addEventListener('dblclick', startRename);
      const count = counts.get(layer.id) || 0;
      const head = h('div', { class: 'layer-head' },
        nameNode,
        h('span', { class: 'muted', text: count ? String(count) : '' }),
        h('button', {
          type: 'button',
          class: `layer-icon${layer.visible ? ' on' : ''}`,
          title: layer.visible ? 'Hide layer' : 'Show layer',
          text: layer.visible ? '👁' : '◌',
          onclick: (e) => { e.stopPropagation(); change([{ op: 'update_layer', id: layer.id, set: { visible: !layer.visible } }]); },
        }),
        h('button', {
          type: 'button',
          class: `layer-icon${layer.locked ? ' on' : ''}`,
          title: layer.locked ? 'Unlock layer' : 'Lock layer',
          text: layer.locked ? '🔒' : '🔓',
          onclick: (e) => { e.stopPropagation(); change([{ op: 'update_layer', id: layer.id, set: { locked: !layer.locked } }]); },
        }),
        idx < state.layers.length - 1 ? h('button', {
          type: 'button',
          class: 'layer-icon',
          title: 'Move layer up',
          text: '↑',
          onclick: (e) => { e.stopPropagation(); change([{ op: 'reorder_layer', id: layer.id, to: 'forward' }]); },
        }) : null,
        idx > 0 ? h('button', {
          type: 'button',
          class: 'layer-icon',
          title: 'Move layer down',
          text: '↓',
          onclick: (e) => { e.stopPropagation(); change([{ op: 'reorder_layer', id: layer.id, to: 'backward' }]); },
        }) : null,
        state.layers.length > 1 ? h('button', {
          type: 'button',
          class: 'layer-icon danger',
          title: 'Delete layer (elements move to another layer)',
          text: '✕',
          onclick: (e) => { e.stopPropagation(); deleteLayer(layer.id); },
        }) : null);

      let meta = null;
      if (isActive) {
        const pct = Math.round((layer.opacity == null ? 1 : layer.opacity) * 100);
        const slider = h('input', { type: 'range', min: 10, max: 100, step: 5, value: pct, title: 'Layer opacity' });
        const val = h('span', { class: 'prop-val', text: `${pct}%` });
        slider.addEventListener('click', (e) => e.stopPropagation());
        slider.addEventListener('input', (e) => {
          e.stopPropagation();
          const op = Math.round(Number(slider.value)) / 100;
          val.textContent = `${Math.round(op * 100)}%`;
        });
        slider.addEventListener('change', (e) => {
          e.stopPropagation();
          const op = Math.round(Number(slider.value)) / 100;
          change([{ op: 'update_layer', id: layer.id, set: { opacity: op } }]);
        });
        meta = h('div', { class: 'layer-meta' }, h('span', { class: 'muted', text: 'Opacity' }), slider, val);
      }

      const row = h('div', { class: `layer-item${isActive ? ' active' : ''}${layer.visible ? '' : ' is-hidden'}` }, head, meta);
      row.addEventListener('click', () => {
        state.activeLayerId = layer.id;
        renderLayers();
      });
      return row;
    });
    list.replaceChildren(...items);
  }

  // ---------- comments ----------

  const KNOWN_AGENTS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', agent: 'Agent' };
  function isAgent(author) {
    return Boolean(author) && author !== 'you' && author !== 'reviewer';
  }
  function who(author) {
    return isAgent(author) ? KNOWN_AGENTS[String(author).toLowerCase()] || author : 'You';
  }

  function commentApi(c, body) {
    return api('PATCH', `${base}/comments/${c.id}`, body).then(refresh, (err) => toast(err.message));
  }

  function inlineForm(placeholder, initial, label, onSave) {
    const area = h('textarea', { rows: 2, placeholder });
    area.value = initial || '';
    const form = h('form', { class: 'reply-form' }, area,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'small', text: 'Cancel', onclick: (e) => { e.stopPropagation(); form.remove(); } }),
        h('button', { type: 'submit', class: 'small primary', text: label })));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = area.value.trim();
      if (text) onSave(text);
    });
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) form.requestSubmit();
      if (e.key === 'Escape') form.remove();
    });
    setTimeout(() => area.focus(), 0);
    return form;
  }

  function renderComments() {
    const list = state.comments.filter((c) => state.showResolved || !isResolved(c) || c.changedSinceResolved).slice().sort((a, b) => a.n - b.n);
    const items = list.map((c) => {
      const resolved = isResolved(c);
      const tags = [];
      if (isAgent(c.author)) tags.push(h('span', { class: 'tag by-agent', text: who(c.author) }), h('span', { class: `tag kind-${c.kind || 'issue'}`, text: KIND_LABELS[c.kind] || 'Issue' }));
      if (c.reopenedAt) tags.push(h('span', { class: 'tag warn', title: `Reopened by ${who(c.reopenedBy)} after it was resolved`, text: 'Reopened' }));
      if (c.outdated) tags.push(h('span', { class: 'tag warn', title: 'The element this comment was pinned to has been deleted', text: 'Outdated' }));
      if (c.changedSinceResolved) tags.push(h('span', { class: 'tag warn', title: 'The element changed after this comment was resolved. Check that the fix is still there.', text: 'Changed since resolved' }));
      if (resolved) tags.push(h('span', { class: 'tag ok', text: 'Resolved' }));
      const card = h('article', { class: `comment${isAgent(c.author) ? ' from-agent' : ''}${resolved ? ' is-resolved' : ''}${state.activeComment === c.id ? ' active' : ''}`, 'data-id': c.id },
        h('header', null,
          h('span', { class: 'pin-num', text: c.n }),
          ...tags,
          h('span', { class: 'muted', title: c.createdAt, text: timeAgo(c.createdAt) })),
        h('p', { class: 'c-body', text: c.body }),
        ...(c.replies || []).map((r) => h('div', { class: `reply${isAgent(r.author) ? ' from-agent' : ''}` },
          h('strong', { text: who(r.author) }), h('span', { class: 'muted', text: ` ${timeAgo(r.at)}` }), h('p', { text: r.body }))));
      const slot = h('div', { class: 'form-slot' });
      const showForm = (form) => {
        slot.replaceChildren(form);
      };
      const actions = h('div', { class: 'comment-actions' },
        h('button', { class: 'link', text: 'Reply', onclick: (e) => { e.stopPropagation(); showForm(inlineForm('Reply', '', 'Reply', (text) => commentApi(c, { reply: text }))); } }),
        h('button', { class: 'link', text: 'Edit', onclick: (e) => { e.stopPropagation(); showForm(inlineForm('Comment', c.body, 'Save', (text) => commentApi(c, { body: text }))); } }),
        h('button', { class: 'link', text: resolved ? 'Reopen' : 'Resolve', onclick: (e) => { e.stopPropagation(); commentApi(c, { status: resolved ? 'open' : 'resolved' }); } }),
        h('button', { class: 'link danger', text: 'Delete', onclick: async (e) => { e.stopPropagation(); await api('DELETE', `${base}/comments/${c.id}`); refresh(); } }));
      card.append(actions, slot);
      card.addEventListener('click', (e) => {
        if (e.target.closest('form')) return;
        focusComment(c.id, true);
      });
      return card;
    });
    $('comment-list').replaceChildren(...(items.length ? items : [h('p', { class: 'empty', text: 'No open comments. Pick the Comment tool (C) and click the sketch to add one.' })]));
  }

  function focusComment(id, pan) {
    state.activeComment = id;
    const c = S.placeComments(state.comments, state.elements).find((x) => x.id === id);
    if (c && pan && state.mode === 'edit') {
      const s = size(svg);
      const [sx, sy] = toScreen(c.x, c.y);
      if (sx < 40 || sy < 40 || sx > s.w - 40 || sy > s.h - 40) {
        state.view.x = c.x - s.w / state.view.zoom / 2;
        state.view.y = c.y - s.h / state.view.zoom / 2;
      }
    }
    selectTab('comments');
    renderComments();
    render();
    const card = document.querySelector(`.comment[data-id="${CSS.escape(id)}"]`);
    if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function buildCommentPopover() {
    $('comment-cancel').addEventListener('click', closeComment);
    $('comment-popover').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = $('comment-text').value.trim();
      if (!text || !commentDraft) return;
      const draft = commentDraft;
      closeComment();
      const c = await api('POST', `${base}/comments`, { body: text, x: draft.x, y: draft.y, elementId: draft.elementId });
      await refresh();
      focusComment(c.id, false);
    });
    $('comment-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('comment-popover').requestSubmit();
      if (e.key === 'Escape') closeComment();
    });
  }

  function openComment(x, y) {
    const vis = visibleElements();
    const hit = S.topHit(vis, x, y, 4 / state.view.zoom) || S.topContaining(vis, x, y);
    commentDraft = { x: Math.round(x), y: Math.round(y), elementId: hit ? hit.id : undefined };
    const pop = $('comment-popover');
    const [sx, sy] = toScreen(x, y);
    pop.hidden = false;
    pop.style.left = `${Math.min(sx + 12, stage.clientWidth - pop.offsetWidth - 12)}px`;
    pop.style.top = `${Math.min(sy + 12, stage.clientHeight - pop.offsetHeight - 12)}px`;
    $('comment-text').value = '';
    $('comment-text').focus();
    layers.overlay.insertAdjacentHTML('beforeend', renderer.commentPin({ id: 'new', x, y }, '+', false));
  }

  function closeComment() {
    commentDraft = null;
    $('comment-popover').hidden = true;
    const ghost = layers.overlay.querySelector('[data-comment="new"]');
    if (ghost) ghost.remove();
  }

  // ---------- versions & modes ----------

  async function loadVersion(n) {
    state.versionCache = state.versionCache || {};
    if (!state.versionCache[n]) {
      const v = await api('GET', `${base}/versions/${n}`);
      state.versionCache[n] = { elements: v.elements, layers: S.normalizeLayers(v.layers) };
    }
    return state.versionCache[n];
  }

  function renderVersions() {
    const rows = [];
    if (state.dirty || !state.meta.head) {
      rows.push(h('div', { class: `version current${state.mode === 'edit' ? ' active' : ''}` },
        h('div', null, h('strong', { text: 'Current drawing' }), h('span', { class: 'muted', text: state.dirty ? ' · unsaved changes' : '' })),
        state.meta.head ? h('div', { class: 'row' }, h('button', { class: 'small', text: `Compare with v${state.meta.head}`, onclick: () => openCompare(state.meta.head, 'current') })) : null));
    }
    for (const v of state.versions.slice().reverse()) {
      const viewing = state.mode === 'view' && state.viewVersion === v.n;
      rows.push(h('div', { class: `version${viewing ? ' active' : ''}` },
        h('div', null,
          h('strong', { text: `v${v.n}` }),
          h('span', { class: `author ${isAgent(v.author) ? 'agent' : 'you'}`, text: who(v.author) }),
          h('span', { class: 'muted', text: timeAgo(v.createdAt) })),
        h('p', { text: v.message }),
        h('div', { class: 'row' },
          h('button', { class: 'small', text: 'View', onclick: () => openView(v.n) }),
          v.n > 1 ? h('button', { class: 'small', text: `Compare with v${v.n - 1}`, onclick: () => openCompare(v.n - 1, v.n) }) : null,
          v.n !== state.meta.head || state.dirty ? h('button', { class: 'small', text: 'Compare with current', onclick: () => openCompare(v.n, 'current') }) : null)));
    }
    $('version-list').replaceChildren(...(rows.length ? rows : [h('p', { class: 'empty', text: 'No versions yet. Click Save version to keep a snapshot you can compare against.' })]));
  }

  async function openView(n) {
    await loadVersion(n);
    state.mode = 'view';
    state.viewVersion = n;
    state.selection.clear();
    closeComment();
    renderChrome();
    fit(versionElements(n));
    render();
  }

  async function openCompare(from, to) {
    if (from !== 'current') await loadVersion(from);
    if (to !== 'current') await loadVersion(to);
    state.mode = 'compare';
    state.compare = { from, to, layout: (state.compare && state.compare.layout) || 'overlay' };
    state.selection.clear();
    closeComment();
    selectTab('versions');
    renderChrome();
    applyLayout();
    const sides = compareSides();
    fit(sides.before.concat(sides.after));
    render();
  }

  function backToEdit() {
    state.mode = 'edit';
    state.compare = null;
    state.viewVersion = null;
    renderChrome();
    applyLayout();
    render();
  }

  function applyLayout() {
    const split = state.mode === 'compare' && state.compare.layout === 'side';
    $('pane-b').hidden = !split;
    $('label-a').hidden = !split;
    $('canvases').classList.toggle('split', split);
    if (split) {
      $('label-a').textContent = refLabel(state.compare.from);
      $('label-b').textContent = refLabel(state.compare.to);
    }
  }

  function refLabel(ref) {
    return ref === 'current' ? 'Current drawing' : `v${ref}`;
  }

  function versionSelect(value, onChange) {
    const select = h('select', null,
      h('option', { value: 'current', text: 'Current drawing' }),
      ...state.versions.slice().reverse().map((v) => h('option', { value: v.n, text: `v${v.n} · ${who(v.author)} · ${v.message}` })));
    select.value = String(value);
    select.addEventListener('change', () => onChange(select.value === 'current' ? 'current' : Number(select.value)));
    return select;
  }

  function renderModeBar() {
    const bar = $('mode-bar');
    if (state.mode === 'edit') {
      bar.hidden = true;
      svg.classList.remove('readonly');
      return;
    }
    svg.classList.add('readonly');
    bar.hidden = false;
    if (state.mode === 'view') {
      const v = state.versions.find((x) => x.n === state.viewVersion);
      bar.replaceChildren(
        h('strong', { text: `Viewing v${v.n}` }),
        h('span', { class: 'muted', text: `${who(v.author)} · ${v.message}` }),
        h('span', { class: 'spacer' }),
        h('button', { class: 'small', text: 'Compare with current', onclick: () => openCompare(v.n, 'current') }),
        h('button', { class: 'small', text: 'Restore this version', onclick: async () => {
          await api('POST', `${base}/versions/${v.n}/restore`);
          backToEdit();
          refresh();
        } }),
        h('button', { class: 'small primary', text: 'Back to drawing', onclick: backToEdit }));
      return;
    }
    const c = state.compare;
    const layout = h('div', { class: 'segmented' },
      ...[['overlay', 'Overlay'], ['side', 'Side by side']].map(([value, label]) => h('button', {
        class: `small${c.layout === value ? ' active' : ''}`, text: label,
        onclick: () => {
          c.layout = value;
          renderModeBar();
          applyLayout();
          const sides = compareSides();
          fit(sides.before.concat(sides.after));
          render();
        },
      })));
    bar.replaceChildren(
      h('strong', { text: 'Compare' }),
      versionSelect(c.from, (v) => openCompare(v, c.to)),
      h('span', { text: '→' }),
      versionSelect(c.to, (v) => openCompare(c.from, v)),
      layout,
      h('span', { id: 'compare-summary', class: 'muted' }),
      h('span', { class: 'legend' },
        h('i', { class: 'lg added' }), 'added', h('i', { class: 'lg changed' }), 'changed', h('i', { class: 'lg removed' }), 'removed'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'small primary', text: 'Back to drawing', onclick: backToEdit }));
  }

  function selectTab(name) {
    for (const btn of document.querySelectorAll('[data-tab]')) btn.classList.toggle('active', btn.dataset.tab === name);
    $('tab-comments').hidden = name !== 'comments';
    if ($('tab-layers')) $('tab-layers').hidden = name !== 'layers';
    $('tab-versions').hidden = name !== 'versions';
  }

  // ---------- text editing ----------

  function openText(x, y, el) {
    textEdit = { x, y, el };
    const ed = $('text-editor');
    ed.hidden = false;
    ed.value = el ? el.text || '' : '';
    ed.style.color = el ? el.color : state.color;
    ed.style.fontFamily = S.fontStack(el ? el.fontFamily : state.fontFamily);
    positionTextEditor();
    ed.focus();
    ed.select();
  }

  function positionTextEditor() {
    if (!textEdit) return;
    const ed = $('text-editor');
    const el = textEdit.el;
    const baseSize = el && el.fontSize ? el.fontSize : (el ? 16 : state.fontSize);
    const fontSize = baseSize * state.view.zoom;
    ed.style.fontSize = `${fontSize}px`;
    if (el && (el.type === 'line' || el.type === 'arrow')) {
      const mid = S.connectorGeometry(el).mid;
      const [sx, sy] = toScreen(mid[0], mid[1]);
      ed.style.left = `${sx - 80}px`;
      ed.style.top = `${sy - fontSize * 0.7}px`;
      ed.style.width = '160px';
      ed.style.textAlign = 'center';
    } else if (el && el.type === 'frame') {
      const [sx, sy] = toScreen(el.x, el.y - 24);
      ed.style.left = `${sx}px`;
      ed.style.top = `${sy}px`;
      ed.style.width = `${Math.max(140, el.w * state.view.zoom * 0.5)}px`;
      ed.style.textAlign = 'left';
    } else if (el && el.type !== 'text') {
      const [sx, sy] = toScreen(el.x, el.y);
      ed.style.left = `${sx}px`;
      ed.style.top = `${sy + (el.h * state.view.zoom) / 2 - fontSize * 0.8}px`;
      ed.style.width = `${el.w * state.view.zoom}px`;
      ed.style.textAlign = el.textAlign || 'center';
    } else {
      const [sx, sy] = toScreen(el ? el.x : textEdit.x, el ? el.y : textEdit.y);
      ed.style.left = `${sx}px`;
      ed.style.top = `${sy}px`;
      ed.style.width = `${Math.max(160, ed.value.split('\n').reduce((m, l) => Math.max(m, l.length), 0) * fontSize * 0.62 + 30)}px`;
      ed.style.textAlign = (el && el.textAlign) || state.textAlign || 'left';
    }
    ed.rows = Math.max(1, ed.value.split('\n').length);
  }

  function finishText(save) {
    if (!textEdit) return;
    const ed = $('text-editor');
    const { x, y, el } = textEdit;
    textEdit = null;
    ed.hidden = true;
    if (!save) return;
    const value = ed.value.replace(/\s+$/, '');
    if (el) {
      if (value === (el.text || '')) return;
      if (el.type === 'text' && !value.trim()) change([{ op: 'delete', id: el.id }]);
      else {
        const set = { text: value || null };
        if (value && !el.text && state.fontFamily !== S.DEFAULT_FONT) set.fontFamily = state.fontFamily;
        change([{ op: 'update', id: el.id, set }]);
      }
    } else if (value.trim()) {
      addElement({
        type: 'text',
        x,
        y,
        text: value,
        color: state.color,
        fontSize: state.fontSize,
        fontFamily: state.fontFamily,
        textAlign: state.textAlign,
        opacity: state.opacity,
      });
    }
  }

  // ---------- snapping, clipboard & context menu ----------

  const GRID_SIZE = 24;
  const CLIP_KEY = 'imagination.clipboard';
  let lastPointerWorld = null;

  function snapCoord(v) {
    return state.snapGrid ? Math.round(v / GRID_SIZE) * GRID_SIZE : Math.round(v);
  }

  function snapPoint(x, y) {
    return [snapCoord(x), snapCoord(y)];
  }

  function constrainAngle(sx, sy, x, y) {
    const dx = x - sx;
    const dy = y - sy;
    const dist = Math.hypot(dx, dy);
    if (!dist) return [x, y];
    const step = Math.PI / 12; // 15 degrees
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    return [Math.round((sx + Math.cos(angle) * dist) * 10) / 10, Math.round((sy + Math.sin(angle) * dist) * 10) / 10];
  }

  function computeSmartGuides(movingBox, others, tol) {
    const guides = [];
    let snapDx = 0;
    let snapDy = 0;
    let bestX = tol;
    let bestY = tol;
    const mXs = [movingBox.x, movingBox.x + movingBox.w / 2, movingBox.x + movingBox.w];
    const mYs = [movingBox.y, movingBox.y + movingBox.h / 2, movingBox.y + movingBox.h];
    let matchX = null;
    let matchY = null;
    for (const other of others) {
      const ob = S.bbox(other);
      const oXs = [ob.x, ob.x + ob.w / 2, ob.x + ob.w];
      const oYs = [ob.y, ob.y + ob.h / 2, ob.y + ob.h];
      for (const mx of mXs) {
        for (const ox of oXs) {
          const d = ox - mx;
          if (Math.abs(d) < bestX) {
            bestX = Math.abs(d);
            snapDx = d;
            matchX = { pos: ox, min: Math.min(movingBox.y, ob.y) - 20, max: Math.max(movingBox.y + movingBox.h, ob.y + ob.h) + 20 };
          }
        }
      }
      for (const my of mYs) {
        for (const oy of oYs) {
          const d = oy - my;
          if (Math.abs(d) < bestY) {
            bestY = Math.abs(d);
            snapDy = d;
            matchY = { pos: oy, min: Math.min(movingBox.x, ob.x) - 20, max: Math.max(movingBox.x + movingBox.w, ob.x + ob.w) + 20 };
          }
        }
      }
    }
    if (matchX) guides.push({ axis: 'x', ...matchX });
    if (matchY) guides.push({ axis: 'y', ...matchY });
    return { dx: snapDx, dy: snapDy, guides };
  }

  function writeClipboard(els) {
    if (!els.length) return;
    const payload = JSON.stringify({ imagination: 1, elements: els });
    try {
      localStorage.setItem(CLIP_KEY, payload);
    } catch {
      // ignore storage errors
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(payload).catch(() => {});
    }
  }

  function copySelection() {
    const els = selectedElements();
    if (!els.length) return;
    writeClipboard(els);
    toast(`Copied ${els.length} element${els.length === 1 ? '' : 's'}`);
  }

  function cutSelection() {
    const els = selectedElements();
    if (!els.length) return;
    writeClipboard(els);
    deleteSelection();
  }

  function pasteElements(items, targetPos) {
    if (!items || !items.length || state.mode !== 'edit') return;
    const boxes = items.map(S.bbox);
    const union = S.unionBBox(boxes);
    let dx = 20;
    let dy = 20;
    if (targetPos && union) {
      dx = Math.round(targetPos[0] - (union.x + union.w / 2));
      dy = Math.round(targetPos[1] - (union.y + union.h / 2));
    }
    const layer = activeDrawableLayer();
    if (!layer) {
      toast('Unlock or show a layer before pasting.');
      return;
    }
    const copies = items.map((el) => S.normalizeElement(Object.assign(S.translate(el, dx, dy), { id: undefined, seed: undefined, layerId: layer.id })));
    commit(copies.map((element) => ({ op: 'add', element })), copies.map((el) => ({ op: 'delete', id: el.id })));
    setTool('select');
    state.selection = new Set(copies.map((e) => e.id));
    render();
  }

  function pasteFromLocal(targetPos) {
    try {
      const raw = localStorage.getItem(CLIP_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      if (data && data.imagination === 1 && Array.isArray(data.elements) && data.elements.length) {
        pasteElements(data.elements, targetPos);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  function onPaste(evt) {
    if (state.mode !== 'edit' || typing(evt)) return;
    const items = evt.clipboardData && evt.clipboardData.items;
    if (items) {
      for (const it of items) {
        if (it.kind === 'file' && it.type.startsWith('image/')) {
          evt.preventDefault();
          const file = it.getAsFile();
          if (file) uploadAndPlaceImage(file, lastPointerWorld).catch((err) => toast(err.message));
          return;
        }
      }
    }
    const text = evt.clipboardData && evt.clipboardData.getData('text/plain');
    if (text) {
      try {
        const data = JSON.parse(text);
        if (data && data.imagination === 1 && Array.isArray(data.elements)) {
          evt.preventDefault();
          pasteElements(data.elements, lastPointerWorld);
          return;
        }
      } catch {
        // plain text paste below
      }
      if (text.trim()) {
        evt.preventDefault();
        const s = size(svg);
        const pos = lastPointerWorld || [state.view.x + s.w / state.view.zoom / 2 - 60, state.view.y + s.h / state.view.zoom / 2];
        const el = addElement({
          type: 'text',
          x: Math.round(pos[0]),
          y: Math.round(pos[1]),
          text: text.trim().slice(0, 2000),
          color: state.color,
          fontSize: state.fontSize,
          fontFamily: state.fontFamily,
          textAlign: state.textAlign,
          opacity: state.opacity,
        });
        setTool('select');
        state.selection = new Set([el.id]);
        render();
        return;
      }
    }
    if (pasteFromLocal(lastPointerWorld)) evt.preventDefault();
  }

  function closeContextMenu() {
    const menu = $('context-menu');
    if (menu) menu.hidden = true;
  }

  function openContextMenu(evt) {
    if (state.mode !== 'edit') return;
    evt.preventDefault();
    const [wx, wy] = toWorld(evt, svg);
    lastPointerWorld = [wx, wy];
    const hit = S.topHit(editableElements(), wx, wy, 4 / state.view.zoom);
    if (hit && !state.selection.has(hit.id)) {
      state.tool = 'select';
      state.selection = new Set([hit.id]);
      renderTools();
      render();
    }
    const hasSel = state.selection.size > 0;
    const item = (label, shortcut, fn, { disabled, danger } = {}) => h('button', {
      type: 'button',
      class: danger ? 'danger' : '',
      disabled: Boolean(disabled),
      onclick: () => {
        closeContextMenu();
        fn();
      },
    }, h('span', { text: label }), shortcut ? h('span', { class: 'ctx-key', text: shortcut }) : null);

    const items = [];
    if (hasSel) {
      const sel = selectedElements();
      const anyLocked = sel.some((e) => e.locked);
      const anyGrouped = sel.some((e) => e.groupId);
      items.push(
        item('Copy', '⌘C', copySelection),
        item('Cut', '⌘X', cutSelection),
        item('Duplicate', '⌘D', duplicateSelection),
        h('hr'),
        ...(sel.length >= 2 ? [item('Group', '⌘G', groupSelection)] : []),
        ...(anyGrouped ? [item('Ungroup', '⇧⌘G', ungroupSelection)] : []),
        item(anyLocked ? 'Unlock' : 'Lock', '⌘L', toggleLockSelection),
        h('hr'),
        item('Bring to front', '', () => change(selectedElements().map((e) => ({ op: 'reorder', id: e.id, to: 'front' })))),
        item('Bring forward', '', () => change(selectedElements().slice().reverse().map((e) => ({ op: 'reorder', id: e.id, to: 'forward' })))),
        item('Send backward', '', () => change(selectedElements().map((e) => ({ op: 'reorder', id: e.id, to: 'backward' })))),
        item('Send to back', '', () => change(selectedElements().slice().reverse().map((e) => ({ op: 'reorder', id: e.id, to: 'back' })))),
        h('hr'),
        item('Add comment here', 'C', () => openComment(wx, wy)),
        item('Delete', '⌫', deleteSelection, { danger: true }),
      );
    } else {
      items.push(
        item('Paste', '⌘V', () => pasteFromLocal([wx, wy])),
        item('Select all', '⌘A', () => {
          setTool('select');
          state.selection = new Set(editableElements().map((e) => e.id));
          render();
        }),
        h('hr'),
        item('Add comment here', 'C', () => openComment(wx, wy)),
      );
    }
    const menu = $('context-menu');
    menu.replaceChildren(...items);
    menu.hidden = false;
    const st = stage.getBoundingClientRect();
    const left = Math.min(evt.clientX - st.left, stage.clientWidth - menu.offsetWidth - 8);
    const top = Math.min(evt.clientY - st.top, stage.clientHeight - menu.offsetHeight - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
  }

  function duplicateSelection() {
    if (!state.selection.size) return;
    const copies = selectedElements().map((el) => S.normalizeElement(Object.assign(S.translate(el, 20, 20), { id: undefined, seed: undefined })));
    commit(copies.map((element) => ({ op: 'add', element })), copies.map((el) => ({ op: 'delete', id: el.id })));
    state.selection = new Set(copies.map((e) => e.id));
    render();
  }

  // ---------- pointer interaction ----------

  function handleAt(x, y) {
    if (state.selection.size !== 1) return null;
    const el = state.elements.find((e) => state.selection.has(e.id));
    if (!el || el.locked) return null;
    const r = 8 / state.view.zoom;
    if (RESIZABLE_BOX.has(el.type)) {
      for (const hd of boxHandles(el)) {
        if (Math.abs(x - hd.x) <= r && Math.abs(y - hd.y) <= r) return { mode: 'box', el, handle: hd.kind };
      }
    } else if ((el.type === 'line' || el.type === 'arrow') && el.points && el.points.length >= 2) {
      const ends = [0, el.points.length - 1];
      for (const idx of ends) {
        const [px, py] = el.points[idx];
        if (Math.hypot(x - px, y - py) <= r) return { mode: 'point', el, index: idx };
      }
    }
    return null;
  }

  function resizeBox(el, handle, x, y, keepRatio) {
    let x1 = el.x;
    let y1 = el.y;
    let x2 = el.x + el.w;
    let y2 = el.y + el.h;
    const sx = state.snapGrid ? snapCoord(x) : Math.round(x);
    const sy = state.snapGrid ? snapCoord(y) : Math.round(y);
    if (handle.includes('w')) x1 = sx;
    if (handle.includes('e')) x2 = sx;
    if (handle.includes('n')) y1 = sy;
    if (handle.includes('s')) y2 = sy;
    if (keepRatio && handle.length === 2) {
      const ratio = el.h ? el.w / el.h : 1;
      const ax = handle.includes('w') ? x2 : x1;
      const ay = handle.includes('n') ? y2 : y1;
      const rawW = Math.abs(sx - ax);
      const rawH = Math.abs(sy - ay);
      const sideH = Math.max(10, rawW / ratio > rawH ? rawW / ratio : rawH);
      const sideW = Math.max(10, sideH * ratio);
      const signX = sx >= ax ? 1 : -1;
      const signY = sy >= ay ? 1 : -1;
      x1 = Math.min(ax, ax + signX * sideW);
      x2 = Math.max(ax, ax + signX * sideW);
      y1 = Math.min(ay, ay + signY * sideH);
      y2 = Math.max(ay, ay + signY * sideH);
    }
    let nx = Math.min(x1, x2);
    let ny = Math.min(y1, y2);
    let nw = Math.max(10, Math.round(Math.abs(x2 - x1)));
    let nh = Math.max(10, Math.round(Math.abs(y2 - y1)));
    return Object.assign({}, el, { x: Math.round(nx), y: Math.round(ny), w: nw, h: nh });
  }

  function onPointerDown(evt) {
    closeContextMenu();
    if (evt.button === 2) return;
    if (textEdit) finishText(true);
    const target = evt.currentTarget;
    const [x, y] = toWorld(evt, target);
    lastPointerWorld = [x, y];
    const pin = evt.target.closest && evt.target.closest('[data-comment]');
    if (pin && pin.dataset.comment !== 'new' && state.mode === 'edit' && state.tool !== 'hand' && !spaceHeld) {
      focusComment(pin.dataset.comment, false);
      return;
    }
    const tool = spaceHeld || evt.button === 1 || state.mode !== 'edit' ? 'hand' : state.tool;
    target.setPointerCapture(evt.pointerId);
    const tolerance = 4 / state.view.zoom;
    if (tool === 'hand') {
      gesture = { kind: 'pan', cx: evt.clientX, cy: evt.clientY, vx: state.view.x, vy: state.view.y };
    } else if (tool === 'select') {
      const handle = handleAt(x, y);
      if (handle) {
        if (handle.mode === 'box') {
          gesture = { kind: 'resize', id: handle.el.id, el: handle.el, handle: handle.handle, start: [x, y] };
        } else {
          gesture = { kind: 'point', id: handle.el.id, el: handle.el, index: handle.index, start: [x, y] };
        }
        return;
      }
      const hit = S.topHit(editableElements(), x, y, tolerance);
      if (hit) {
        const groupIds = evt.altKey ? [hit.id] : expandGroupIds(hit);
        if (evt.shiftKey) {
          if (state.selection.has(hit.id)) groupIds.forEach((id) => state.selection.delete(id));
          else groupIds.forEach((id) => state.selection.add(id));
        } else if (!state.selection.has(hit.id)) {
          state.selection = new Set(groupIds);
        }
        const movable = selectedElements().filter((e) => !e.locked);
        if (movable.length) {
          const moveBox = S.unionBBox(movable.map(S.bbox));
          gesture = { kind: 'move', start: [x, y], dx: 0, dy: 0, baseBox: moveBox, guides: [] };
        }
      } else {
        if (!evt.shiftKey) state.selection.clear();
        gesture = { kind: 'marquee', start: [x, y], end: [x, y], additive: evt.shiftKey };
      }
    } else if (tool === 'pen') {
      gesture = { kind: 'draw', draft: { id: 'draft', type: 'freehand', points: [[x, y], [x, y]], color: state.color, strokeWidth: state.width, strokeStyle: state.strokeStyle, opacity: state.opacity, seed: 1 } };
    } else if (tool === 'highlighter') {
      const hlColor = state.color === S.DEFAULT_COLOR ? '#fcc419' : state.color;
      gesture = { kind: 'draw', draft: { id: 'draft', type: 'freehand', points: [[x, y], [x, y]], color: hlColor, strokeWidth: 16, opacity: 0.38, seed: 1 } };
    } else if (S.BOX_TYPES.has(tool)) {
      const start = state.snapGrid ? snapPoint(x, y) : [x, y];
      gesture = { kind: 'shape', start, draft: null, type: tool };
    } else if (tool === 'line' || tool === 'arrow') {
      const startBind = !evt.altKey ? bindTargetAt(x, y) : null;
      const start = state.snapGrid ? snapPoint(x, y) : [x, y];
      gesture = { kind: 'shape', start, draft: null, type: tool, startBind, bindTarget: startBind };
    } else if (tool === 'text') {
      const hit = S.topHit(editableElements(), x, y, tolerance);
      target.releasePointerCapture(evt.pointerId);
      evt.preventDefault();
      if (hit && TEXT_CAPABLE.has(hit.type)) openText(x, y, hit);
      else openText(snapCoord(x), snapCoord(y), null);
      return;
    } else if (tool === 'comment') {
      target.releasePointerCapture(evt.pointerId);
      evt.preventDefault();
      openComment(x, y);
      return;
    } else if (tool === 'eraser') {
      gesture = { kind: 'erase', hits: new Set() };
      const hit = S.topHit(editableElements().filter((e) => !e.locked), x, y, 6 / state.view.zoom);
      if (hit) gesture.hits.add(hit.id);
    }
    render();
  }

  function onPointerMove(evt) {
    const [rawX, rawY] = toWorld(evt, evt.currentTarget);
    lastPointerWorld = [rawX, rawY];
    if (!gesture) return;
    const [x, y] = [rawX, rawY];
    if (gesture.kind === 'pan') {
      state.view.x = gesture.vx - (evt.clientX - gesture.cx) / state.view.zoom;
      state.view.y = gesture.vy - (evt.clientY - gesture.cy) / state.view.zoom;
      applyView();
      return;
    }
    if (gesture.kind === 'draw') {
      const pts = gesture.draft.points;
      const last = pts[pts.length - 1];
      if (Math.hypot(x - last[0], y - last[1]) * state.view.zoom >= 2.5) pts.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
      renderOverlay(state.elements);
      return;
    }
    if (gesture.kind === 'shape') {
      const [sx, sy] = gesture.start;
      let ex = state.snapGrid ? snapCoord(x) : x;
      let ey = state.snapGrid ? snapCoord(y) : y;
      if (S.BOX_TYPES.has(gesture.type)) {
        if (evt.shiftKey) {
          const side = Math.max(Math.abs(ex - sx), Math.abs(ey - sy));
          ex = sx + (ex >= sx ? side : -side);
          ey = sy + (ey >= sy ? side : -side);
        }
        gesture.draft = {
          id: 'draft',
          type: gesture.type,
          x: Math.min(sx, ex),
          y: Math.min(sy, ey),
          w: Math.abs(ex - sx),
          h: Math.abs(ey - sy),
          color: state.color,
          strokeWidth: gesture.type === 'frame' ? 1.5 : state.width,
          strokeStyle: state.strokeStyle,
          fill: state.fill || undefined,
          fillStyle: state.fill ? state.fillStyle : undefined,
          roughness: gesture.type === 'frame' ? 0 : state.roughness,
          radius: (gesture.type === 'rect' || gesture.type === 'frame') ? state.radius : undefined,
          text: gesture.type === 'frame' ? 'Frame' : undefined,
          opacity: state.opacity,
          seed: gesture.seed || (gesture.seed = S.newSeed()),
        };
      } else {
        if (evt.shiftKey) [ex, ey] = constrainAngle(sx, sy, ex, ey);
        const endBind = !evt.altKey ? bindTargetAt(ex, ey) : null;
        gesture.bindTarget = endBind;
        const p0 = gesture.startBind ? S.anchorOnElement(gesture.startBind, [ex, ey]) : [sx, sy];
        const p1 = endBind && (!gesture.startBind || endBind.id !== gesture.startBind.id) ? S.anchorOnElement(endBind, p0) : [ex, ey];
        gesture.draft = {
          id: 'draft',
          type: gesture.type,
          points: [p0, p1],
          color: state.color,
          strokeWidth: state.width,
          strokeStyle: state.strokeStyle,
          connector: state.connector,
          arrowStart: state.arrowStart,
          arrowEnd: gesture.type === 'arrow' ? state.arrowEnd : 'none',
          startBinding: gesture.startBind ? { elementId: gesture.startBind.id } : undefined,
          endBinding: endBind && (!gesture.startBind || endBind.id !== gesture.startBind.id) ? { elementId: endBind.id } : undefined,
          roughness: state.roughness,
          opacity: state.opacity,
          seed: gesture.seed || (gesture.seed = S.newSeed()),
        };
      }
      renderOverlay(state.elements);
      return;
    }
    if (gesture.kind === 'move') {
      let dx = Math.round(x - gesture.start[0]);
      let dy = Math.round(y - gesture.start[1]);
      if (evt.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      gesture.guides = [];
      if (state.snapGrid && gesture.baseBox) {
        dx = snapCoord(gesture.baseBox.x + dx) - gesture.baseBox.x;
        dy = snapCoord(gesture.baseBox.y + dy) - gesture.baseBox.y;
      } else if (!evt.altKey && gesture.baseBox) {
        const moved = { x: gesture.baseBox.x + dx, y: gesture.baseBox.y + dy, w: gesture.baseBox.w, h: gesture.baseBox.h };
        const others = visibleElements().filter((e) => !state.selection.has(e.id));
        const snap = computeSmartGuides(moved, others, 6 / state.view.zoom);
        dx = Math.round((dx + snap.dx) * 10) / 10;
        dy = Math.round((dy + snap.dy) * 10) / 10;
        gesture.guides = snap.guides;
      }
      gesture.dx = dx;
      gesture.dy = dy;
      render();
      return;
    }
    if (gesture.kind === 'resize') {
      gesture.preview = resizeBox(gesture.el, gesture.handle, x, y, evt.shiftKey);
      render();
      return;
    }
    if (gesture.kind === 'point') {
      const pts = gesture.el.points.map((p) => p.slice());
      let px = state.snapGrid ? snapCoord(x) : Math.round(x * 10) / 10;
      let py = state.snapGrid ? snapCoord(y) : Math.round(y * 10) / 10;
      const adj = pts[gesture.index === 0 ? 1 : pts.length - 2];
      if (evt.shiftKey) [px, py] = constrainAngle(adj[0], adj[1], px, py);
      const target = !evt.altKey ? bindTargetAt(px, py, gesture.el.id) : null;
      gesture.bindTarget = target;
      if (target) [px, py] = S.anchorOnElement(target, adj);
      pts[gesture.index] = [px, py];
      const patch = { points: pts };
      if (gesture.index === 0) patch.startBinding = target ? { elementId: target.id } : undefined;
      else patch.endBinding = target ? { elementId: target.id } : undefined;
      gesture.preview = Object.assign({}, gesture.el, patch);
      if (gesture.index === 0 && !target) delete gesture.preview.startBinding;
      if (gesture.index !== 0 && !target) delete gesture.preview.endBinding;
      render();
      return;
    }
    if (gesture.kind === 'marquee') {
      gesture.end = [x, y];
      renderOverlay(state.elements);
      return;
    }
    if (gesture.kind === 'erase') {
      const hit = S.topHit(editableElements().filter((e) => !e.locked && !gesture.hits.has(e.id)), x, y, 6 / state.view.zoom);
      if (hit) {
        gesture.hits.add(hit.id);
        render();
      }
    }
  }

  function onPointerUp() {
    const g = gesture;
    gesture = null;
    if (!g) return;
    if (g.kind === 'draw') {
      if (g.draft.points.length > 2 || Math.hypot(g.draft.points[0][0] - g.draft.points[1][0], g.draft.points[0][1] - g.draft.points[1][1]) > 0) {
        addElement(Object.assign({}, g.draft, { id: undefined, seed: undefined }));
      } else {
        const [px, py] = g.draft.points[0];
        addElement(Object.assign({}, g.draft, { id: undefined, seed: undefined, points: [[px, py], [px + 0.5, py + 0.5]] }));
      }
    } else if (g.kind === 'shape' && g.draft) {
      const big = g.draft.points ? Math.hypot(g.draft.points[1][0] - g.draft.points[0][0], g.draft.points[1][1] - g.draft.points[0][1]) > 4 : g.draft.w > 4 && g.draft.h > 4;
      if (big) {
        const el = addElement(Object.assign({}, g.draft, { id: undefined }));
        if (el.type === 'rect' || el.type === 'ellipse') state.lastShape = el.id;
      }
    } else if (g.kind === 'move' && (g.dx || g.dy)) {
      const movable = selectedElements().filter((e) => !e.locked);
      if (movable.length) change(movable.map((e) => ({ op: 'move', id: e.id, dx: g.dx, dy: g.dy })));
    } else if (g.kind === 'resize' && g.preview) {
      change([{ op: 'update', id: g.id, set: { x: g.preview.x, y: g.preview.y, w: g.preview.w, h: g.preview.h } }]);
    } else if (g.kind === 'point' && g.preview) {
      const set = { points: g.preview.points };
      if (g.index === 0) set.startBinding = g.preview.startBinding || null;
      else set.endBinding = g.preview.endBinding || null;
      change([{ op: 'update', id: g.id, set }]);
    } else if (g.kind === 'marquee') {
      const box = normRect(g.start, g.end);
      if (box.w > 2 || box.h > 2) {
        for (const el of editableElements()) {
          const b = S.bbox(el);
          if (!(b.x + b.w < box.x || b.x > box.x + box.w || b.y + b.h < box.y || b.y > box.y + box.h)) state.selection.add(el.id);
        }
      }
    } else if (g.kind === 'erase' && g.hits.size) {
      change([...g.hits].map((id) => ({ op: 'delete', id })));
    }
    render();
    if (refreshWanted) {
      refreshWanted = false;
      refresh();
    }
  }

  function onDoubleClick(evt) {
    if (state.mode !== 'edit' || state.tool !== 'select') return;
    const [x, y] = toWorld(evt);
    const hit = S.topHit(editableElements(), x, y, 4 / state.view.zoom);
    if (hit && TEXT_CAPABLE.has(hit.type)) openText(x, y, hit);
    else if (!hit) openText(x, y, null);
  }

  function onWheel(evt) {
    evt.preventDefault();
    if (evt.ctrlKey || evt.metaKey) {
      zoomAt(Math.exp(-evt.deltaY * 0.01), evt.clientX, evt.clientY);
    } else {
      state.view.x += evt.deltaX / state.view.zoom;
      state.view.y += evt.deltaY / state.view.zoom;
      applyView();
    }
  }

  function typing(evt) {
    const t = evt.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  function onKeyDown(evt) {
    const mod = evt.metaKey || evt.ctrlKey;
    if (mod && evt.key.toLowerCase() === 's') {
      evt.preventDefault();
      $('save-form').requestSubmit();
      return;
    }
    if (typing(evt)) return;
    if (mod && evt.key.toLowerCase() === 'z') {
      evt.preventDefault();
      if (state.mode === 'edit') (evt.shiftKey ? redo : undo)();
      return;
    }
    if (mod && evt.key === '0') {
      evt.preventDefault();
      fit();
      return;
    }
    if (mod && (evt.key === '=' || evt.key === '+' || evt.key === '-')) {
      evt.preventDefault();
      const s = size(svg);
      zoomAt(evt.key === '-' ? 1 / 1.2 : 1.2, s.left + s.w / 2, s.top + s.h / 2);
      return;
    }
    if (mod && evt.key.toLowerCase() === 'a' && state.mode === 'edit') {
      evt.preventDefault();
      setTool('select');
      state.selection = new Set(editableElements().map((e) => e.id));
      render();
      return;
    }
    if (mod && evt.key.toLowerCase() === 'c' && state.selection.size) {
      evt.preventDefault();
      copySelection();
      return;
    }
    if (mod && evt.key.toLowerCase() === 'x' && state.selection.size && state.mode === 'edit') {
      evt.preventDefault();
      cutSelection();
      return;
    }
    if (mod && evt.key.toLowerCase() === 'g' && state.selection.size && state.mode === 'edit') {
      evt.preventDefault();
      if (evt.shiftKey) ungroupSelection();
      else groupSelection();
      return;
    }
    if (mod && evt.key.toLowerCase() === 'l' && state.selection.size && state.mode === 'edit') {
      evt.preventDefault();
      toggleLockSelection();
      return;
    }
    if (mod && evt.key.toLowerCase() === 'd' && state.selection.size) {
      evt.preventDefault();
      duplicateSelection();
      return;
    }
    if (mod) return;
    if (evt.key === ' ') {
      if (!spaceHeld) {
        spaceHeld = true;
        renderTools();
      }
      evt.preventDefault();
      return;
    }
    if (evt.key === 'Escape') {
      closeContextMenu();
      if (!$('agent-panel').hidden) {
        closeAgent();
        return;
      }
      if (state.mode !== 'edit') backToEdit();
      state.selection.clear();
      closeComment();
      render();
      return;
    }
    if ((evt.key === 'Delete' || evt.key === 'Backspace') && state.mode === 'edit') {
      evt.preventDefault();
      deleteSelection();
      return;
    }
    if (evt.key.startsWith('Arrow') && state.selection.size && state.mode === 'edit') {
      evt.preventDefault();
      const movable = selectedElements().filter((e) => !e.locked);
      if (!movable.length) return;
      const step = evt.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[evt.key];
      change(movable.map((e) => ({ op: 'move', id: e.id, dx: d[0], dy: d[1] })));
      return;
    }
    if (evt.key === 'Enter' && state.selection.size === 1 && state.mode === 'edit') {
      const el = selectedElements()[0];
      if (TEXT_CAPABLE.has(el.type)) {
        evt.preventDefault();
        openText(el.x || 0, el.y || 0, el);
      }
      return;
    }
    const key = evt.key.toLowerCase();
    if (key === 'g') {
      state.snapGrid = !state.snapGrid;
      renderTools();
      return;
    }
    if (key === 'f') {
      state.fill = state.fill ? null : FILL_COLORS[4];
      restyleSelection({ fill: state.fill });
      renderSelectionPanel();
      return;
    }
    if (SHORTCUTS[key]) setTool(SHORTCUTS[key]);
  }

  function onKeyUp(evt) {
    if (evt.key === ' ') {
      spaceHeld = false;
      renderTools();
    }
  }

  // ---------- Agent ----------

  const MODE_KEY = 'imagination.agentMode';
  const PLACEHOLDER = {
    'sketch-comments': 'Extra instructions (optional), e.g. Try two variants of the header.',
    build: 'Extra instructions (optional), e.g. Put it under the settings section.',
  };
  let agentTimer = null;
  let repoList = null;
  let renderedModesFor = null;
  const seenPermissions = new Set();

  const agentInfo = () => (state.agent && state.agent.agentInfo) || null;
  const agentNameLabel = () => (agentInfo() && agentInfo().name) || 'Agent';
  const agentProduct = () => (agentInfo() && agentInfo().product) || agentNameLabel();
  const agentTask = () => document.querySelector('input[name="agent-task"]:checked').value;
  const agentMode = () => {
    const checked = document.querySelector('input[name="agent-mode"]:checked');
    return checked ? checked.value : (agentInfo() && agentInfo().defaultMode) || '';
  };

  function md(text) {
    const esc = (v) => S.escapeXml(v);
    const inline = (v) => esc(v).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    return String(text).split(/\n{2,}/).map((block) => {
      const lines = block.split('\n');
      if (lines.every((l) => /^\s*[-*]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*]\s+/, ''))}</li>`).join('')}</ul>`;
      return `<p>${lines.map(inline).join('<br>')}</p>`;
    }).join('');
  }

  function logHtml(entries) {
    const esc = (v) => S.escapeXml(v);
    return entries.map((e) => {
      if (e.t === 'tool') return `<li class="lg-tool"><span class="lg-name">${esc(e.name.replace(/^mcp__imagination__/, ''))}</span> ${esc(e.text)}</li>`;
      if (e.t === 'error') return `<li class="lg-error">${esc(e.text)}</li>`;
      if (e.t === 'result') return `<li class="lg-result">${md(e.text)}</li>`;
      if (e.t === 'info') return `<li class="lg-info">${esc(e.text)}</li>`;
      if (e.t === 'ask') return `<li class="lg-ask">${esc(e.text)}</li>`;
      return `<li class="lg-text">${md(e.text)}</li>`;
    }).join('');
  }

  function syncAgentModes() {
    const info = agentInfo();
    const box = $('agent-mode');
    if (!info) {
      box.hidden = true;
      return;
    }
    const sig = `${info.id}:${(info.modes || []).map((m) => m.id).join(',')}`;
    if (renderedModesFor === sig) return;
    renderedModesFor = sig;
    const modes = info.modes || [];
    box.hidden = modes.length < 2;
    let saved = null;
    try {
      saved = localStorage.getItem(`${MODE_KEY}.${info.id}`);
    } catch {
      saved = null;
    }
    const chosen = modes.some((m) => m.id === saved) ? saved : info.defaultMode;
    box.replaceChildren(...modes.map((m) => {
      const input = h('input', { type: 'radio', name: 'agent-mode', value: m.id });
      if (m.id === chosen) input.checked = true;
      return h('label', null, input, h('span', { text: m.label }));
    }));
  }

  function renderAgentButton() {
    const info = agentInfo();
    const btn = $('agent-button');
    if (!info) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    const c = state.agent;
    const running = c && c.status === 'running';
    const waiting = running && c.pending && c.pending.length > 0;
    const name = agentNameLabel();
    btn.textContent = waiting ? `${name} needs your approval` : running ? `${name} is working…` : `Send to ${name}`;
    btn.classList.toggle('is-waiting', Boolean(waiting));
    btn.classList.toggle('is-running', Boolean(running && !waiting));
  }

  function renderPermissions() {
    const c = state.agent;
    const pending = c && c.status === 'running' ? c.pending || [] : [];
    const box = $('agent-perms');
    const signature = pending.map((p) => p.id).join(',');
    if (box.dataset.signature === signature) return;
    box.dataset.signature = signature;
    box.replaceChildren(...pending.map((p) => h('div', { class: 'perm' },
      h('div', { class: 'perm-title', text: p.title }),
      h('code', { class: 'perm-detail', text: p.detail }),
      h('div', { class: 'row' },
        h('button', { class: 'small primary', text: 'Allow once', onclick: () => decide(p.id, 'allow') }),
        p.ruleLabel ? h('button', { class: 'small', text: p.ruleLabel, onclick: () => decide(p.id, 'allow-run') }) : null,
        h('span', { class: 'spacer' }),
        h('button', { class: 'small danger', text: 'Deny', onclick: () => decide(p.id, 'deny') })))));
    const fresh = pending.filter((p) => !seenPermissions.has(p.id));
    fresh.forEach((p) => seenPermissions.add(p.id));
    if (fresh.length) {
      openAgent();
      toast(`${agentNameLabel()} is waiting for your approval in the panel.`);
    }
  }

  async function decide(id, decision) {
    try {
      state.agent = await api('POST', `${base}/agent/permission`, { id, decision });
      renderAgent();
    } catch (err) {
      toast(err.message);
    }
  }

  function agentHint() {
    const name = agentNameLabel();
    if (agentTask() === 'build') {
      if (!repoList) return 'Loading repositories from redline…';
      return $('agent-repo').value ? `${name} will build this sketch in the repository you picked.` : 'Pick a repository.';
    }
    const open = state.comments.filter((c) => !isResolved(c));
    if (!open.length) return 'Add a comment first: pick the Comment tool (C) and click the sketch.';
    const flagged = open.filter((c) => isAgent(c.author)).length;
    return `${open.length} open comment${open.length === 1 ? '' : 's'}${flagged ? ` (${flagged} from agents)` : ''} will be sent.`;
  }

  function renderAgent() {
    syncAgentModes();
    renderAgentButton();
    const info = agentInfo();
    if (!info || $('agent-panel').hidden) return;
    $('agent-title').textContent = agentProduct();
    $('agent-panel').setAttribute('aria-label', agentProduct());
    const c = state.agent || { status: 'idle', log: [] };
    const running = c.status === 'running';
    const task = agentTask();
    const mode = agentMode();
    $('agent-form').hidden = running;
    $('agent-repo-field').hidden = task !== 'build';
    const help = info.help && info.help[task];
    $('agent-help').textContent = (help && (help[mode] || Object.values(help)[0])) || '';
    $('agent-instructions').placeholder = PLACEHOLDER[task];
    $('agent-hint').textContent = agentHint();
    const ready = task === 'build' ? Boolean($('agent-repo').value) : state.comments.some((x) => !isResolved(x));
    $('agent-start').disabled = !ready || running;
    $('agent-start').textContent = task === 'build' ? 'Build in redline' : 'Start';
    $('agent-status').textContent = { running: 'Working…', done: 'Finished', failed: 'Failed' }[c.status] || '';
    $('agent-status').className = `agent-status st-${c.status}`;
    renderPermissions();
    const log = $('agent-log');
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.innerHTML = logHtml(c.log || []);
    if (atBottom) log.scrollTop = log.scrollHeight;
    const actions = [];
    if (running) actions.push(h('button', { text: `Stop ${agentNameLabel()}`, onclick: () => api('POST', `${base}/agent/stop`).then((snap) => { state.agent = snap; renderAgent(); }, (err) => toast(err.message)) }));
    if (!running && c.status !== 'idle' && state.meta.head > 1) {
      actions.push(h('button', { class: 'primary', text: 'Compare with the version before', onclick: () => openCompare(Math.max(1, state.meta.head - 1), state.meta.head) }));
    }
    if (!running && info.costs && c.costUsd != null) actions.push(h('span', { class: 'muted', text: `Cost: $${c.costUsd.toFixed(2)}` }));
    $('agent-actions').replaceChildren(...actions);
  }

  async function loadRepos() {
    if (repoList) return;
    try {
      repoList = (await api('GET', '/api/redline/repos')).repos;
      const select = $('agent-repo');
      const source = state.meta.source && state.meta.source.root;
      select.replaceChildren(h('option', { value: '', text: 'Pick a repository' }),
        ...repoList.map((r) => h('option', { value: r.path, text: `${r.rel || r.name}${r.branch ? ` (${r.branch})` : ''}${r.changed ? ` · ${r.changed} changed` : ''}` })));
      if (source && repoList.some((r) => r.path === source)) select.value = source;
    } catch (err) {
      repoList = [];
      $('agent-repo').replaceChildren(h('option', { value: '', text: err.message }));
    }
    renderAgent();
  }

  function openAgent() {
    if (!agentInfo()) return;
    $('agent-panel').hidden = false;
    document.body.classList.add('has-drawer');
    if (agentTask() === 'build') loadRepos();
    renderAgent();
    render();
  }

  function closeAgent() {
    $('agent-panel').hidden = true;
    document.body.classList.remove('has-drawer');
    render();
  }

  async function startAgent() {
    const task = agentTask();
    const body = { instructions: $('agent-instructions').value, permissionMode: agentMode() };
    if (task === 'build') {
      const tab = window.open('', '_blank');
      try {
        const { url } = await api('POST', `${base}/build`, Object.assign(body, { repoPath: $('agent-repo').value }));
        if (tab) tab.location.href = url;
        toast(`${agentNameLabel()} is building the sketch. Follow it in the redline tab.`);
        $('agent-instructions').value = '';
      } catch (err) {
        if (tab) tab.close();
        toast(err.message);
      }
      return;
    }
    try {
      state.agent = await api('POST', `${base}/agent/start`, body);
      $('agent-instructions').value = '';
      renderAgent();
      watchAgent();
    } catch (err) {
      toast(err.message);
    }
  }

  function watchAgent() {
    clearTimeout(agentTimer);
    agentTimer = setTimeout(async () => {
      try {
        const prev = state.agent && state.agent.status;
        state.agent = await api('GET', `${base}/agent`);
        renderAgent();
        if (state.agent.status === 'running') watchAgent();
        else if (prev === 'running') toast(state.agent.status === 'done' ? `${agentNameLabel()} finished. Check its versions and replies.` : `${agentNameLabel()} stopped before finishing.`);
      } catch {
        watchAgent();
      }
    }, 1500);
  }

  function initAgent() {
    $('agent-button').addEventListener('click', () => ($('agent-panel').hidden ? openAgent() : closeAgent()));
    $('agent-close').addEventListener('click', closeAgent);
    $('agent-start').addEventListener('click', startAgent);
    $('agent-task').addEventListener('change', () => {
      if (agentTask() === 'build') loadRepos();
      renderAgent();
    });
    $('agent-repo').addEventListener('change', renderAgent);
    $('agent-mode').addEventListener('change', () => {
      const info = agentInfo();
      if (info) {
        try {
          localStorage.setItem(`${MODE_KEY}.${info.id}`, agentMode());
        } catch {
          // per-browser convenience only
        }
      }
      renderAgent();
    });
  }

  // ---------- wiring ----------

  function wire() {
    for (const target of [svg, svgB]) {
      target.addEventListener('pointerdown', onPointerDown);
      target.addEventListener('pointermove', onPointerMove);
      target.addEventListener('pointerup', onPointerUp);
      target.addEventListener('pointercancel', onPointerUp);
      target.addEventListener('wheel', onWheel, { passive: false });
    }
    svg.addEventListener('dblclick', onDoubleClick);
    svg.addEventListener('contextmenu', openContextMenu);
    svg.addEventListener('mousedown', (evt) => {
      if (textEdit || commentDraft) evt.preventDefault();
    });
    window.addEventListener('pointerdown', (evt) => {
      if (!evt.target.closest || !evt.target.closest('#context-menu')) closeContextMenu();
      if (!evt.target.closest || !evt.target.closest('.export-wrap')) {
        const em = $('export-menu');
        if (em) em.hidden = true;
      }
    });
    if ($('export-button')) {
      $('export-button').addEventListener('click', (e) => {
        e.stopPropagation();
        $('export-menu').hidden = !$('export-menu').hidden;
      });
      const slug = () => (state.meta && state.meta.title ? state.meta.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : 'sketch') || 'sketch';
      const downloadUrl = async (url, filename) => {
        $('export-menu').hidden = true;
        const res = await fetch(url, { headers: { 'X-Imagination-Token': window.Common.token } });
        if (!res.ok) throw new Error('Export failed');
        const blob = await res.blob();
        const href = URL.createObjectURL(blob);
        const a = h('a', { href, download: filename });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 5000);
      };
      $('export-png').addEventListener('click', () => downloadUrl(`${base}/export.png`, `${slug()}.png`).catch((err) => toast(err.message)));
      $('export-svg').addEventListener('click', () => downloadUrl(`${base}/export.svg`, `${slug()}.svg`).catch((err) => toast(err.message)));
      $('copy-png').addEventListener('click', async () => {
        $('export-menu').hidden = true;
        try {
          const res = await fetch(`${base}/export.png`, { headers: { 'X-Imagination-Token': window.Common.token } });
          const blob = await res.blob();
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          toast('Copied PNG to clipboard');
        } catch {
          toast('Clipboard image copy is not supported in this browser. Use Download PNG instead.');
        }
      });
    }
    window.addEventListener('paste', onPaste);
    if ($('image-upload') && $('image-file')) {
      $('image-upload').addEventListener('click', () => $('image-file').click());
      $('image-file').addEventListener('change', () => {
        const file = $('image-file').files && $('image-file').files[0];
        $('image-file').value = '';
        if (file) uploadAndPlaceImage(file, null).catch((err) => toast(err.message));
      });
    }
    stage.addEventListener('dragover', (evt) => {
      if (state.mode !== 'edit') return;
      if (evt.dataTransfer && [...evt.dataTransfer.types].includes('Files')) {
        evt.preventDefault();
        stage.classList.add('drag-over');
      }
    });
    stage.addEventListener('dragleave', (evt) => {
      if (evt.target === stage) stage.classList.remove('drag-over');
    });
    stage.addEventListener('drop', (evt) => {
      stage.classList.remove('drag-over');
      if (state.mode !== 'edit') return;
      const file = evt.dataTransfer && evt.dataTransfer.files && evt.dataTransfer.files[0];
      if (file && file.type.startsWith('image/')) {
        evt.preventDefault();
        const pos = toWorld(evt, svg);
        uploadAndPlaceImage(file, pos).catch((err) => toast(err.message));
      }
    });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('resize', () => render());

    const ed = $('text-editor');
    ed.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' && !evt.shiftKey) {
        evt.preventDefault();
        finishText(true);
      } else if (evt.key === 'Escape') {
        evt.preventDefault();
        finishText(false);
      }
      evt.stopPropagation();
    });
    ed.addEventListener('input', positionTextEditor);
    ed.addEventListener('blur', () => finishText(true));

    $('title').addEventListener('change', async () => {
      const title = $('title').value.trim();
      if (!title) {
        $('title').value = state.meta.title;
        return;
      }
      state.meta = await api('PATCH', base, { title });
      renderChrome();
    });
    $('title').addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter') $('title').blur();
    });

    $('save-form').addEventListener('submit', (evt) => {
      evt.preventDefault();
      if ($('save-button').disabled) return;
      const message = $('save-message').value.trim();
      $('save-message').value = '';
      queue(async () => {
        const { n } = await api('POST', `${base}/versions`, { message });
        lastVersionSeen = Math.max(lastVersionSeen, n);
        toast(`Saved v${n}`);
      }).then(refresh);
    });

    for (const btn of document.querySelectorAll('[data-tab]')) btn.addEventListener('click', () => selectTab(btn.dataset.tab));
    if ($('add-layer')) $('add-layer').addEventListener('click', addLayer);
    $('show-resolved').addEventListener('change', (evt) => {
      state.showResolved = evt.target.checked;
      renderComments();
      render();
    });

    events(`${base}/events`, (event) => {
      if (event.kind === 'draft' && event.source === clientId) return;
      if (event.kind === 'deleted') {
        location.href = '/';
        return;
      }
      if (state.versionCache && event.kind === 'version') delete state.versionCache[event.n];
      refresh();
    });
  }

  async function start() {
    buildToolbar();
    buildCommentPopover();
    initAgent();
    wire();
    renderTools();
    await refresh();
    await syncChain;
    state.agent = await api('GET', `${base}/agent`).catch(() => null);
    renderAgent();
    if (state.agent && state.agent.status === 'running') watchAgent();
    fit(state.elements);
    if (!state.elements.length) {
      const s = size(svg);
      state.view = { x: -s.w / 2, y: -s.h / 2, zoom: 1 };
    }
    render();
  }

  start();
})();
