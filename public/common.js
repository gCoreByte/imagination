(function () {
  'use strict';

  const token = document.querySelector('meta[name="imagination-token"]').content;

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Imagination-Token': token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function events(url, onEvent) {
    const source = new EventSource(`${url}?token=${encodeURIComponent(token)}`);
    source.onmessage = (msg) => {
      try {
        onEvent(JSON.parse(msg.data));
      } catch {
        // Ignore malformed events.
      }
    };
    return source;
  }

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function timeAgo(iso) {
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
    return new Date(iso).toLocaleDateString();
  }

  function toast(message, actions) {
    let box = document.querySelector('.toasts');
    if (!box) {
      box = h('div', { class: 'toasts' });
      document.body.append(box);
    }
    const item = h('div', { class: 'toast' }, h('span', { text: message }));
    for (const [label, fn] of actions || []) {
      item.append(h('button', { class: 'link', text: label, onclick: () => { item.remove(); fn(); } }));
    }
    item.append(h('button', { class: 'link close', text: '×', title: 'Dismiss', onclick: () => item.remove() }));
    box.append(item);
    setTimeout(() => item.remove(), 12000);
  }

  window.Common = { token, api, events, h, timeAgo, toast };
})();
