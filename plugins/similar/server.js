// Server part of similar nodes: the AI tool similar_nodes, called with plugin_call.
// plugin_call { plugin: "similar", tool: "similar_nodes", args: { id or text, limit } }
// It is not available in maps where this plugin is off.

import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export default function (api) {
  const { walk, nodeVector, cosine, textVector, VECTOR_MODEL, oneLine, findNode } = api.model;
  api.tool({
    name: 'similar_nodes',
    description: t('Find nodes with similar content to the specified node, using text similarity or stored vectors.'),
    params: { id: { type: 'string' }, text: { type: 'string' }, limit: { type: 'number' } },
    run: (doc, a) => {
      let base, self = null;
      if (a.id) { const f = findNode(doc, a.id); if (!f) throw localizedError(t('Node not found: {id}', { id: a.id })); self = f.node; base = nodeVector(self); }
      else base = { model: VECTOR_MODEL, values: textVector(a.text || '') };
      const out = [];
      walk(doc.root, (n) => {
        if (n === self) return;
        let v = nodeVector(n), b = base;
        if (v.model !== b.model) { // With different models, compare using the simple calculation for both
          v = { values: textVector(n.text + ' ' + (n.note || '')) };
          b = { values: textVector(self ? self.text + ' ' + (self.note || '') : a.text || '') };
        }
        out.push({ id: n.id, text: oneLine(n.text), score: +cosine(b.values, v.values).toFixed(3) });
      });
      return out.sort((x, y) => y.score - x.score).slice(0, a.limit || 10);
    },
  });
}
