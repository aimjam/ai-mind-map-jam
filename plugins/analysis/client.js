// Branch analysis: shows counts by tag value and a breakdown by child for the descendants of a node. Clicking a value
// changes the filter.
// - The conditions go to the branch filter (facets and text of ui.branchFilters[node ID]) and apply only inside that
// branch.
// facets is { tag: [value…] }. Any value within a tag and all tags must match (matchFilter in shared/model.js).
// - The display mode and highlight follow the map filter (branchFilterOf in app/core.js).
// - During analysis (ui.analysis = { id, key, all }), nodes with children in the branch show a bar with the breakdown
// of their descendants, colored by the tag key.
// With all (the chart switch), every node with children in the map shows a bar, regardless of the window.
// - With several nodes selected, the selection filter applies to them and their descendants (ui.selFilter = { ids,
// ...filter }).
// ui.analysis.sel = true then shows bars within the selection.
// Entry points are in the app: ▽ beside a node (openBranchFilter in app/pickers.js), the left filter panel
// (app/panels/left.js),
// the right panel for several nodes (app/panels/inspector.js), and the context menu and / key (app/actions.js).
// This plugin supplies the contents of the ▽ window (api.branchPanel), the bars (api.decorate), and the chart switch
// in the filter panel (api.filterSection).
// In maps where it is off, the ▽ window has the app's simple text filter.
// The default export below is called when the plugin is on. Everything registered through api is removed when it is
// off (plugins/README.md).
import { S, h, setUI, select, act, notify, setBranchFilter, branchFilterRaw, selFilterRaw, selFilterIds, setSelFilter, valueColor, selTops, systemLabel, tagPath } from '/app/core.js';
import { walk, oneLine, matchFilter, condAttrs, isEmptyFilter, isFormulaValue, facetValues, FACET_NONE, FACET_FLAG, UPDATE_BUCKETS, BRANCH_KEY } from '/shared/model.js';
import { perfAdd } from '/app/perf.js';
import { branchFocusId, toggleBranchFocus } from '/app/core.js';
import { branchFoldControl } from '/app/pickers.js';
import { STATUS_TAG, SYSTEM_TAG } from '/shared/reserved.js';
import { defaultTag, facetLabel } from '/shared/system-i18n.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

/** System tags included in the analysis: those with few distinct values that help to see the status. */
const SYS_FACETS = [SYSTEM_TAG.updated, SYSTEM_TAG.depth];
/** Name of a tag value on the screen. Fixed values such as FACET_NONE are Japanese in the data. */
const valueLabel = (key, v) => facetLabel(S.locale, key, v);
const MAX_VALUES = 15; // For tags with more distinct values, show only the most frequent ones

// ---------- State ----------
/** { id, key } during analysis, or null if the target node no longer exists. */
export const analysisState = () => { const a = S.ui.analysis; return a && S.index?.has(a.id) ? a : null; };
/** Start or move the analysis to the branch of a node. */
export function startAnalysis(id) {
  const n = S.index.get(id)?.node;
  if (!n) return false;
  if (!n.children.length) { notify(localized('Select a node with children'), 'warn'); return false; }
  if (S.ui.analysis?.id !== id || S.ui.analysis?.sel) { const { sel, ...a } = S.ui.analysis || {}; setUI({ analysis: { ...a, id, key: a.key || null } }, { type: 'analysis', id, text: oneLine(n.text, 40) }); }
  return true;
}
/** Start the analysis of several nodes: set ids in the selection filter and keep its conditions. */
export function startSel(ids) {
  const patch = {};
  if (!S.ui.analysis?.sel || S.ui.analysis?.id) { const { id, ...a } = S.ui.analysis || {}; patch.analysis = { ...a, sel: true }; }
  if (selFilterIds().join() !== ids.join()) { const f = selFilterRaw(); patch.selFilter = Object.keys(f).length ? { ...f, ids } : { ids }; }
  if (Object.keys(patch).length) setUI(patch, { type: 'analysis', sel: ids.length });
}
/** End the analysis: remove the bars of the branch or selection. The filter and chart settings stay. */
export const stopAnalysis = () => {
  const a = S.ui.analysis;
  if (!a?.id && !a?.sel) return;
  const { id, sel, ...rest } = a;
  setUI({ analysis: rest.key || rest.all ? rest : null }, { type: 'analysis', id: null });
};
/** Move the target by selecting the node. The window follows the selection and shows its breakdown. */
// Wait until the click is handled. A redraw during handling would detach the pressed button and close the window.
const goTo = (nid) => setTimeout(() => { select([nid]); startAnalysis(nid); }, 0);
/** Set the tag used for counts and colors, shared by the ▽ window and the bars of the whole map. */
const setKey = (key) => setUI({ analysis: { ...(S.ui.analysis || {}), key } });

// ---------- Bars for the whole map (ui.analysis.all) ----------
/** Whether every node with children in the map shows a bar with the breakdown of its descendants. */
export const allBars = () => !!S.ui.analysis?.all;
export const setAllBars = (on) => setUI({ analysis: { ...(S.ui.analysis || {}), all: !!on } });
/** Whether bars also count nodes without the tag (FACET_NONE). Stored in ui.analysis.none, off by default. */
export const countNone = () => !!S.ui.analysis?.none;
const setCountNone = (on) => setUI({ analysis: { ...(S.ui.analysis || {}), none: !!on } });
/** Whether the value counts in the bars. FACET_NONE counts only with countNone. */
const counted = (v) => v !== FACET_NONE || countNone();
/** Chart switch and choice of the tag, shared by the left filter panel and the ▽ window. */
export function barSwitch(onChange) {
  const on = allBars();
  const { keys } = facetInfo(S.doc.root), key = breakdownKey(keys);
  return h('span', { class: 'an-switch' },
    h('span', { title: localized('Show a stacked bar under each parent node with descendant counts for one tag.') }, localized('Summary bars')),
    h('button', { class: 'an-toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on),
      title: on ? localized('Summary bars appear under every parent. Click to turn them off.') : localized('Click to show summary bars under every parent.'),
      onclick: () => { setAllBars(!on); onChange?.(); } }, h('i'), on ? 'ON' : 'OFF'),
    keys.size ? h('select', { class: 'narrow', title: localized('Tag to count and use for colors in descendant filters'), onchange: (e) => { setKey(e.target.value); onChange?.(); } },
      [...keys.keys()].map((k) => h('option', { value: k, selected: k === key }, systemLabel(k)))) : null,
    noneSwitch(onChange));
}
/** Switch for counting nodes without the tag. Off by default. */
function noneSwitch(onChange) {
  const on = countNone();
  return h('span', { class: 'an-switch an-none' },
    h('span', { title: localized('Choose whether to count nodes without the selected tag.') }, localized('Include untagged nodes')),
    h('button', { class: 'an-toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on),
      title: on ? localized('Nodes without this tag count as (none). Click to exclude them.') : localized('Only nodes with this tag are counted. Click to include untagged nodes as (none).'),
      onclick: () => { setCountNone(!on); onChange?.(); } }, h('i'), on ? 'ON' : 'OFF'));
}

// ---------- Counting ----------
/**
 * The "Focus on this branch" switch: when on, the whole map shows only this node and its descendants (display mode and
 * highlight follow the filter panel)
 */
function focusSwitch(id, then) {
  const on = branchFocusId() === id;
  return h('div', { class: 'an-switch an-focus' },
    h('span', { title: localized('Filters the whole map to this node and its descendants (display mode and highlight follow the filter panel)') }, localized('Focus on this branch')),
    h('button', { class: 'an-toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on),
      title: on ? localized('ON: the whole map is filtered to this branch (click to turn off)') : localized('OFF: click to filter the whole map to this node and its descendants'),
      onclick: () => setTimeout(then(() => toggleBranchFocus(id)), 0) }, h('i'), on ? 'ON' : 'OFF'));
}

// ---------- Counting ----------
const attrsOf = (n) => condAttrs(n, S.sys?.get(n.id)); // The same values that filters compare (results for formulas)
const descendants = (root) => { const out = []; for (const c of root.children) walk(c, (x) => { out.push(x); }); return out; };
const passes = (n, f) => isEmptyFilter(f) || matchFilter(n, f, S.doc, S.sys?.get(n.id));

let infoCache = { doc: null, sys: null, by: new Map() }; // Per branch, because the whole map and the ▽ branch are used at the same time
/** Descendants of the branch, and tags to show as Map(value to count). */
const facetInfo = (root) => facetInfoOf(root.id, () => descendants(root));
/** Tags to show for the selected nodes (tops) and their descendants. */
const selInfo = (tops) => facetInfoOf('sel:' + tops.map((n) => n.id).join(), () => { const out = []; for (const t of tops) walk(t, (x) => { out.push(x); }); return out; });
/** Nodes to analyze (cached under sid), and tags to show as Map(value to count). */
function facetInfoOf(sid, getNodes) {
  if (infoCache.doc !== S.doc || infoCache.sys !== S.sys) infoCache = { doc: S.doc, sys: S.sys, by: new Map() };
  const hit = infoCache.by.get(sid);
  if (hit) return hit;
  const t0 = performance.now();
  const nodes = getNodes();
  const own = new Set();
  for (const n of nodes) for (const [k, v] of Object.entries(n.meta.attrs)) if (!isFormulaValue(v)) own.add(k);
  const keys = new Map();
  for (const k of [...[...own].sort((a, b) => a.localeCompare(b, 'ja')), ...SYS_FACETS]) keys.set(k, new Map());
  for (const n of nodes) {
    const a = attrsOf(n);
    for (const [k, m] of keys) for (const x of facetValues(a[k])) m.set(x, (m.get(x) || 0) + 1);
  }
  // Leave out system tags that have the same value on every node, since they tell nothing
  for (const k of SYS_FACETS) if (keys.get(k).size < 2) keys.delete(k);
  const info = { id: sid, nodes, keys };
  infoCache.by.set(sid, info);
  perfAdd('analysis.facets', performance.now() - t0);
  return info;
}
/**
 * Order of values: as in the tag definition (periods for updated, numbers for depth), then by count. FACET_NONE comes
 * last.
 */
function orderValues(key, m) {
  const opts = key === SYSTEM_TAG.updated ? UPDATE_BUCKETS : S.doc.schema.attrs[key]?.options || [];
  const rank = (v) => (v === FACET_NONE ? 2e9 : opts.includes(v) ? opts.indexOf(v) : 1e9);
  return [...m.keys()].sort((a, b) => rank(a) - rank(b) || (key === SYSTEM_TAG.depth ? Number(a) - Number(b) : (m.get(b) - m.get(a)) || a.localeCompare(b, 'ja')));
}
/** Tag used for the breakdown: the chosen one, then the status tag, then a tag with defined choices, then the first tag. */
function breakdownKey(keys) {
  const want = S.ui.analysis?.key;
  if (want && keys.has(want)) return want;
  const status = defaultTag((key) => keys.has(key), STATUS_TAG);
  if (keys.has(status)) return status;
  return [...keys.keys()].find((k) => S.doc.schema.attrs[k]?.type === 'select') || [...keys.keys()][0] || null;
}

// ---------- Changing the filter (branch or selection) ----------
// sc (target): { get: () => conditions, set: (conditions) => saves them }
function putFacets(sc, fc) {
  const f = { ...sc.get() };
  for (const k of Object.keys(fc)) if (!fc[k]?.length) delete fc[k];
  if (Object.keys(fc).length) f.facets = fc; else delete f.facets;
  sc.set(f);
}
function toggleFacet(sc, key, v, only = false) {
  const fc = { ...(sc.get().facets || {}) }, list = fc[key] || [];
  fc[key] = only ? (list.length === 1 && list[0] === v ? [] : [v]) : list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
  putFacets(sc, fc);
}
const clearFacet = (sc, key) => { const fc = { ...(sc.get().facets || {}) }; delete fc[key]; putFacets(sc, fc); };

// ---------- Display ----------
/**
 * Analysis shown in the ▽ window. target: a node ID (its descendants) or { sel: [node…] } (the nodes and their
 * descendants).
 * onChange: function that redraws the window after a change.
 */
export function renderAnalysis(target, { onChange } = {}) {
  const isSel = typeof target === 'object' && !!target?.sel;
  let sc, info, kidsOf, foldRoots, id = isSel ? null : target;
  if (isSel) {
    const tops = selTops(target.sel), ids = tops.map((n) => n.id);
    if (!tops.length) return h('p', { class: 'muted' }, localized('Select a node.'));
    info = selInfo(tops); kidsOf = tops; foldRoots = tops;
    sc = { get: () => selFilterRaw(), set: (f) => setSelFilter(f, ids) };
  } else {
    const root = S.index.get(id)?.node;
    if (!root) return h('p', { class: 'muted' }, localized('The selected node could not be found.'));
    if (!root.children.length) return h('p', { class: 'muted' }, localized('Select a node with children.'));
    info = facetInfo(root); kidsOf = root.children; foldRoots = [root];
    sc = { get: () => branchFilterRaw(id) || {}, set: (f) => setBranchFilter(id, f) };
  }
  const { nodes, keys } = info;
  const f = sc.get(), fc = f.facets || {}, active = !isEmptyFilter(f);
  const kw = isSel ? localized('this node') : localized('this child'), where = isSel ? localized('the selection') : localized('this branch');
  const then = (fn) => (e) => { fn(e); onChange?.(); };
  const matched = new Set(nodes.filter((n) => passes(n, f)).map((n) => n.id));
  const key = breakdownKey(keys);
  const order = key ? orderValues(key, keys.get(key)) : [];

  // Breakdown of all descendants by value, the same as the bar of the target node on the map. Click a segment to
  // filter by its value.
  const totCnt = new Map([...(key ? keys.get(key) : new Map())].filter(([v]) => counted(v))), totHit = new Map(); // Count FACET_NONE only while the switch is on
  if (key) for (const n of nodes) if (matched.has(n.id)) for (const v of facetValues(attrsOf(n)[key])) totHit.set(v, (totHit.get(v) || 0) + 1);
  const totSum = [...totCnt.values()].reduce((a, b) => a + b, 0) || 1;
  const totSel = (key && fc[key]) || [];
  const totalBar = key ? h('div', { class: 'an-total' },
    h('div', { class: 'an-tstack' }, order.filter((v) => totCnt.get(v)).map((v) => {
      const c = totCnt.get(v), pct = (c / totSum) * 100;
      return h('i', { class: totSel.length && !totSel.includes(v) ? 'off' : '',
        style: { width: pct + '%', background: valueColor(key, v, order.indexOf(v)) },
        title: localized('{value1}: {value2} · {value3} ({value4}%){value5}\nClick to toggle “{value6}”. Shift+click to keep only “{value7}”.', { value1: (systemLabel(key)), value2: (valueLabel(key, v)), value3: (c), value4: (Math.round(pct)), value5: (active ? localized(' ({value1} matching)', { value1: (totHit.get(v) || 0) }) : ''), value6: (valueLabel(key, v)), value7: (valueLabel(key, v)) }),
        onclick: then((e) => toggleFacet(sc, key, v, e.shiftKey)) }, pct >= 8 ? String(c) : '');
    })),
    h('span', { class: 'an-num' }, active ? `${matched.size}/${nodes.length}` : String(nodes.length))) : null;

  // Breakdown by child, with colors for the values of each child and its descendants.
  // Clicking a child's name filters to that child and its descendants (SYSTEM_TAG.branch in facets; one match is
  // enough).
  // Counts ignore the chosen children, so that the numbers of the others stay visible.
  const pickedKids = fc[BRANCH_KEY] || [];
  const kidF = { ...f, facets: { ...fc } };
  delete kidF.facets[BRANCH_KEY];
  const kidActive = !isEmptyFilter(kidF);
  const kidMatched = new Set(nodes.filter((n) => passes(n, kidF)).map((n) => n.id));
  const childRows = kidsOf.map((c) => {
    const sub = [];
    walk(c, (x) => { sub.push(x); });
    const cnt = new Map(), hit = new Map();
    for (const x of sub) for (const v of facetValues(attrsOf(x)[key])) { if (!counted(v)) continue; cnt.set(v, (cnt.get(v) || 0) + 1); if (kidMatched.has(x.id)) hit.set(v, (hit.get(v) || 0) + 1); }
    const sum = [...cnt.values()].reduce((a, b) => a + b, 0) || 1;
    const m = sub.filter((x) => kidMatched.has(x.id)).length;
    const sel = fc[key] || [], picked = pickedKids.includes(c.id);
    return h('div', { class: 'an-crow' + (picked ? ' on' : '') + ((kidActive && !m) || (pickedKids.length && !picked) ? ' none' : '') },
      h('button', { class: 'an-cname' + (picked ? ' on' : ''), title: oneLine(c.text, 200) + localized('\nClick to toggle {value1} and its descendants. Multiple selections match any one.\nShift+click to keep only {value2}{value3}.', { value1: (kw), value2: (kw), value3: (c.children.length ? localized('\nClick Open on the right to see the breakdown for {value1}.', { value1: (kw) }) : '') }),
        onclick: then((e) => toggleFacet(sc, BRANCH_KEY, c.id, e.shiftKey)) }, h('span', { class: 'an-check' }, picked ? '✓' : ''), oneLine(c.text, 40)),
      h('span', { class: 'an-stack', title: order.filter((v) => cnt.get(v)).map((v) => localized('{value1}: {value2}', { value1: (valueLabel(key, v)), value2: (cnt.get(v)) }) + (active ? localized(' ({value1} matching)', { value1: (hit.get(v) || 0) }) : '')).join('\n') },
        order.filter((v) => cnt.get(v)).map((v, i) => h('i', {
          class: sel.length && !sel.includes(v) ? 'off' : '',
          style: { width: (cnt.get(v) / sum) * 100 + '%', background: valueColor(key, v, order.indexOf(v)) },
          title: localized('{value1}: {value2} · {value3}{value4}\nClick to toggle “{value5}”. Shift+click to keep only “{value6}”.', { value1: (systemLabel(key)), value2: (valueLabel(key, v)), value3: (cnt.get(v)), value4: (active ? localized(' ({value1} matching)', { value1: (hit.get(v) || 0) }) : ''), value5: (valueLabel(key, v)), value6: (valueLabel(key, v)) }),
          onclick: then((e) => toggleFacet(sc, key, v, e.shiftKey)),
        }))),
      h('span', { class: 'an-num' }, kidActive ? `${m}/${sub.length}` : String(sub.length)),
      c.children.length ? h('button', { class: 'mini an-drill', title: localized('Open the breakdown for {value1} and select the node. Use ↑ Parent to go back.', { value1: (kw) }), onclick: then(() => goTo(c.id)) }, localized('Open')) : h('span', { class: 'an-drill' }));
  });

  // Counts by value for each tag. The strong bar is what remains with the conditions of the other tags, and the light
  // bar is the total.
  const facetBlocks = [...keys.entries()].sort((a, b) => (a[0] === key ? -1 : b[0] === key ? 1 : 0)).map(([k, m]) => {
    const vals = orderValues(k, m), shown = vals.length > MAX_VALUES ? [...vals].sort((a, b) => m.get(b) - m.get(a)).slice(0, MAX_VALUES) : vals;
    const others = { ...f, facets: { ...fc } };
    delete others.facets[k];
    const base = nodes.filter((n) => passes(n, others));
    const avail = new Map();
    for (const n of base) for (const v of facetValues(attrsOf(n)[k])) avail.set(v, (avail.get(v) || 0) + 1);
    const max = Math.max(1, ...vals.map((v) => m.get(v)));
    const sel = fc[k] || [];
    return h('div', { class: 'an-facet' + (sel.length ? ' on' : '') },
      h('div', { class: 'an-fhead' },
        h('b', { title: tagPath(k) }, systemLabel(k)),
        k === key ? h('span', { class: 'muted small' }, localized(' (bar color)')) : h('button', { class: 'linklike small', title: localized('Use this tag to color child breakdowns and bars'), onclick: then(() => setKey(k)) }, localized('Color by this tag')),
        sel.length ? h('button', { class: 'mini', title: localized('Clear the filter for “{value1}”', { value1: (systemLabel(k)) }), onclick: then(() => clearFacet(sc, k)) }, localized('× Clear')) : null),
      shown.map((v) => {
        const on = sel.includes(v), a = avail.get(v) || 0, t = m.get(v);
        return h('button', { class: 'an-val' + (on ? ' on' : '') + (!a && !on ? ' zero' : ''),
          title: localized('{value1}: {value2}\nTotal: {value3}. Matching current conditions: {value4}.\nClick to toggle this value. Values for the same tag match any one.\nShift+click to keep only “{value5}”.', { value1: (systemLabel(k)), value2: (valueLabel(k, v)), value3: (t), value4: (a), value5: (valueLabel(k, v)) }),
          onclick: then((e) => toggleFacet(sc, k, v, e.shiftKey)) },
          h('span', { class: 'an-check' }, on ? '✓' : ''),
          h('i', { class: 'an-dot', style: { background: valueColor(k, v, vals.indexOf(v)) } }),
          h('span', { class: 'an-vname' }, valueLabel(k, v)),
          h('span', { class: 'an-bar' }, h('i', { class: 'all', style: { width: (t / max) * 100 + '%' } }), h('i', { class: 'now', style: { width: (a / max) * 100 + '%', background: valueColor(k, v, vals.indexOf(v)) } })),
          h('span', { class: 'an-num' }, a === t ? String(t) : `${a}/${t}`));
      }),
      shown.length < vals.length ? h('div', { class: 'muted small' }, localized('{value1} less common values are hidden', { value1: (vals.length - shown.length) })) : null);
  });

  const search = h('input', { type: 'search', 'data-key': 'an-text', value: f.text || '', placeholder: localized('Filter text within {value1}', { value1: (where) }),
    oninput: (e) => { const nf = { ...sc.get(), text: e.target.value.trim() }; sc.set(nf); onChange?.(); } });
  return h('div', { class: 'analysis' },
    h('div', { class: 'an-head' + (active ? ' on' : '') },
      isSel ? h('div', { class: 'an-target' },
        h('b', { class: 'an-title an-seltitle', title: kidsOf.map((n) => oneLine(n.text, 60)).join('\n') }, localized('◫ Selected nodes and their descendants ({value1})', { value1: (kidsOf.length) })))
      : [h('div', { class: 'an-target' },
        h('b', { class: 'an-title', title: oneLine(S.index.get(id).node.text, 300) }, '⑂ ' + oneLine(S.index.get(id).node.text, 80)),
        S.index.get(id)?.parent ? h('button', { class: 'mini an-up', title: localized('Return to the breakdown for “{value1}”', { value1: (oneLine(S.index.get(id).parent.text, 30)) }), onclick: then(() => goTo(S.index.get(id).parent.id)) }, localized('↑ Parent')) : null),
        focusSwitch(id, then)],
      branchFoldControl(foldRoots),
      h('div', { class: 'an-count' },
        h('b', {}, active ? localized('Matching: {value1} of {value2}', { value1: (matched.size), value2: (nodes.length) }) : isSel ? localized('Nodes in scope: {value1}', { value1: (nodes.length) }) : localized('Descendants: {value1}', { value1: (nodes.length) })),
        active ? h('button', { class: 'mini', title: localized('Clear all filters for {value1}', { value1: (where) }), onclick: then(() => sc.set(null)) }, localized('Clear')) : null)),
    search,
    key ? [
      h('div', { class: 'an-sec' }, h('span', { class: 'flabel' }, localized('Overall breakdown')),
        h('select', { class: 'narrow', title: localized('Tag used for colors'), onchange: then((e) => setKey(e.target.value)) }, [...keys.keys()].map((k) => h('option', { value: k, selected: k === key }, systemLabel(k))))),
      totalBar,
      h('div', { class: 'an-legend' }, order.map((v, i) => {
        const on = (fc[key] || []).includes(v);
        return h('button', { class: 'an-leg' + (on ? ' on' : ''), title: localized('{value1}: {value2} · {value3}\nClick to toggle the value. Shift+click to keep only “{value4}”.', { value1: (systemLabel(key)), value2: (valueLabel(key, v)), value3: (totCnt.get(v) || 0), value4: (valueLabel(key, v)) }), onclick: then((e) => toggleFacet(sc, key, v, e.shiftKey)) },
          h('i', { class: 'an-dot', style: { background: valueColor(key, v, i) } }), valueLabel(key, v), h('span', { class: 'an-lnum' }, String(totCnt.get(v) || 0)));
      })),
      h('div', { class: 'an-sec' }, h('span', { class: 'flabel' }, isSel ? localized('Breakdown by selected node') : localized('Breakdown by child')),
        pickedKids.length ? h('button', { class: 'mini', title: isSel ? localized('Clear the node filter and show all selected nodes') : localized('Clear the child filter and show all children'), onclick: then(() => clearFacet(sc, BRANCH_KEY)) }, localized('× Clear {value1} filter ({value2})', { value1: (isSel ? localized('Node') : localized('Child')), value2: (pickedKids.length) })) : null),
      h('div', { class: 'an-children' }, childRows),
      h('div', { class: 'an-sec' }, h('span', { class: 'flabel' }, localized('Filter by tag value'))),
      facetBlocks,
    ] : h('p', { class: 'muted' }, localized('No tags yet in {value1}.', { value1: (where) })),
    h('div', { class: 'an-foot muted small' },
      barSwitch(onChange),
      h('span', {}, localized('Filters only within {value1}. Use the filter panel to change display and highlighting. While this window is open, breakdown bars appear for {value2}. Turn on Summary bars to show them across the map. The filter stays active until you clear it.', { value1: (isSel ? localized('the selected nodes and their descendants') : localized('this branch')), value2: (where) }))));
}

// ---------- Bars on the map ----------
let barCache = null;
/**
 * Bar with the breakdown of descendants for a node with children, otherwise null.
 * Shown on every node with the chart switch on, otherwise within the branch or selection being analyzed.
 */
/** Contents of the bar { key, order, m }, or null for no bar. Reused until the map or settings change. */
function barData(node) {
  if (!node.children?.length) return null;
  const a = S.ui.analysis;
  const tops = allBars() ? [S.doc.root] : a?.sel ? selTops(selFilterIds().map((x) => S.index.get(x).node)) : analysisState() ? [S.index.get(a.id).node] : [];
  if (!tops.length) return null;
  const rootId = tops.map((n) => n.id).join(), want = a?.key, none = countNone();
  if (!barCache || barCache.doc !== S.doc || barCache.sys !== S.sys || barCache.id !== rootId || barCache.want !== want || barCache.none !== none) {
    const t0 = performance.now();
    const { keys } = tops.length === 1 && !a?.sel ? facetInfo(tops[0]) : selInfo(tops);
    const key = breakdownKey(keys);
    const counts = new Map();
    // Add up the values of the descendants from the bottom, without the node itself
    const rec = (n) => {
      const m = new Map();
      for (const c of n.children) {
        for (const v of facetValues(attrsOf(c)[key])) if (counted(v)) m.set(v, (m.get(v) || 0) + 1); // Count nodes without the tag (FACET_NONE) only while the switch is on
        for (const [v, x] of rec(c)) m.set(v, (m.get(v) || 0) + x);
      }
      counts.set(n.id, m);
      return m;
    };
    for (const t of tops) rec(t);
    barCache = { doc: S.doc, sys: S.sys, id: rootId, want, none, key, order: key ? orderValues(key, keys.get(key)) : [], counts };
    perfAdd('analysis.bars', performance.now() - t0);
  }
  const { key, order, counts } = barCache;
  const m = counts.get(node.id);
  if (!key || !m || !m.size) return null; // No bar if nothing is counted
  return { key, order, m };
}
/**
 * Fingerprint of the bar, which lets the map view redraw only changed nodes. It changes with the values of the
 * descendants.
 */
const barKey = (node) => { const d = barData(node); return d ? d.key + '|' + d.order.join(',') + '|' + JSON.stringify([...d.m]) : ''; };
export function analysisBar(node) {
  const d = barData(node);
  if (!d) return null;
  const { key, order, m } = d;
  const sum = [...m.values()].reduce((x, y) => x + y, 0) || 1;
  return h('span', { class: 'abar', title: localized('Descendant breakdown for “{value1}”\n', { value1: (systemLabel(key)) }) + order.filter((v) => m.get(v)).map((v) => localized('{value1}: {value2}', { value1: (valueLabel(key, v)), value2: (m.get(v)) })).join('\n') },
    order.filter((v) => m.get(v)).map((v) => h('i', { style: { width: (m.get(v) / sum) * 100 + '%', background: valueColor(key, v, order.indexOf(v)) } })));
}

// ---------- Plugin entry point, called when on ----------
export default function (api) {
  // Bars on the map (bar position of a node)
  api.decorate({ id: 'analysis-bar', where: 'bar', render: (n) => analysisBar(n), key: (n) => barKey(n) });
  // Left filter panel: chart switch and tag
  api.filterSection({ id: 'analysis-switch', render: () => barSwitch() });
  // Contents of the ▽ window. open is called when the window sets its target (starts the analysis and its bars),
  // close when it closes (removes them).
  api.branchPanel({
    id: 'analysis',
    render: (target, opts) => renderAnalysis(target, opts),
    open: (target) => { if (target?.sel) startSel(target.sel); else if (S.ui.analysis?.id !== target || S.ui.analysis?.sel) startAnalysis(target); },
    close: () => stopAnalysis(),
  });
  // When turned off, stop the analysis of the branch. The filter and chart settings stay.
  return () => { barCache = null; infoCache = { doc: null, sys: null, by: new Map() }; };
}
