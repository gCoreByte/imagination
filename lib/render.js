'use strict';

const rough = require('roughjs');
const { Resvg } = require('@resvg/resvg-js');
const shared = require('../public/shared');

const renderer = shared.createRenderer(rough);
const MAX_SIDE = 1600;

function toPng(svg, viewBox) {
  const longest = Math.max(viewBox.w, viewBox.h);
  const scale = Math.min(2, MAX_SIDE / longest);
  const resvg = new Resvg(svg, {
    fitTo: viewBox.w >= viewBox.h ? { mode: 'width', value: Math.round(viewBox.w * scale) } : { mode: 'height', value: Math.round(viewBox.h * scale) },
    font: { loadSystemFonts: true, defaultFontFamily: 'Chalkboard SE' },
    background: '#ffffff',
  });
  return resvg.render().asPng();
}

function legend(items) {
  return (vb) => {
    let x = vb.x + 10;
    const y = vb.y + 18;
    return items.map(([color, text]) => {
      const out = `<rect x="${x}" y="${y - 10}" width="12" height="12" fill="${color}"/>` +
        `<text x="${x + 17}" y="${y}" font-family="sans-serif" font-size="12" fill="#374151">${shared.escapeXml(text)}</text>`;
      x += 30 + text.length * 7;
      return out;
    }).join('');
  };
}

function sketchPng(elements, comments, layers, resolveAsset) {
  const doc = renderer.document(elements, { comments: comments || [], layers, resolveAsset });
  return toPng(doc.svg, doc.viewBox);
}

function diffPng(before, after, afterLayers, resolveAsset) {
  const diff = shared.diffElements(before, after);
  const doc = renderer.document(after, {
    layers: afterLayers,
    resolveAsset,
    removed: diff.removed,
    ghosts: shared.movedGhosts(diff),
    styleFor: shared.diffStyle(diff),
    padding: 40,
    legend: legend([['#16a34a', 'added'], ['#ea580c', 'changed'], ['#f6c3a5', 'old position'], ['#dc2626', 'removed'], ['#9ca3af', 'unchanged']]),
  });
  return { diff, png: toPng(doc.svg, doc.viewBox) };
}

function thumbnailSvg(elements, layers, resolveAsset) {
  return renderer.document(elements, { padding: 20, layers, resolveAsset }).svg;
}

module.exports = { renderer, sketchPng, diffPng, thumbnailSvg };
