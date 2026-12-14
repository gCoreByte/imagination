(function () {
  'use strict';

  const { api, events, h, timeAgo, token } = window.Common;
  const grid = document.getElementById('grid');

  function card(s) {
    let confirming = false;
    const del = h('button', { class: 'link danger', text: 'Delete' });
    del.addEventListener('click', async (e) => {
      e.preventDefault();
      if (!confirming) {
        confirming = true;
        del.textContent = 'Click again to delete';
        setTimeout(() => { confirming = false; del.textContent = 'Delete'; }, 3000);
        return;
      }
      await api('DELETE', `/api/sketches/${s.id}`);
      load();
    });
    const meta = [s.head ? `v${s.head}` : 'no versions yet'];
    if (s.dirty) meta.push('unsaved changes');
    if (s.openComments) meta.push(`${s.openComments} open comment${s.openComments === 1 ? '' : 's'}`);
    meta.push(timeAgo(s.updatedAt));
    return h('a', { class: 'card', href: `/s/${s.id}` },
      h('div', { class: 'thumb' }, h('img', { src: `/api/sketches/${s.id}/thumbnail?token=${encodeURIComponent(token)}&t=${encodeURIComponent(s.updatedAt)}`, alt: '' })),
      h('div', { class: 'card-body' },
        h('strong', { text: s.title }),
        h('span', { class: 'muted', text: meta.join(' · ') }),
        h('div', { class: 'card-actions' }, del)));
  }

  async function load() {
    const list = await api('GET', '/api/sketches');
    grid.replaceChildren(...(list.length ? list.map(card) : [h('p', { class: 'empty', text: 'No sketches yet. Enter a title and click New sketch to start drawing.' })]));
  }

  document.getElementById('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('new-title').value.trim() || 'Untitled sketch';
    const meta = await api('POST', '/api/sketches', { title });
    location.href = `/s/${meta.id}`;
  });

  let timer = null;
  events('/api/sketches/events', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 300);
  });
  load();
})();
