// Screen part of similar nodes: a section in the metadata panel and an item in the context menu.
// The server part does the search (similar_nodes in server.js, called with api.callTool).
import { oneLine } from '/shared/model.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

export default function (api) {
  const { h, select, notify } = api;
  const find = (id, limit) => api.callTool('similar_nodes', { id, limit });
  // Metadata panel: the button lists nodes by similarity (nothing is calculated before that)
  api.registerInspectorSection({
    id: 'similar', title: t('Similar nodes'),
    render: (node, el) => {
      const list = h('div', { class: 'similar-list' });
      el.append(h('div', { class: 'btns' }, h('button', { class: 'mini add', title: t('Find nodes with similar content'), onclick: async () => {
        list.replaceChildren(h('span', { class: 'muted small' }, t('Searching…')));
        try {
          const r = await find(node.id, 6);
          list.replaceChildren(...(r.length ? r.map((x) => h('button', { class: 'linklike', title: t('Select this node'), onclick: () => select([x.id]) }, `${x.score.toFixed(2)}　${oneLine(x.text, 40)}`)) : [h('span', { class: 'muted small' }, t('No similar nodes'))]));
        } catch (err) { list.replaceChildren(h('span', { class: 'muted small' }, err.message)); }
      } }, t('Find similar nodes'))), list);
    },
  });
  // Context menu: select similar nodes
  api.menuItem({
    id: 'similar', label: t('Find similar nodes'),
    run: async (node) => {
      const r = await find(node.id, 5);
      select(r.filter((x) => x.score > 0.2).map((x) => x.id));
      notify(t('Similarity to {value1}', { value1: (r.map((x) => `${x.text}(${x.score})`).join(', ')) }));
    },
  });
}
