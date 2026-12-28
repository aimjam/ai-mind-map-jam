// Server part of the formula plugin:
// - recalc (called by auto.js): calculates all formulas of the map and saves the results as calculated values in
// meta.calc of the nodes ({ tag: value })
// and meta.calcErrors ({ tag: reason why it cannot be calculated }). The formulas (tag values) stay. Only changed
// nodes are written, without a new modification date.
// It writes only calculated values (derived), so it needs no permission to change the map. As a plugin change, it is
// not in the undo history
// - plugins.formula.calcTags of get_node: calculated on the spot only for nodes without saved results (before the
// automation has run)
// The filtered scope is calculated only in the browser with its current filter (the saved value is without a filter,
// the same as for descendants)
import { textFor } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export default function (api) {
  const { computeCalcs, walk } = api.model;
  const same = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);

  api.tool({
    name: 'recalc', mutates: true, derived: true,
    description: t('Recalculate formulas for the current map and save computed values and errors.'),
    params: {},
    run: (doc) => {
      const m = computeCalcs(doc);
      let changed = 0;
      walk(doc.root, (n) => {
        const v = m.get(n.id) || null, e = m.errors?.get(n.id) || null;
        if (!same(n.meta.calc, v)) { if (v) n.meta.calc = v; else delete n.meta.calc; changed++; }
        if (!same(n.meta.calcErrors, e)) { if (e) n.meta.calcErrors = e; else delete n.meta.calcErrors; changed++; }
      });
      return { changed };
    },
  });

  api.nodeInfo({
    id: 'calc',
    run: (doc, node) => {
      if (node.meta?.calc || node.meta?.calcErrors) return null; // The saved results (meta.calc) are used
      const m = computeCalcs(doc), v = m.get(node.id), e = m.errors?.get(node.id);
      return v || e ? { calcTags: v || null, ...(e ? { calcErrors: e } : {}) } : null;
    },
  });
}
