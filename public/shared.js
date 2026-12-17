(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ImaginationShared = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TYPES = ['freehand', 'rect', 'ellipse', 'diamond', 'frame', 'image', 'line', 'arrow', 'text'];
  const POINT_TYPES = new Set(['freehand', 'line', 'arrow']);
  const BOX_TYPES = new Set(['rect', 'ellipse', 'diamond', 'frame', 'image']);
  const ASSET_RE = /^[a-z0-9_-]+\.(png|jpe?g|webp|gif)$/i;
  const CONNECTOR_STYLES = ['straight', 'elbow', 'curved'];
  const ARROW_HEADS = ['none', 'arrow', 'dot', 'diamond'];
  const FONTS = {
    hand: "'Chalkboard SE', 'Comic Sans MS', 'Marker Felt', cursive, sans-serif",
    sans: "'Helvetica Neue', -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif",
    mono: "Menlo, Consolas, 'SFMono-Regular', ui-monospace, monospace",
    serif: "Georgia, 'Times New Roman', serif",
  };
  const FONT_NAMES = Object.keys(FONTS);
  const DEFAULT_FONT = 'hand';
  const FONT = FONTS.hand;
  const TEXT_ALIGNS = ['left', 'center', 'right'];
  const STROKE_STYLES = ['solid', 'dashed', 'dotted'];
  const FILL_STYLES = ['hachure', 'solid', 'cross-hatch', 'dots'];
  const DEFAULT_COLOR = '#1e1e1e';
  const COMMENT_COLOR = '#dc2626';
  const DEFAULT_LAYER_ID = 'default';
  const ELEMENT_KEYS = [
    'id', 'type', 'x', 'y', 'w', 'h', 'points', 'text',
    'fontSize', 'fontFamily', 'textAlign',
    'color', 'fill', 'fillStyle', 'strokeWidth', 'strokeStyle',
    'connector', 'arrowStart', 'arrowEnd', 'startBinding', 'endBinding',
    'assetId', 'opacity', 'roughness', 'radius', 'layerId', 'groupId', 'locked', 'label', 'seed',
  ];

  function defaultLayers() {
    return [{ id: DEFAULT_LAYER_ID, name: 'Layer 1', visible: true, locked: false, opacity: 1 }];
  }

  function normalizeLayer(input, fallbackName) {
    if (!input || typeof input !== 'object') throw new Error('Layer must be an object');
    const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim().slice(0, 64) : newId('l');
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 80) : (fallbackName || 'Layer');
    const visible = input.visible !== false;
    const locked = Boolean(input.locked);
    const op = input.opacity == null ? 1 : Math.max(0.05, Math.min(1, Math.round(num(input.opacity, 1) * 100) / 100));
    return { id, name, visible, locked, opacity: op };
  }

  function normalizeLayers(list) {
    if (!Array.isArray(list) || !list.length) return defaultLayers();
    const seen = new Set();
    const out = [];
    list.forEach((item, i) => {
      const l = normalizeLayer(item, `Layer ${i + 1}`);
      if (!seen.has(l.id)) {
        seen.add(l.id);
        out.push(l);
      }
    });
    return out.length ? out : defaultLayers();
  }

  function elementLayerId(el, layers) {
    const list = normalizeLayers(layers);
    if (el.layerId && list.some((l) => l.id === el.layerId)) return el.layerId;
    return list[0].id;
  }

  function orderedElements(elements, layers, { onlyVisible = false, onlyUnlocked = false } = {}) {
    const list = normalizeLayers(layers);
    const byLayer = new Map(list.map((l) => [l.id, []]));
    const fallbackId = list[0].id;
    for (const el of elements || []) {
      const lid = el.layerId && byLayer.has(el.layerId) ? el.layerId : fallbackId;
      byLayer.get(lid).push(el);
    }
    const out = [];
    for (const layer of list) {
      if (onlyVisible && !layer.visible) continue;
      if (onlyUnlocked && layer.locked) continue;
      for (const el of byLayer.get(layer.id)) out.push(el);
    }
    return out;
  }

  function newId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return (prefix || 'e') + Date.now().toString(36).slice(-4) + rand;
  }

  function newSeed() {
    return Math.floor(Math.random() * 2 ** 31) + 1;
  }

  function num(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function round(n) {
    return Math.round(n * 10) / 10;
  }

  function normalizeElement(input) {
    if (!input || typeof input !== 'object') throw new Error('Element must be an object');
    if (!TYPES.includes(input.type)) throw new Error(`Unknown element type "${input.type}". Use one of: ${TYPES.join(', ')}`);
    const el = { id: typeof input.id === 'string' && input.id ? input.id : newId(), type: input.type };
    if (POINT_TYPES.has(el.type)) {
      if (!Array.isArray(input.points) || input.points.length < 2) throw new Error(`A ${el.type} needs at least 2 points`);
      el.points = input.points.map((p) => {
        if (!Array.isArray(p) || p.length < 2) throw new Error('Each point must be [x, y]');
        return [round(num(p[0], 0)), round(num(p[1], 0))];
      });
    } else {
      el.x = round(num(input.x, 0));
      el.y = round(num(input.y, 0));
      if (BOX_TYPES.has(el.type)) {
        el.w = round(num(input.w, 120));
        el.h = round(num(input.h, 80));
        if (el.w < 0) { el.x += el.w; el.w = -el.w; }
        if (el.h < 0) { el.y += el.h; el.h = -el.h; }
      }
    }
    if (el.type === 'image') {
      if (typeof input.assetId !== 'string' || !ASSET_RE.test(input.assetId)) throw new Error('An image element needs a valid assetId');
      el.assetId = input.assetId;
    }
    if (el.type === 'text') {
      el.text = String(input.text == null ? '' : input.text);
      if (!el.text.trim()) throw new Error('A text element needs text');
    } else if ((BOX_TYPES.has(el.type) || el.type === 'line' || el.type === 'arrow') && el.type !== 'image' && input.text != null && String(input.text) !== '') {
      el.text = String(input.text);
    }
    if (el.type === 'text' || el.text) {
      const defSize = el.type === 'text' ? 20 : (el.type === 'frame' || el.type === 'line' || el.type === 'arrow') ? 14 : 16;
      el.fontSize = Math.max(6, Math.min(200, Math.round(num(input.fontSize, defSize))));
      if (typeof input.fontFamily === 'string' && FONT_NAMES.includes(input.fontFamily) && input.fontFamily !== DEFAULT_FONT) {
        el.fontFamily = input.fontFamily;
      }
      const defaultAlign = el.type === 'text' || el.type === 'frame' ? 'left' : 'center';
      if (typeof input.textAlign === 'string' && TEXT_ALIGNS.includes(input.textAlign) && input.textAlign !== defaultAlign) {
        el.textAlign = input.textAlign;
      }
    }
    el.color = typeof input.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(input.color) ? input.color : DEFAULT_COLOR;
    if (BOX_TYPES.has(el.type) && typeof input.fill === 'string' && /^#[0-9a-f]{3,8}$/i.test(input.fill)) {
      el.fill = input.fill;
      if (typeof input.fillStyle === 'string' && FILL_STYLES.includes(input.fillStyle) && input.fillStyle !== 'hachure') {
        el.fillStyle = input.fillStyle;
      }
    }
    if (el.type !== 'text') {
      el.strokeWidth = Math.max(0.5, Math.min(32, num(input.strokeWidth, el.type === 'frame' ? 1.5 : 2)));
      if (typeof input.strokeStyle === 'string' && STROKE_STYLES.includes(input.strokeStyle) && input.strokeStyle !== 'solid') {
        el.strokeStyle = input.strokeStyle;
      }
      if (el.type !== 'freehand' && input.roughness != null && input.roughness !== '') {
        const r = Math.max(0, Math.min(3, round(num(input.roughness, 1.1))));
        if (r !== 1.1) el.roughness = r;
      }
    }
    if (el.type === 'line' || el.type === 'arrow') {
      if (typeof input.connector === 'string' && CONNECTOR_STYLES.includes(input.connector) && input.connector !== 'straight') {
        el.connector = input.connector;
      }
      if (typeof input.arrowStart === 'string' && ARROW_HEADS.includes(input.arrowStart) && input.arrowStart !== 'none') {
        el.arrowStart = input.arrowStart;
      }
      const defEnd = el.type === 'arrow' ? 'arrow' : 'none';
      if (typeof input.arrowEnd === 'string' && ARROW_HEADS.includes(input.arrowEnd) && input.arrowEnd !== defEnd) {
        el.arrowEnd = input.arrowEnd;
      }
      if (input.startBinding && typeof input.startBinding === 'object' && typeof input.startBinding.elementId === 'string' && input.startBinding.elementId) {
        el.startBinding = { elementId: input.startBinding.elementId };
      }
      if (input.endBinding && typeof input.endBinding === 'object' && typeof input.endBinding.elementId === 'string' && input.endBinding.elementId) {
        el.endBinding = { elementId: input.endBinding.elementId };
      }
    }
    if ((el.type === 'rect' || el.type === 'frame' || el.type === 'image') && input.radius != null && input.radius !== '') {
      const rad = Math.max(0, Math.min(80, Math.round(num(input.radius, 0))));
      if (rad > 0) el.radius = rad;
    }
    if (input.opacity != null && input.opacity !== '') {
      const op = Math.max(0.05, Math.min(1, Math.round(num(input.opacity, 1) * 100) / 100));
      if (op < 1) el.opacity = op;
    }
    if (typeof input.layerId === 'string' && input.layerId.trim() && input.layerId.trim() !== DEFAULT_LAYER_ID) {
      el.layerId = input.layerId.trim().slice(0, 64);
    }
    if (typeof input.groupId === 'string' && input.groupId.trim()) {
      el.groupId = input.groupId.trim().slice(0, 64);
    }
    if (input.locked === true) el.locked = true;
    if (typeof input.label === 'string' && input.label.trim()) el.label = input.label.trim().slice(0, 200);
    el.seed = Number.isInteger(input.seed) && input.seed > 0 ? input.seed : newSeed();
    return el;
  }

  function translate(el, dx, dy) {
    const out = Object.assign({}, el);
    if (out.points) out.points = out.points.map((p) => [round(p[0] + dx), round(p[1] + dy)]);
    else {
      out.x = round(out.x + dx);
      out.y = round(out.y + dy);
    }
    return out;
  }

  function anchorOnElement(el, targetPt) {
    const b = bbox(el);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const dx = targetPt[0] - cx;
    const dy = targetPt[1] - cy;
    if (!dx && !dy) return [round(cx), round(b.y)];
    const rx = Math.max(b.w / 2, 1);
    const ry = Math.max(b.h / 2, 1);
    if (el.type === 'ellipse') {
      const angle = Math.atan2(dy / ry, dx / rx);
      return [round(cx + Math.cos(angle) * (rx + 4)), round(cy + Math.sin(angle) * (ry + 4))];
    }
    if (el.type === 'diamond') {
      const t = 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry);
      return [round(cx + dx * t), round(cy + dy * t)];
    }
    const sx = Math.abs(dx) ? rx / Math.abs(dx) : Infinity;
    const sy = Math.abs(dy) ? ry / Math.abs(dy) : Infinity;
    const t = Math.min(sx, sy);
    return [round(cx + dx * t), round(cy + dy * t)];
  }

  function syncBindings(elements) {
    const byId = new Map(elements.map((e) => [e.id, e]));
    return elements.map((el) => {
      if ((el.type !== 'line' && el.type !== 'arrow') || (!el.startBinding && !el.endBinding)) return el;
      const startTarget = el.startBinding ? byId.get(el.startBinding.elementId) : null;
      const endTarget = el.endBinding ? byId.get(el.endBinding.elementId) : null;
      const pts = el.points.map((p) => p.slice());
      const out = Object.assign({}, el);
      if (el.startBinding && !startTarget) delete out.startBinding;
      if (el.endBinding && !endTarget) delete out.endBinding;
      const startRef = endTarget ? (() => { const b = bbox(endTarget); return [b.x + b.w / 2, b.y + b.h / 2]; })() : pts[pts.length - 1];
      const endRef = startTarget ? (() => { const b = bbox(startTarget); return [b.x + b.w / 2, b.y + b.h / 2]; })() : pts[0];
      if (startTarget) pts[0] = anchorOnElement(startTarget, startRef);
      if (endTarget) pts[pts.length - 1] = anchorOnElement(endTarget, endRef);
      out.points = pts;
      return out;
    });
  }

  function applyOps(elements, ops, layersInput) {
    let list = (elements || []).slice();
    let layers = normalizeLayers(layersInput);
    const errors = [];
    const touched = [];
    (ops || []).forEach((op, index) => {
      try {
        const at = list.findIndex((e) => e.id === op.id);
        if (op.op === 'add') {
          const el = normalizeElement(op.element);
          if (list.some((e) => e.id === el.id)) throw new Error(`Element ${el.id} already exists`);
          if (Number.isInteger(op.index) && op.index >= 0 && op.index < list.length) list.splice(op.index, 0, el);
          else list.push(el);
          touched.push(el.id);
        } else if (op.op === 'update') {
          if (at < 0) throw new Error(`No element with id ${op.id}`);
          const set = Object.assign({}, op.set || {});
          delete set.id;
          const merged = Object.assign({}, list[at], set);
          for (const key of Object.keys(set)) if (set[key] === null) delete merged[key];
          list[at] = normalizeElement(Object.assign(merged, { id: list[at].id }));
          touched.push(op.id);
        } else if (op.op === 'move') {
          if (at < 0) throw new Error(`No element with id ${op.id}`);
          list[at] = translate(list[at], num(op.dx, 0), num(op.dy, 0));
          touched.push(op.id);
        } else if (op.op === 'delete') {
          if (at < 0) throw new Error(`No element with id ${op.id}`);
          list.splice(at, 1);
          touched.push(op.id);
        } else if (op.op === 'reorder') {
          if (at < 0) throw new Error(`No element with id ${op.id}`);
          const [el] = list.splice(at, 1);
          if (Number.isInteger(op.index)) {
            const target = Math.max(0, Math.min(list.length, op.index));
            list.splice(target, 0, el);
          } else if (op.to === 'back') {
            list.unshift(el);
          } else if (op.to === 'forward') {
            list.splice(Math.min(list.length, at + 1), 0, el);
          } else if (op.to === 'backward') {
            list.splice(Math.max(0, at - 1), 0, el);
          } else {
            list.push(el);
          }
          touched.push(op.id);
        } else if (op.op === 'add_layer') {
          const layer = normalizeLayer(op.layer || {}, `Layer ${layers.length + 1}`);
          if (layers.some((l) => l.id === layer.id)) throw new Error(`Layer ${layer.id} already exists`);
          if (Number.isInteger(op.index) && op.index >= 0 && op.index < layers.length) layers.splice(op.index, 0, layer);
          else layers.push(layer);
          touched.push(layer.id);
        } else if (op.op === 'update_layer') {
          const li = layers.findIndex((l) => l.id === op.id);
          if (li < 0) throw new Error(`No layer with id ${op.id}`);
          const set = Object.assign({}, op.set || {});
          delete set.id;
          layers[li] = normalizeLayer(Object.assign({}, layers[li], set, { id: layers[li].id }), layers[li].name);
          touched.push(op.id);
        } else if (op.op === 'reorder_layer') {
          const li = layers.findIndex((l) => l.id === op.id);
          if (li < 0) throw new Error(`No layer with id ${op.id}`);
          const [layer] = layers.splice(li, 1);
          if (Number.isInteger(op.index)) layers.splice(Math.max(0, Math.min(layers.length, op.index)), 0, layer);
          else if (op.to === 'back') layers.unshift(layer);
          else if (op.to === 'forward') layers.splice(Math.min(layers.length, li + 1), 0, layer);
          else if (op.to === 'backward') layers.splice(Math.max(0, li - 1), 0, layer);
          else layers.push(layer);
          touched.push(op.id);
        } else if (op.op === 'delete_layer') {
          const li = layers.findIndex((l) => l.id === op.id);
          if (li < 0) throw new Error(`No layer with id ${op.id}`);
          if (layers.length <= 1) throw new Error('Cannot delete the only layer');
          const oldFallback = layers[0].id;
          layers.splice(li, 1);
          const fallback = layers[Math.max(0, li - 1)].id;
          if (op.deleteElements) {
            list = list.filter((e) => (e.layerId || oldFallback) !== op.id);
          } else {
            list = list.map((e) => {
              const lid = e.layerId || oldFallback;
              if (lid !== op.id) return e;
              const copy = Object.assign({}, e);
              if (fallback === DEFAULT_LAYER_ID) delete copy.layerId;
              else copy.layerId = fallback;
              return copy;
            });
          }
          touched.push(op.id);
        } else {
          throw new Error(`Unknown op "${op.op}". Use add, update, move, delete, reorder, add_layer, update_layer, reorder_layer or delete_layer`);
        }
      } catch (err) {
        errors.push({ index, op: op && op.op, id: op && (op.id || (op.element && op.element.id) || (op.layer && op.layer.id)), error: err.message });
      }
    });
    return { elements: syncBindings(list), layers, errors, touched };
  }

  function bbox(el) {
    if (el.points) {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const [x, y] of el.points) {
        x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y);
      }
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    if (el.type === 'text') {
      const lines = String(el.text).split('\n');
      const longest = Math.max.apply(null, lines.map((l) => l.length));
      const factor = { mono: 0.62, sans: 0.56, serif: 0.55, hand: 0.58 }[el.fontFamily || DEFAULT_FONT] || 0.58;
      return { x: el.x, y: el.y, w: Math.max(10, longest * el.fontSize * factor), h: lines.length * el.fontSize * 1.25 };
    }
    return { x: el.x, y: el.y, w: el.w, h: el.h };
  }

  function unionBBox(boxes) {
    if (!boxes.length) return null;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const b of boxes) {
      x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h);
    }
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }

  function segmentDistance(px, py, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = dx * dx + dy * dy;
    let t = len ? ((px - a[0]) * dx + (py - a[1]) * dy) / len : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
  }

  function connectorGeometry(el) {
    const pts = el.points || [];
    if (pts.length < 2) return { points: pts, mid: pts[0] || [0, 0], curve: null };
    const start = pts[0];
    const end = pts[pts.length - 1];
    if (el.connector === 'elbow' && pts.length === 2) {
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      let out;
      if (Math.abs(dx) >= Math.abs(dy)) {
        const mx = round((start[0] + end[0]) / 2);
        out = [start, [mx, start[1]], [mx, end[1]], end];
      } else {
        const my = round((start[1] + end[1]) / 2);
        out = [start, [start[0], my], [end[0], my], end];
      }
      return { points: out, mid: [round((out[1][0] + out[2][0]) / 2), round((out[1][1] + out[2][1]) / 2)], curve: null };
    }
    if (el.connector === 'curved' && pts.length === 2) {
      const mx = (start[0] + end[0]) / 2;
      const my = (start[1] + end[1]) / 2;
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      const len = Math.hypot(dx, dy) || 1;
      const bend = Math.min(80, len * 0.22);
      const cx = round(mx - (dy / len) * bend);
      const cy = round(my + (dx / len) * bend);
      const sampled = [];
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        const inv = 1 - t;
        sampled.push([
          round(inv * inv * start[0] + 2 * inv * t * cx + t * t * end[0]),
          round(inv * inv * start[1] + 2 * inv * t * cy + t * t * end[1]),
        ]);
      }
      return {
        points: sampled,
        mid: [round(0.25 * start[0] + 0.5 * cx + 0.25 * end[0]), round(0.25 * start[1] + 0.5 * cy + 0.25 * end[1])],
        curve: { start, ctrl: [cx, cy], end },
      };
    }
    const midIdx = Math.floor(pts.length / 2);
    const mid = pts.length % 2 === 1 ? pts[midIdx] : [round((pts[midIdx - 1][0] + pts[midIdx][0]) / 2), round((pts[midIdx - 1][1] + pts[midIdx][1]) / 2)];
    return { points: pts, mid, curve: null };
  }

  function hitTest(el, x, y, tolerance) {
    const tol = (tolerance || 6) + (el.strokeWidth || 2) / 2;
    if (el.points) {
      const geom = el.type === 'line' || el.type === 'arrow' ? connectorGeometry(el) : { points: el.points, mid: null };
      for (let i = 1; i < geom.points.length; i++) if (segmentDistance(x, y, geom.points[i - 1], geom.points[i]) <= tol) return true;
      if (el.text && geom.mid) {
        const tw = Math.max(30, el.text.length * (el.fontSize || 14) * 0.58 + 12);
        const th = (el.fontSize || 14) * 1.4 + 6;
        if (Math.abs(x - geom.mid[0]) <= tw / 2 + tol && Math.abs(y - geom.mid[1]) <= th / 2 + tol) return true;
      }
      return false;
    }
    const b = bbox(el);
    if (el.type === 'frame') {
      const labelW = Math.max(80, (el.text || 'Frame').length * ((el.fontSize || 14) * 0.62) + 20);
      const inTab = x >= b.x - tol && x <= b.x + labelW + tol && y >= b.y - 26 - tol && y <= b.y + tol;
      if (inTab) return true;
      const inBox = x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
      if (!inBox) return false;
      return x <= b.x + tol || x >= b.x + b.w - tol || y <= b.y + tol || y >= b.y + b.h - tol;
    }
    const inside = x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
    if (!inside) return false;
    if (el.type === 'diamond') {
      const rx = Math.max(b.w / 2, 1);
      const ry = Math.max(b.h / 2, 1);
      const d = Math.abs(x - (b.x + rx)) / rx + Math.abs(y - (b.y + ry)) / ry;
      if (el.fill || el.text) return d <= 1 + tol / Math.min(rx, ry);
      return Math.abs(d - 1) * Math.min(rx, ry) <= tol;
    }
    if (el.type === 'text' || el.type === 'image' || el.fill || el.text) return true;
    if (el.type === 'ellipse') {
      const rx = b.w / 2, ry = b.h / 2;
      const nx = (x - b.x - rx) / Math.max(rx, 1), ny = (y - b.y - ry) / Math.max(ry, 1);
      const r = Math.sqrt(nx * nx + ny * ny);
      return Math.abs(r - 1) * Math.min(rx, ry) <= tol;
    }
    return x <= b.x + tol || x >= b.x + b.w - tol || y <= b.y + tol || y >= b.y + b.h - tol;
  }

  function topHit(elements, x, y, tolerance) {
    for (let i = elements.length - 1; i >= 0; i--) if (hitTest(elements[i], x, y, tolerance)) return elements[i];
    return null;
  }

  function topContaining(elements, x, y) {
    let best = null;
    let bestArea = Infinity;
    for (const el of elements) {
      const b = bbox(el);
      const area = b.w * b.h;
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h && area <= bestArea) {
        best = el;
        bestArea = area;
      }
    }
    return best;
  }

  function sameValue(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function diffElements(before, after) {
    const beforeMap = new Map(before.map((e) => [e.id, e]));
    const afterMap = new Map(after.map((e) => [e.id, e]));
    const added = after.filter((e) => !beforeMap.has(e.id));
    const removed = before.filter((e) => !afterMap.has(e.id));
    const changed = [];
    for (const el of after) {
      const old = beforeMap.get(el.id);
      if (!old) continue;
      const fields = ELEMENT_KEYS.filter((k) => k !== 'seed' && !sameValue(old[k], el[k]));
      if (fields.length) changed.push({ id: el.id, fields, before: old, after: el });
    }
    return { added, removed, changed };
  }

  function escapeXml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function smoothPath(points) {
    if (points.length < 3) return `M${points[0][0]} ${points[0][1]} L${points[points.length - 1][0]} ${points[points.length - 1][1]}`;
    let d = `M${points[0][0]} ${points[0][1]}`;
    for (let i = 1; i < points.length - 1; i++) {
      const mx = round((points[i][0] + points[i + 1][0]) / 2);
      const my = round((points[i][1] + points[i + 1][1]) / 2);
      d += ` Q${points[i][0]} ${points[i][1]} ${mx} ${my}`;
    }
    const last = points[points.length - 1];
    return d + ` L${last[0]} ${last[1]}`;
  }

  function roundedRectPath(x, y, w, h, radius) {
    const r = round(Math.max(0, Math.min(radius || 0, w / 2, h / 2)));
    if (!r) return `M${x} ${y} H${round(x + w)} V${round(y + h)} H${x} Z`;
    return `M${round(x + r)} ${y} H${round(x + w - r)} A${r} ${r} 0 0 1 ${round(x + w)} ${round(y + r)} V${round(y + h - r)} A${r} ${r} 0 0 1 ${round(x + w - r)} ${round(y + h)} H${round(x + r)} A${r} ${r} 0 0 1 ${x} ${round(y + h - r)} V${round(y + r)} A${r} ${r} 0 0 1 ${round(x + r)} ${y} Z`;
  }

  function dashArray(style, width) {
    const w = width || 2;
    if (style === 'dashed') return [round(Math.max(6, w * 3.5)), round(Math.max(4, w * 2.5))];
    if (style === 'dotted') return [round(Math.max(1, w * 0.9)), round(Math.max(3, w * 2.2))];
    return null;
  }

  function strokeDashAttr(style, width) {
    const dash = dashArray(style, width);
    if (!dash) return '';
    return ` stroke-dasharray="${dash.join(' ')}"${style === 'dotted' ? ' stroke-linecap="round"' : ''}`;
  }

  function fontStack(name) {
    return FONTS[name] || FONTS[DEFAULT_FONT];
  }

  function textBlock(text, cx, y, size, color, anchor, fontFamily) {
    const lines = String(text).split('\n');
    const tspans = lines.map((line, i) => `<tspan x="${cx}" dy="${i === 0 ? 0 : round(size * 1.25)}">${escapeXml(line) || ' '}</tspan>`).join('');
    return `<text x="${cx}" y="${y}" font-family="${escapeXml(fontStack(fontFamily))}" font-size="${size}" fill="${color}" text-anchor="${anchor}">${tspans}</text>`;
  }

  function createRenderer(rough) {
    const gen = rough.generator();
    const cache = new Map();

    function roughPaths(drawable, fadeFill, dashAttr) {
      return gen.toPaths(drawable).map((p, i) => {
        const set = drawable.sets[i];
        const isPath = !set || set.type === 'path';
        const fade = fadeFill && !isPath ? ' opacity="0.3"' : '';
        const dash = isPath && dashAttr ? dashAttr : '';
        return `<path d="${p.d}" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" fill="${p.fill || 'none'}"${fade}${dash}/>`;
      }).join('');
    }

    function drawMarker(tip, from, kind, stroke, sw, roughness, opts) {
      if (!kind || kind === 'none') return '';
      const [tx, ty] = tip;
      const [fx, fy] = from;
      const angle = Math.atan2(ty - fy, tx - fx);
      const size = 10 + sw * 2;
      if (kind === 'dot') {
        const rad = round(Math.max(4, sw * 2.1));
        return `<circle cx="${tx}" cy="${ty}" r="${rad}" fill="${stroke}" stroke="${stroke}" stroke-width="1"/>`;
      }
      if (kind === 'diamond') {
        const s = size * 0.7;
        const backX = tx - Math.cos(angle) * s * 1.6;
        const backY = ty - Math.sin(angle) * s * 1.6;
        const midX = (tx + backX) / 2;
        const midY = (ty + backY) / 2;
        const px = -Math.sin(angle) * s * 0.6;
        const py = Math.cos(angle) * s * 0.6;
        const pts = `${round(tx)},${round(ty)} ${round(midX + px)},${round(midY + py)} ${round(backX)},${round(backY)} ${round(midX - px)},${round(midY - py)}`;
        return `<polygon points="${pts}" fill="${stroke}" stroke="${stroke}" stroke-width="1"/>`;
      }
      let out = '';
      for (const side of [-1, 1]) {
        const a = angle + Math.PI - side * 0.45;
        const ex = round(tx + Math.cos(a) * size);
        const ey = round(ty + Math.sin(a) * size);
        if (roughness === 0) out += `<line x1="${tx}" y1="${ty}" x2="${ex}" y2="${ey}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>`;
        else out += roughPaths(gen.line(tx, ty, ex, ey, opts));
      }
      return out;
    }

    function drawElement(el, color, resolveAsset) {
      const stroke = color || el.color;
      const roughness = el.roughness != null ? el.roughness : (el.type === 'frame' ? 0 : 1.1);
      const clean = roughness === 0;
      const dashAttr = strokeDashAttr(el.strokeStyle, el.strokeWidth);
      const opts = { seed: el.seed, stroke: stroke, strokeWidth: el.strokeWidth, roughness, bowing: roughness > 0 ? 1 : 0 };
      if (el.fill) {
        opts.fill = color || el.fill;
        opts.fillStyle = el.fillStyle || 'hachure';
        opts.hachureGap = 7;
        opts.fillWeight = 1;
      }
      const fadeFill = Boolean(color);
      let out = '';
      if (el.type === 'rect') {
        if (clean) {
          const fill = el.fill ? (color || el.fill) : 'none';
          const fillOp = fadeFill && el.fill ? ' fill-opacity="0.3"' : '';
          const rx = el.radius ? ` rx="${Math.min(el.radius, el.w / 2, el.h / 2)}"` : '';
          out = `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}"${rx} stroke="${stroke}" stroke-width="${el.strokeWidth}" fill="${fill}"${fillOp}${dashAttr}/>`;
        } else if (el.radius) {
          out = roughPaths(gen.path(roundedRectPath(el.x, el.y, el.w, el.h, el.radius), opts), fadeFill, dashAttr);
        } else {
          out = roughPaths(gen.rectangle(el.x, el.y, el.w, el.h, opts), fadeFill, dashAttr);
        }
      } else if (el.type === 'ellipse') {
        if (clean) {
          const fill = el.fill ? (color || el.fill) : 'none';
          const fillOp = fadeFill && el.fill ? ' fill-opacity="0.3"' : '';
          out = `<ellipse cx="${round(el.x + el.w / 2)}" cy="${round(el.y + el.h / 2)}" rx="${round(el.w / 2)}" ry="${round(el.h / 2)}" stroke="${stroke}" stroke-width="${el.strokeWidth}" fill="${fill}"${fillOp}${dashAttr}/>`;
        } else {
          out = roughPaths(gen.ellipse(el.x + el.w / 2, el.y + el.h / 2, el.w, el.h, opts), fadeFill, dashAttr);
        }
      } else if (el.type === 'diamond') {
        const cx = round(el.x + el.w / 2);
        const cy = round(el.y + el.h / 2);
        const verts = [[cx, el.y], [round(el.x + el.w), cy], [cx, round(el.y + el.h)], [el.x, cy]];
        if (clean) {
          const fill = el.fill ? (color || el.fill) : 'none';
          const fillOp = fadeFill && el.fill ? ' fill-opacity="0.3"' : '';
          const pts = verts.map((p) => `${p[0]},${p[1]}`).join(' ');
          out = `<polygon points="${pts}" stroke="${stroke}" stroke-width="${el.strokeWidth}" fill="${fill}"${fillOp}${dashAttr}/>`;
        } else {
          out = roughPaths(gen.polygon(verts, opts), fadeFill, dashAttr);
        }
      } else if (el.type === 'image') {
        const href = resolveAsset ? resolveAsset(el.assetId) : null;
        if (href) {
          out = `<image href="${escapeXml(href)}" x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" preserveAspectRatio="none"/>`;
        } else {
          out = `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" stroke="#9ca3af" stroke-width="1" stroke-dasharray="6 4" fill="#f3f4f6"/>`;
        }
        if (color) out += `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" stroke="${color}" stroke-width="2" fill="none"/>`;
      } else if (el.type === 'frame') {
        const frameStroke = color || (el.color === DEFAULT_COLOR ? '#9ca3af' : el.color);
        const frameDash = el.strokeStyle ? dashAttr : ' stroke-dasharray="8 5"';
        const rx = el.radius != null ? Math.min(el.radius, el.w / 2, el.h / 2) : 6;
        const fill = el.fill ? (color || el.fill) : 'rgba(255,255,255,0.4)';
        if (clean) {
          out = `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" rx="${rx}" stroke="${frameStroke}" stroke-width="${el.strokeWidth}" fill="${fill}"${frameDash}/>`;
        } else {
          const fopts = Object.assign({}, opts, { stroke: frameStroke });
          out = roughPaths(gen.path(roundedRectPath(el.x, el.y, el.w, el.h, rx), fopts), fadeFill, frameDash);
        }
        const title = el.text || 'Frame';
        const fsize = el.fontSize || 14;
        const tw = round(Math.max(44, title.length * fsize * 0.6 + 14));
        const th = round(fsize * 1.4 + 4);
        out += `<rect x="${el.x}" y="${round(el.y - th - 2)}" width="${tw}" height="${th}" rx="4" fill="${frameStroke}" opacity="0.14"/>`;
        out += textBlock(title, round(el.x + 7), round(el.y - 6), fsize, color || el.color, 'start', el.fontFamily || 'sans');
      } else if (el.type === 'line' || el.type === 'arrow') {
        const geom = connectorGeometry(el);
        const endKind = el.arrowEnd || (el.type === 'arrow' ? 'arrow' : 'none');
        const startKind = el.arrowStart || 'none';
        if (geom.curve) {
          const { start, ctrl, end } = geom.curve;
          const d = `M${start[0]} ${start[1]} Q${ctrl[0]} ${ctrl[1]} ${end[0]} ${end[1]}`;
          if (clean) out = `<path d="${d}" stroke="${stroke}" stroke-width="${el.strokeWidth}" fill="none" stroke-linecap="round"${dashAttr}/>`;
          else out = roughPaths(gen.path(d, opts), false, dashAttr);
          out += drawMarker(end, ctrl, endKind, stroke, el.strokeWidth, roughness, opts);
          out += drawMarker(start, ctrl, startKind, stroke, el.strokeWidth, roughness, opts);
        } else {
          if (clean) {
            const pts = geom.points.map((p) => `${p[0]},${p[1]}`).join(' ');
            out = `<polyline points="${pts}" stroke="${stroke}" stroke-width="${el.strokeWidth}" fill="none" stroke-linecap="round" stroke-linejoin="round"${dashAttr}/>`;
          } else {
            out = roughPaths(gen.linearPath(geom.points, opts), false, dashAttr);
          }
          const last = geom.points[geom.points.length - 1];
          let prevIdx = geom.points.length - 2;
          while (prevIdx > 0 && Math.hypot(last[0] - geom.points[prevIdx][0], last[1] - geom.points[prevIdx][1]) < 4) prevIdx--;
          out += drawMarker(last, geom.points[prevIdx], endKind, stroke, el.strokeWidth, roughness, opts);
          const first = geom.points[0];
          let nextIdx = 1;
          while (nextIdx < geom.points.length - 1 && Math.hypot(first[0] - geom.points[nextIdx][0], first[1] - geom.points[nextIdx][1]) < 4) nextIdx++;
          out += drawMarker(first, geom.points[nextIdx], startKind, stroke, el.strokeWidth, roughness, opts);
        }
        if (el.text) {
          const lines = el.text.split('\n');
          const longest = Math.max.apply(null, lines.map((l) => l.length));
          const fsize = el.fontSize || 14;
          const lw = round(Math.max(24, longest * fsize * 0.58 + 12));
          const lh = round(lines.length * fsize * 1.25 + 6);
          const [mx, my] = geom.mid;
          out += `<rect x="${round(mx - lw / 2)}" y="${round(my - lh / 2)}" width="${lw}" height="${lh}" rx="4" fill="#ffffff" fill-opacity="0.92"/>`;
          const top = round(my - ((lines.length - 1) * fsize * 1.25) / 2 + fsize * 0.35);
          out += textBlock(el.text, mx, top, fsize, color || el.color, 'middle', el.fontFamily);
        }
      } else if (el.type === 'freehand') {
        out = `<path d="${smoothPath(el.points)}" stroke="${stroke}" stroke-width="${el.strokeWidth + 0.5}" fill="none" stroke-linecap="round" stroke-linejoin="round"${dashAttr}/>`;
      } else if (el.type === 'text') {
        const align = el.textAlign || 'left';
        const anchor = { left: 'start', center: 'middle', right: 'end' }[align] || 'start';
        const b = bbox(el);
        const tx = align === 'center' ? round(b.x + b.w / 2) : align === 'right' ? round(b.x + b.w) : el.x;
        out = textBlock(el.text, tx, round(el.y + el.fontSize), el.fontSize, color || el.color, anchor, el.fontFamily);
      }
      if (el.text && BOX_TYPES.has(el.type) && el.type !== 'frame') {
        const lines = el.text.split('\n').length;
        const top = round(el.y + el.h / 2 - ((lines - 1) * el.fontSize * 1.25) / 2 + el.fontSize * 0.35);
        const align = el.textAlign || 'center';
        const anchor = { left: 'start', center: 'middle', right: 'end' }[align] || 'middle';
        const tx = align === 'left' ? round(el.x + 12) : align === 'right' ? round(el.x + el.w - 12) : round(el.x + el.w / 2);
        out += textBlock(el.text, tx, top, el.fontSize, color || el.color, anchor, el.fontFamily);
      }
      return out;
    }

    function element(el, options) {
      const o = options || {};
      const hrefKey = el.type === 'image' && o.resolveAsset ? String(o.resolveAsset(el.assetId) || '').slice(0, 64) : '';
      const key = JSON.stringify(el) + '|' + (o.color || '') + '|' + hrefKey;
      let body = cache.get(key);
      if (body == null) {
        body = drawElement(el, o.color, o.resolveAsset);
        if (cache.size > 5000) cache.clear();
        cache.set(key, body);
      }
      const attrs = [`data-id="${escapeXml(el.id)}"`];
      const baseOp = el.opacity != null ? el.opacity : 1;
      const effOp = o.opacity != null ? Math.round(baseOp * o.opacity * 100) / 100 : baseOp;
      if (effOp < 1) attrs.push(`opacity="${effOp}"`);
      if (o.dashed) attrs.push('stroke-dasharray="6 5"');
      return `<g ${attrs.join(' ')}>${body}</g>`;
    }

    function commentPin(comment, number, resolved) {
      const fill = resolved ? '#9ca3af' : COMMENT_COLOR;
      const label = escapeXml(String(number));
      return `<g data-comment="${escapeXml(comment.id)}" class="pin">` +
        `<path d="M${comment.x} ${comment.y} l-11 -17 a13 13 0 1 1 22 0 z" fill="${fill}" stroke="#fff" stroke-width="2"/>` +
        `<text x="${comment.x}" y="${round(comment.y - 21)}" font-family="sans-serif" font-size="12" font-weight="700" fill="#fff" text-anchor="middle">${label}</text></g>`;
    }

    function scene(elements, options) {
      const o = options || {};
      const parts = [];
      for (const el of o.ghosts || []) parts.push(element(el, { color: '#ea580c', opacity: 0.25, dashed: true, resolveAsset: o.resolveAsset }));
      for (const el of o.removed || []) parts.push(element(el, { color: '#dc2626', opacity: 0.55, dashed: true, resolveAsset: o.resolveAsset }));
      if (o.layers && o.layers.length) {
        const layers = normalizeLayers(o.layers);
        const byLayer = new Map(layers.map((l) => [l.id, []]));
        const fallbackId = layers[0].id;
        for (const el of elements) {
          const lid = el.layerId && byLayer.has(el.layerId) ? el.layerId : fallbackId;
          byLayer.get(lid).push(el);
        }
        for (const layer of layers) {
          if (!layer.visible) continue;
          const group = byLayer.get(layer.id).map((el) => element(el, Object.assign({ resolveAsset: o.resolveAsset }, (o.styleFor ? o.styleFor(el) : null) || {}))).join('');
          if (!group) continue;
          const op = layer.opacity < 1 ? ` opacity="${layer.opacity}"` : '';
          parts.push(`<g data-layer="${escapeXml(layer.id)}"${op}>${group}</g>`);
        }
      } else {
        for (const el of elements) {
          const style = o.styleFor ? o.styleFor(el) : null;
          parts.push(element(el, Object.assign({ resolveAsset: o.resolveAsset }, style || {})));
        }
      }
      const hiddenLayerIds = o.layers ? new Set(normalizeLayers(o.layers).filter((l) => !l.visible).map((l) => l.id)) : null;
      const fallbackLayerId = o.layers ? normalizeLayers(o.layers)[0].id : null;
      for (const c of o.comments || []) {
        const resolved = c.status === 'resolved';
        if (resolved && !o.showResolved) continue;
        if (hiddenLayerIds && c.elementId) {
          const target = elements.find((e) => e.id === c.elementId);
          if (target && hiddenLayerIds.has(target.layerId || fallbackLayerId)) continue;
        }
        parts.push(commentPin(c, c.n, resolved));
      }
      return parts.join('');
    }

    function document(elements, options) {
      const o = options || {};
      const vis = o.layers ? orderedElements(elements, o.layers, { onlyVisible: true }) : elements;
      const boxes = vis.concat(o.removed || [], o.ghosts || []).map(bbox);
      for (const c of o.comments || []) if (c.status !== 'resolved' || o.showResolved) boxes.push({ x: c.x - 14, y: c.y - 36, w: 28, h: 36 });
      const box = unionBBox(boxes) || { x: 0, y: 0, w: 400, h: 300 };
      const pad = o.padding == null ? 30 : o.padding;
      const vb = { x: round(box.x - pad), y: round(box.y - pad), w: round(Math.max(box.w + pad * 2, 200)), h: round(Math.max(box.h + pad * 2, 150)) };
      let body = scene(elements, o);
      if (o.legend) body += o.legend(vb);
      return {
        viewBox: vb,
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}" width="${vb.w}" height="${vb.h}">` +
          `<rect x="${vb.x}" y="${vb.y}" width="${vb.w}" height="${vb.h}" fill="#ffffff"/>${body}</svg>`,
      };
    }

    return { element, scene, document, commentPin };
  }

  function diffStyle(diff) {
    const added = new Set(diff.added.map((e) => e.id));
    const changed = new Set(diff.changed.map((c) => c.id));
    return function styleFor(el) {
      if (added.has(el.id)) return { color: '#16a34a' };
      if (changed.has(el.id)) return { color: '#ea580c' };
      return { opacity: 0.35 };
    };
  }

  function movedGhosts(diff) {
    const geometry = ['x', 'y', 'w', 'h', 'points'];
    return diff.changed.filter((c) => c.fields.some((f) => geometry.includes(f))).map((c) => c.before);
  }

  function commentPosition(comment, elements) {
    if (comment.elementId && comment.offset) {
      const el = elements.find((e) => e.id === comment.elementId);
      if (el) {
        const b = bbox(el);
        return { x: round(b.x + comment.offset[0]), y: round(b.y + comment.offset[1]) };
      }
    }
    return { x: comment.x, y: comment.y };
  }

  function placeComments(comments, elements) {
    return comments.map((c) => Object.assign({}, c, commentPosition(c, elements)));
  }

  function describe(el) {
    const parts = [el.type];
    if (el.label) parts.push(`"${el.label}"`);
    if (el.text) parts.push(`text "${el.text.replace(/\n/g, ' / ')}"`);
    const b = bbox(el);
    parts.push(`at (${Math.round(b.x)}, ${Math.round(b.y)}) size ${Math.round(b.w)}x${Math.round(b.h)}`);
    return parts.join(' ');
  }

  return {
    TYPES, BOX_TYPES, FONTS, FONT_NAMES, DEFAULT_FONT, FONT, TEXT_ALIGNS, STROKE_STYLES, FILL_STYLES,
    CONNECTOR_STYLES, ARROW_HEADS, COMMENT_COLOR, DEFAULT_COLOR, DEFAULT_LAYER_ID, ELEMENT_KEYS, fontStack,
    defaultLayers, normalizeLayer, normalizeLayers, elementLayerId, orderedElements, connectorGeometry, anchorOnElement, syncBindings,
    newId, newSeed, normalizeElement, translate, applyOps, bbox, unionBBox, hitTest, topHit, topContaining,
    diffElements, diffStyle, movedGhosts, escapeXml, createRenderer, commentPosition, placeComments, describe,
  };
});
