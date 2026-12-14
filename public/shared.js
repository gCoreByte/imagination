(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ImaginationShared = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TYPES = ['freehand', 'rect', 'ellipse', 'line', 'arrow', 'text'];
  const POINT_TYPES = new Set(['freehand', 'line', 'arrow']);
  const BOX_TYPES = new Set(['rect', 'ellipse']);
  const FONT = "'Chalkboard SE', 'Comic Sans MS', 'Marker Felt', sans-serif";
  const DEFAULT_COLOR = '#1e1e1e';
  const COMMENT_COLOR = '#dc2626';
  const ELEMENT_KEYS = ['id', 'type', 'x', 'y', 'w', 'h', 'points', 'text', 'fontSize', 'color', 'fill', 'strokeWidth', 'label', 'seed'];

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
    if (el.type === 'text') {
      el.text = String(input.text == null ? '' : input.text);
      if (!el.text.trim()) throw new Error('A text element needs text');
    } else if (BOX_TYPES.has(el.type) && input.text != null && String(input.text) !== '') {
      el.text = String(input.text);
    }
    if (el.type === 'text' || el.text) el.fontSize = Math.max(6, Math.min(200, num(input.fontSize, el.type === 'text' ? 20 : 16)));
    el.color = typeof input.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(input.color) ? input.color : DEFAULT_COLOR;
    if (BOX_TYPES.has(el.type) && typeof input.fill === 'string' && /^#[0-9a-f]{3,8}$/i.test(input.fill)) el.fill = input.fill;
    if (el.type !== 'text') el.strokeWidth = Math.max(0.5, Math.min(20, num(input.strokeWidth, 2)));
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

  function applyOps(elements, ops) {
    let list = elements.slice();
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
          if (op.to === 'back') list.unshift(el);
          else list.push(el);
          touched.push(op.id);
        } else {
          throw new Error(`Unknown op "${op.op}". Use add, update, move, delete or reorder`);
        }
      } catch (err) {
        errors.push({ index, op: op && op.op, id: op && (op.id || (op.element && op.element.id)), error: err.message });
      }
    });
    return { elements: list, errors, touched };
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
      return { x: el.x, y: el.y, w: Math.max(10, longest * el.fontSize * 0.58), h: lines.length * el.fontSize * 1.25 };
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

  function hitTest(el, x, y, tolerance) {
    const tol = (tolerance || 6) + (el.strokeWidth || 2) / 2;
    if (el.points) {
      for (let i = 1; i < el.points.length; i++) if (segmentDistance(x, y, el.points[i - 1], el.points[i]) <= tol) return true;
      return false;
    }
    const b = bbox(el);
    const inside = x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
    if (!inside) return false;
    if (el.type === 'text' || el.fill || el.text) return true;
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

  function textBlock(text, cx, y, size, color, anchor) {
    const lines = String(text).split('\n');
    const tspans = lines.map((line, i) => `<tspan x="${cx}" dy="${i === 0 ? 0 : round(size * 1.25)}">${escapeXml(line) || ' '}</tspan>`).join('');
    return `<text x="${cx}" y="${y}" font-family="${escapeXml(FONT)}" font-size="${size}" fill="${color}" text-anchor="${anchor}">${tspans}</text>`;
  }

  function createRenderer(rough) {
    const gen = rough.generator();
    const cache = new Map();

    function roughPaths(drawable, fadeFill) {
      return gen.toPaths(drawable).map((p, i) => {
        const set = drawable.sets[i];
        const fade = fadeFill && set && set.type !== 'path' ? ' opacity="0.3"' : '';
        return `<path d="${p.d}" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" fill="${p.fill || 'none'}"${fade}/>`;
      }).join('');
    }

    function drawElement(el, color) {
      const stroke = color || el.color;
      const opts = { seed: el.seed, stroke: stroke, strokeWidth: el.strokeWidth, roughness: 1.1, bowing: 1 };
      if (el.fill) {
        opts.fill = color || el.fill;
        opts.fillStyle = 'hachure';
        opts.hachureGap = 7;
        opts.fillWeight = 1;
      }
      let out = '';
      if (el.type === 'rect') out = roughPaths(gen.rectangle(el.x, el.y, el.w, el.h, opts), Boolean(color));
      else if (el.type === 'ellipse') out = roughPaths(gen.ellipse(el.x + el.w / 2, el.y + el.h / 2, el.w, el.h, opts), Boolean(color));
      else if (el.type === 'line') out = roughPaths(gen.linearPath(el.points, opts));
      else if (el.type === 'arrow') {
        out = roughPaths(gen.linearPath(el.points, opts));
        const [tx, ty] = el.points[el.points.length - 1];
        let i = el.points.length - 2;
        while (i > 0 && Math.hypot(tx - el.points[i][0], ty - el.points[i][1]) < 4) i--;
        const [fx, fy] = el.points[i];
        const angle = Math.atan2(ty - fy, tx - fx);
        const size = 10 + el.strokeWidth * 2;
        for (const side of [-1, 1]) {
          const a = angle + Math.PI - side * 0.45;
          out += roughPaths(gen.line(tx, ty, round(tx + Math.cos(a) * size), round(ty + Math.sin(a) * size), opts));
        }
      } else if (el.type === 'freehand') {
        out = `<path d="${smoothPath(el.points)}" stroke="${stroke}" stroke-width="${el.strokeWidth + 0.5}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
      } else if (el.type === 'text') {
        out = textBlock(el.text, el.x, round(el.y + el.fontSize), el.fontSize, color || el.color, 'start');
      }
      if (el.text && el.type !== 'text') {
        const lines = el.text.split('\n').length;
        const top = round(el.y + el.h / 2 - ((lines - 1) * el.fontSize * 1.25) / 2 + el.fontSize * 0.35);
        out += textBlock(el.text, round(el.x + el.w / 2), top, el.fontSize, color || el.color, 'middle');
      }
      return out;
    }

    function element(el, options) {
      const o = options || {};
      const key = JSON.stringify(el) + '|' + (o.color || '');
      let body = cache.get(key);
      if (body == null) {
        body = drawElement(el, o.color);
        if (cache.size > 5000) cache.clear();
        cache.set(key, body);
      }
      const attrs = [`data-id="${escapeXml(el.id)}"`];
      if (o.opacity != null) attrs.push(`opacity="${o.opacity}"`);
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
      for (const el of o.ghosts || []) parts.push(element(el, { color: '#ea580c', opacity: 0.25, dashed: true }));
      for (const el of o.removed || []) parts.push(element(el, { color: '#dc2626', opacity: 0.55, dashed: true }));
      for (const el of elements) {
        const style = o.styleFor ? o.styleFor(el) : null;
        parts.push(element(el, style || {}));
      }
      for (const c of o.comments || []) {
        const resolved = c.status === 'resolved';
        if (resolved && !o.showResolved) continue;
        parts.push(commentPin(c, c.n, resolved));
      }
      return parts.join('');
    }

    function document(elements, options) {
      const o = options || {};
      const boxes = elements.concat(o.removed || [], o.ghosts || []).map(bbox);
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
    TYPES, FONT, COMMENT_COLOR, DEFAULT_COLOR,
    newId, newSeed, normalizeElement, translate, applyOps, bbox, unionBBox, hitTest, topHit, topContaining,
    diffElements, diffStyle, movedGhosts, escapeXml, createRenderer, commentPosition, placeComments, describe,
  };
});
