// Left panel: filter, sorting, and saved views; groups; Git history; and what the AI sees (operation history)
import { choices } from '/app/choices.js';
import { S, on, act, call, setSort, select, setUI, filterStats, filterTarget, h, fmtDate, actorLabel, allAttrKeys, notify, rememberFilter, filterLabel, branchFilterOf, filterGroups, toggleGroupFilter, clearGroupFilter, clearAllFilters, filterConds, tagColor, GROUP_COLOR, toggleValueFilter, valueFiltered, docStats, valuesOf, chipCondCount, condModeSwitch, condModeOf, filterModeSwitch, settleFilter, highlightSwitch, applyFilterConds, selectedNodes, selFilterOf, selFilterIds, setSelFilter, filterSections, safeRender, leftTabList, pluginErrors, targetActionParts, systemLabel, systemDescription, systemValue, tagText, tagPath } from '/app/core.js';
import { editInPlace } from '/app/inline.js';
import { colorButton, tagColorDot } from '/app/colorpick.js';
import { attachSuggest } from '/app/suggest.js';
import { askConfirm, openDialog } from '/app/dialog.js';
import { debounced } from '/app/numfield.js';
import { recallSection } from '/app/recall.js';
import { structSection } from '/app/struct.js';
import { IS_VIEW } from '/app/subwindow.js';
import { groupSelection, matchStepper } from '/app/actions.js';
import { renderDisplaySettings } from '/app/panels/display.js';
import { openBranchFilter } from '/app/pickers.js';
/** What plugins add to a group row. It is needed twice in one rendering, so build it once per group */
const gpartsCache = new WeakMap();
const gparts = (g) => { if (!gpartsCache.has(g)) gpartsCache.set(g, targetActionParts({ kind: 'group', id: g.id })); return gpartsCache.get(g); };
import { perfStart } from '/app/perf.js';
import { oneLine, attrDepth, SYSTEM_TAGS, UPDATE_BUCKETS } from '/shared/model.js';
import { canonicalSystemValue } from '/shared/system-i18n.js';
import { SYSTEM_TAG } from '/shared/reserved.js';
import { textFor } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);

let host, body;
// leftTabList() in app/core.js gives the order of the tabs: those of the app plus those of plugins, such as the
// references tab of plugins/refs/
const KIND = { boundary: localized('Boundary'), summary: localized('Summary'), set: localized('Set') };

// ---------- Filter ----------
let filterTimer = null;
let valDraft = { key: '', op: 'eq', value: '' }; // Condition being entered under "filter by value", not yet part of the filter
let typing = null; // Text typed in the search field but not applied yet { text, map } (applied 250 ms after the last key)
const dropTyping = () => { clearTimeout(filterTimer); typing = null; };
/**
 * Merge p into the current filter. Text that is waiting is included too, so removing a condition does not bring back
 * old contents
 */
function patchFilter(p) {
  const f = { ...(S.ui.filter || {}), ...(typing?.map === S.ui.map ? { text: typing.text } : {}), ...p };
  dropTyping();
  for (const [k, v] of Object.entries(f)) if (v === '' || v === null || v === undefined || v === false || (Array.isArray(v) && !v.length)) delete f[k];
  const next = settleFilter(f);
  setUI({ filter: next }, { type: 'filter', filter: next });
  rememberLater(next);
}
function typeText(text) {
  dropTyping();
  typing = { text, map: S.ui.map };
  filterTimer = setTimeout(() => { if (typing?.map === S.ui.map) patchFilter({}); else dropTyping(); }, 250);
}
// Record recent filters only after typing stops, so that unfinished searches are not remembered one by one
const rememberLater = debounced((f) => rememberFilter(f), 1500);
const SORTS = [['', localized('Manual (saved order)')], ['text', localized('Text')], ['updatedAt', localized('Updated at')], ['createdAt', localized('Created at')], ['children', localized('Children')], ['near', localized('Strongest connection (from the origin)')]];

/** Chips for filtering by system tags: update period, and the levels in this map */
function sysQuickChips() {
  const count = (k, v) => docStats().values.get(k)?.get(String(v)) || 0; // From the totals of the whole map
  const chip = (k, v, label) => {
    const n = count(k, v), on = valueFiltered(k, v);
    return n || on ? h('button', { class: 'tag chip tag-sys' + (on ? ' on' : ''), title: localized('Filter by {attribute}: {value}. Click again to clear.', { attribute: systemLabel(k), value: systemValue(k, v) }), onclick: () => toggleValueFilter(k, v) }, label, ' ', h('small', {}, n)) : null;
  };
  const depths = [...new Set([...(S.sys?.values() || [])].map((a) => a[SYSTEM_TAG.depth]))].sort((a, b) => a - b);
  const items = [
    ...UPDATE_BUCKETS.slice(0, -1).map((value) => chip(SYSTEM_TAG.updated, value, localized('Updated: {value}', { value: systemValue(SYSTEM_TAG.updated, value) }))),
    ...depths.map((d) => chip(SYSTEM_TAG.depth, d, localized('Depth {depth}', { depth: d }))),
  ].filter(Boolean);
  return items.length ? items : [h('span', { class: 'muted' }, localized('None yet'))];
}

/**
 * Choices when filtering by value: values of the chosen attribute in this map, or the list of periods for the update
 * system tag
 */
function filterValueChoices(key) {
  if (!key) return [];
  return key === SYSTEM_TAG.updated ? UPDATE_BUCKETS.map((value) => systemValue(key, value)) : valuesOf(key);
}

/**
 * Button for the branch filter. Opens the same window as ▽ beside a node (openBranchFilter in app/pickers.js).
 * Enabled only when one node with children is selected (branch filter) or several nodes are selected (selection
 * filter)
 */
function analysisSection() {
  const sels = selectedNodes(), sel = sels[0] || null, multi = sels.length > 1, can = multi || !!sel?.children.length;
  return h('div', { class: 'an-start left-analysis-btn' },
    h('button', { disabled: !can,
      title: !sel ? localized('Select a node on the map. Select multiple nodes to filter them and their descendants.') : !can ? localized('Select a node with children, or select multiple nodes.')
        : multi ? localized('View the breakdown and filter the {value1} selected nodes and their descendants', { value1: (sels.length) }) : localized('View the breakdown and filter descendants of “{value1}”. This also opens from ▽ next to the node.', { value1: (oneLine(sel.text, 30)) }),
      // Open after the click has been handled, so that the same click does not count as outside the window and close
      // it. The window appears below this button
      'data-key': 'left-an-open', onclick: (e) => { const a = e.currentTarget; setTimeout(() => openBranchFilter(a), 0); } }, multi ? localized('▽ Filter selection ({value1})', { value1: (sels.length) }) : localized('▽ Filter descendants')),
    filterTarget() ? null : filterSections.map((d) => safeRender(d))); // Sections added by plugins, such as the chart switch and tag of the branch analysis plugin for the whole map
}

/**
 * Below the search field, fixed at the top: counts, stepping through matches, and active conditions (one per line, ×
 * removes one).
 * Order: map conditions, focused branch, branch filters, selection filter. While typing in the search field, only this
 * part is redrawn (guarded).
 */
function topStatus() {
  const f = S.ui.filter || {}, stats = filterStats(), target = filterTarget(), selF = selFilterOf(), selIds = selFilterIds();
  const conds = filterConds(f), any = condModeOf(f) === 'any' && conds.filter((c) => c.chip).length > 1;
  const name = target?.name || localized('node');
  let seen = false;
  const row = (main, title, off) => h('div', { class: 'cond-item' }, main, h('button', { class: 'mini', title, 'aria-label': title, onclick: off }, '×'));
  const text = (...parts) => h('span', { class: 'cond-text', title: parts.join('') }, parts);
  const rows = conds.map((c) => {
    const or = c.chip && any && seen ? [localized('or'), ' '] : [];
    seen ||= !!c.chip;
    return row(text(...or, ...(c.head ? [c.head, ': '] : []), c.text), localized('Remove this condition'), () => patchFilter(c.drop));
  });
  if (stats?.focus) rows.push(row(text(localized('Focused branch: {name}', { name: oneLine(S.index.get(stats.focus).node.text, 30) })), localized('Clear the focused branch'), () => setUI({ branchFocus: null }, { type: 'branch_filter', id: stats.focus, branchFocus: null })));
  for (const id of Object.keys(S.ui.branchFilters || {})) {
    const bf = S.index.has(id) && branchFilterOf(id);
    if (bf) rows.push(row(h('button', { class: 'linklike', title: localized('Select this branch'), onclick: () => select([id]) }, localized('▽ Branch “{name}”: {filter}', { name: oneLine(S.index.get(id).node.text, 12), filter: filterLabel(bf) })), localized('Clear this branch filter'),
      () => { const all = { ...S.ui.branchFilters }; delete all[id]; setUI({ branchFilters: all }, { type: 'branch_filter', id, filter: null }); }));
  }
  if (selF) rows.push(row(h('button', { class: 'linklike', title: localized('Reselect the nodes covered by this filter'), onclick: () => select(selIds) }, localized('◫ Selected nodes ({value1}): {value2}', { value1: selIds.length, value2: filterLabel(selF.f) })), localized('Clear selection filter'), () => setSelFilter(null, [])));
  const none = stats?.active && !stats.matched;
  return [
    h('div', { class: 'stats' }, h('span', {}, stats?.active ? localized('Matching: {value1} of {value2}', { value1: stats.matched, value2: stats.total }) : localized('Showing all {value1}', { value1: stats?.total ?? 0 })),
      stats?.active ? h('button', { class: 'mini', title: localized('Clear map and branch filters. Display and highlighting settings stay in place.'), onclick: () => { dropTyping(); clearAllFilters(); } }, localized('Clear all')) : null),
    stats?.active ? h('div', { class: 'f-step', title: localized('Selects each matching {name} in the order shown on the screen, opening hidden places as needed', { name }) }, localized('Step through (F3 / Shift+F3)'), matchStepper()) : null,
    rows.length ? h('div', { class: 'cond-list' }, rows) : null,
    // The list above shows which conditions overlap when nothing matches
    none ? h('p', { class: 'muted small' }, rows.length > 1 ? localized('No {name} matches every condition. Removing one with × may bring up results.', { name }) : localized('No {name} matches every condition', { name })) : null,
  ].filter(Boolean);
}

/** Dim the nodes unrelated to the selected node (ui.focusDim, shared by all maps; focusKeep in app/views/mapview.js) */
const focusDimRow = () => h('div', { class: 'cond-line' }, h('span', { class: 'cond-sub', title: localized('Dims nodes unrelated to the selected node on the map. Works without conditions and follows the selection.') }, localized('Dim outside focus')), choices('focus-dim', [
  ['off', localized('Off'), localized('Do not dim nodes by selection')],
  ['family', localized('Family'), localized('Keep the ancestors, siblings, and descendants of the selected node')],
  ['branch', localized('Same branch'), localized('Keep the whole large branch that contains the selected node, counted from where the map first splits')],
], S.ui.focusDim || 'off', (v) => { const focusDim = v === 'off' ? null : v; setUI({ focusDim }, { type: 'focus_dim', focusDim }); }));

function renderFilter() {
  const f = S.ui.filter || {}, sort = S.ui.sort || {};
  const tags = allAttrKeys().filter(([, n]) => n > 0), groups = S.doc.groups || [], keys = tags.map(([k]) => k);
  const authors = [...new Set([...S.index.values()].flatMap(({ node }) => [node.meta.system.createdBy, node.meta.system.updatedBy]))];
  const allConds = [...(f.attrs || []), ...(f.custom || [])].filter((c) => c?.key);
  // Value conditions: the inputs only add new conditions, and all active ones are listed at the top (topStatus)
  const OPL = { eq: '＝', ne: '≠', contains: localized('Contains'), gt: '＞', gte: '≧', lt: '＜', lte: '≦', exists: localized('Exists') };
  const modePatch = f.condMode ? {} : { condMode: chipCondCount(f) ? condModeOf(f) : 'all', tagMode: null };
  const addCond = () => {
    const d = valDraft, c = { key: d.key, op: d.op || 'eq', value: canonicalSystemValue(d.key, String(d.value ?? '').trim()) };
    if (!c.key) { notify(localized('Choose an attribute'), 'warn'); return; }
    if (c.op !== 'exists' && !c.value) { notify(localized('Enter a value'), 'warn'); return; }
    if (c.op === 'exists') delete c.value;
    if (allConds.some((x) => x.key === c.key && (x.op || 'eq') === c.op && String(x.value ?? '') === String(c.value ?? ''))) { notify(localized('This condition already exists'), 'warn'); return; }
    valDraft = { ...d, value: '' };
    patchFilter({ custom: null, attrs: [...allConds, c], ...modePatch });
  };
  const tagPatch = (tags) => (f.condMode ? { tags } : { tags, condMode: chipCondCount(f) ? condModeOf(f) : 'all', tagMode: null });
  const target = filterTarget(); // In a view that lists something other than nodes, such as files (controls for displaying nodes are left out)
  const recents = (S.ui.recentFilters || []).filter((x) => JSON.stringify(x) !== JSON.stringify(S.ui.filter || null));
  return [
    h('div', { class: 'f-top' },
      h('input', { id: 'f-text', type: 'search', value: typing?.text ?? f.text ?? '', placeholder: localized('Search text (Ctrl+F)'), 'aria-label': localized('Search text'), title: localized('Searches text, notes, tag names, and values'), oninput: (e) => typeText(e.target.value) }),
      h('div', { id: 'f-status' }, topStatus())),
    target ? h('p', { class: 'muted small' }, target.note) : null,
    analysisSection(),
    recallSection(),
    target ? null : structSection(),
    // Keep the same height even without conditions, so that nothing moves
    h('div', { class: 'cond-bar' + (chipCondCount(f) ? '' : ' idle') + (S.ui.view === 'map' ? ' focus' : '') },
      h('div', { class: 'cond-line' }, h('span', { class: 'cond-label' }, chipCondCount(f) ? localized('Tag conditions ({value1})', { value1: (chipCondCount(f)) }) : localized('Tag conditions')), condModeSwitch(f)),
      h('div', { class: 'cond-line' }, h('span', { class: 'cond-sub' }, localized('Display')), filterModeSwitch(f)),
      h('div', { class: 'cond-line' }, h('span', { class: 'cond-sub', title: localized('Outline matching nodes in any display mode') }, localized('Highlight')), highlightSwitch(f)),
      S.ui.view === 'map' ? focusDimRow() : null),
    h('div', { class: 'field' }, h('span', { class: 'flabel' }, localized('Tags and attributes')),
      h('div', { class: 'tag-editor' }, tags.length ? tags.map(([t, n]) => h('button', { class: 'tag chip' + ((f.tags || []).includes(t) ? ' on' : ''), style: { '--tc': tagColor(t) }, title: tagPath(t) + (attrDepth(t) ? '' : localized(' (includes nested tags)')), onclick: () => { const cur = f.tags || []; patchFilter(tagPatch(cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t])); } }, tagColorDot(t), attrDepth(t) ? h('span', { class: 'muted' }, '…/') : null, `${tagText(t)} `, h('small', {}, n))) : h('span', { class: 'muted' }, localized('No tags yet')))),
    // System tags (automatic): click a common value to filter, and again to remove it
    h('div', { class: 'field' }, h('span', { class: 'flabel' }, localized('System (automatic)')),
      h('div', { class: 'tag-editor' }, sysQuickChips())),
    h('div', { class: 'row tight' },
      h('label', { class: 'field' }, h('span', { class: 'flabel' }, localized('Updated by')), h('select', { onchange: (e) => patchFilter({ updatedBy: e.target.value }) }, h('option', { value: '' }, localized('All')), authors.map((a) => h('option', { value: a, selected: f.updatedBy === a }, actorLabel(a))))),
    ),
    groups.length ? h('div', { class: 'field' }, h('span', { class: 'flabel' }, localized('Groups (match any)')),
      h('div', { class: 'tag-editor' }, groups.map((g) => h('button', { class: 'tag chip' + (filterGroups(f).includes(g.id) ? ' on' : ''), style: { '--tc': g.color || GROUP_COLOR }, title: localized('Filter by group “{value1}”. Click again to clear.', { value1: (g.name) }), onclick: () => toggleGroupFilter(g.id) }, h('i', { class: 'dot', style: { background: g.color || GROUP_COLOR } }), g.name)))) : null,
    h('div', { class: 'field' }, h('span', { class: 'flabel' }, localized('Filter by value, such as Priority ≥ 0.5 or Updated = Today')), h('div', { class: 'row tight' },
      h('select', { onchange: (e) => { valDraft.key = e.target.value; } }, h('option', { value: '' }, localized('Attribute…')),
        keys.length ? h('optgroup', { label: localized('Tags and attributes') }, keys.map((k) => h('option', { value: k, selected: valDraft.key === k }, tagPath(k)))) : null,
        // System tags, which follow from the position and state
        h('optgroup', { label: localized('System (automatic)') }, SYSTEM_TAGS.map((k) => h('option', { value: k, selected: valDraft.key === k, title: systemDescription(k) }, systemLabel(k))))),
      h('select', { class: 'narrow', onchange: (e) => { valDraft.op = e.target.value; } }, Object.entries(OPL).map(([v, l]) => h('option', { value: v, selected: (valDraft.op || 'eq') === v }, l))),
      attachSuggest(h('input', { value: valDraft.value ?? '', placeholder: localized('Value'), oninput: (e) => { valDraft.value = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addCond(); } } }), () => filterValueChoices(valDraft.key)),
      h('button', { class: 'mini', title: localized('Add this filter condition (Enter)'), onclick: addCond }, localized('+ Add')),
    )),
    h('div', { class: 'row tight' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!f.hasNote, onchange: (e) => patchFilter({ hasNote: e.target.checked }) }), localized('Has a note')),
    ),

    target ? null : [h('h3', {}, localized('Sort order')),
    h('div', { class: 'row tight' },
      h('select', { onchange: (e) => setSort(e.target.value, sort.dir || 'asc') }, [...SORTS.map(([value, label]) => [value, label]), ...keys.map((k) => ['attr:' + k, localized('Attribute: {attribute}', { attribute: tagPath(k) })]), ...SYSTEM_TAGS.map((k) => ['attr:' + k, localized('System: {attribute}', { attribute: systemLabel(k) })])].map(([v, l]) => h('option', { value: v, selected: (sort.by || '') === v }, l))),
      h('select', { class: 'narrow', disabled: !sort.by, onchange: (e) => setSort(sort.by, e.target.value) }, h('option', { value: 'asc', selected: sort.dir !== 'desc' }, localized('Ascending')), h('option', { value: 'desc', selected: sort.dir === 'desc' }, localized('Descending'))),
    ),
    sort.by && !IS_VIEW ? h('div', { class: 'btns' }, h('button', { title: localized('Save this order in the map data. Press Ctrl+Z to undo.'), onclick: async () => { await act('sort_children', { by: sort.by, dir: sort.dir, recursive: true }); setUI({ sort: null }); notify(localized('Saved the order in the map data')); } }, localized('Save order to map'))) : h('p', { class: 'muted' }, localized('Sorting here applies only to the current view.'))],

    recents.length ? [h('h3', {}, localized('Recent filters')), recents.map((x) => h('div', { class: 'list-row' },
      h('button', { class: 'linklike grow', title: localized('Apply the conditions to the whole map and keep the current display and highlight settings'), onclick: () => applyFilterConds(x) }, '↺ ' + filterLabel(x)),
      h('button', { class: 'mini', title: localized('Remove from list'), onclick: () => setUI({ recentFilters: (S.ui.recentFilters || []).filter((y) => y !== x) }) }, '×')))] : null,

    h('h3', {}, localized('Saved views')),
    (S.doc.views || []).map((v) => h('div', { class: 'list-row' },
      h('button', { class: 'linklike grow', title: localized('Apply'), onclick: () => act('ui_apply_view', { name: v.name }) }, '▶ ' + v.name),
      IS_VIEW ? null : h('button', { class: 'mini', title: localized('Delete'), onclick: async () => {
        const map = S.ui.map;
        if (await askConfirm(localized('Delete saved view'), localized('Delete saved view “{value1}”?', { value1: (v.name) }), localized('Delete'))) act('delete_view', { map, id: v.id });
      } }, '×'))),
    IS_VIEW ? null : h('div', { class: 'btns' }, h('button', { title: localized('Save the current view, layout, filters, and sort order'), onclick: (e) => { const map = S.ui.map; editInPlace(e.currentTarget, { value: '', placeholder: localized('Enter a name and press Enter'), allowEmpty: false, commit: 'always', onSave: (name) => act('save_view', { map, name, view: S.ui.view, layout: S.ui.layout, filter: S.ui.filter || null, sort: S.ui.sort || null }) }).style.width = '220px'; } }, localized('+ Save current view'))),
  ];
}

// ---------- Groups ----------
function renderGroups() {
  const groups = S.doc.groups || [], rels = S.doc.relations || [];
  const text = (id) => oneLine(S.index.get(id)?.node.text, 14);
  const fg = filterGroups(S.ui.filter);
  const stats = filterStats();
  const nameOf = (id) => groups.find((g) => g.id === id || g.name === id)?.name || id;
  return [
    // Filter status, with removal per group or for all
    stats?.active ? h('div', { class: 'stats' }, localized('{matched} of {total} nodes match', { matched: stats.matched, total: stats.total }),
      h('button', { class: 'mini', title: localized('Clear group, tag, text, and branch filters'), onclick: () => { dropTyping(); clearAllFilters(); } }, localized('Clear all'))) : null,
    fg.length ? h('div', { class: 'gfilter' },
      h('div', { class: 'flabel' }, localized('Filtering by group'), h('button', { class: 'mini', title: localized('Clear group filters and keep other conditions'), onclick: clearGroupFilter }, localized('Clear group filters'))),
      h('div', { class: 'tag-editor' }, fg.map((id) => h('span', { class: 'tag chip on', style: { '--tc': groups.find((g) => g.id === id || g.name === id)?.color || GROUP_COLOR } }, nameOf(id), h('button', { title: localized('Clear this group filter'), onclick: () => toggleGroupFilter(id, false) }, '×'))))) : null,

    h('p', { class: 'muted' }, localized('Select nodes to create a group. Use Ctrl+click to select multiple nodes, and 💬 to comment on a group for AI.')),
    h('div', { class: 'btns' },
      h('button', { onclick: () => groupSelection('boundary'), title: localized('Draw a border around a branch') }, localized('+ Boundary')),
      h('button', { onclick: () => groupSelection('summary'), title: localized('Group sibling nodes with a bracket') }, localized('+ Summary')),
      h('button', { onclick: () => groupSelection('set'), title: localized('Create a set across branches') }, localized('+ Set')),
    ),
    groups.length ? null : h('p', { class: 'muted' }, localized('No groups yet.')),
    groups.map((g) => h('div', { class: 'group-card' + (fg.includes(g.id) ? ' filtering' : ''), style: { borderLeftColor: g.color } },
      h('div', { class: 'list-row' },
        colorButton({ cls: 'sw', color: g.color || GROUP_COLOR, title: localized('Color of group “{value1}”', { value1: (g.name) }), onPick: (c) => act('update_group', { id: g.id, color: c }) }),
        h('button', { class: 'linklike grow gname', 'data-gid': g.id, title: localized('Click to rename'), onclick: (e) => { const map = S.ui.map; editInPlace(e.currentTarget, { value: g.name, placeholder: localized('Group name'), allowEmpty: false, onSave: (name) => act('update_group', { map, id: g.id, name }) }); } }, g.name),
        h('span', { class: 'muted' }, localized('Count: {value1}', { value1: (g.nodeIds.length) })),
      ),
      h('div', { class: 'list-row' },
        h('select', { onchange: (e) => act('update_group', { id: g.id, kind: e.target.value }) }, Object.entries(KIND).map(([v, l]) => h('option', { value: v, selected: g.kind === v }, l))),
        h('button', { class: 'mini', title: localized('Select nodes in this group'), onclick: () => select(g.nodeIds) }, localized('Select')),
        h('button', { class: 'mini', title: localized('Add selected nodes to this group'), onclick: () => act('update_group', { id: g.id, addNodeIds: S.ui.selection || [] }) }, localized('+ Selection')),
        fg.includes(g.id)
          ? h('button', { class: 'mini on', title: localized('Clear this group filter'), onclick: () => toggleGroupFilter(g.id, false) }, localized('Clear'))
          : h('button', { class: 'mini', title: localized('Show nodes in this group. With multiple groups, a node can match any of them.'), onclick: () => toggleGroupFilter(g.id, true) }, localized('Filter')),
        ...gparts(g).buttons, // What plugins add to the row, such as 💬 for comments to AI
        h('button', { class: 'mini', title: localized('Delete group (keep nodes)'), onclick: () => act('delete_group', { id: g.id }) }, '×'),
      ),
      gparts(g).below,
    )),
    h('h3', {}, localized('Relationships')),
    rels.length ? rels.map((r) => h('div', { class: 'list-row' }, h('button', { class: 'linklike grow', onclick: () => select([r.from, r.to]) }, `${text(r.from)} → ${text(r.to)}${r.label ? ` (${r.label})` : ''}`), h('button', { class: 'mini', onclick: () => act('delete_relation', { id: r.id }) }, '×')))
      : h('p', { class: 'muted' }, localized('Select two nodes and connect them from the right panel.')),
  ];
}

// ---------- History (Git) ----------
let commits = null;
async function loadHistory() { try { commits = await call('git_history', { limit: 40 }); } catch (err) { commits = []; notify(err.message, 'error'); } if (S.ui.leftTab === 'history') render(); }
async function restore(c, scope) {
  const label = { data: localized('Map data'), tool: localized('App code'), all: localized('Both data and app code') }[scope];
  let p;
  try { p = await call('restore_preview', { commit: c.hash, scope }); } catch (err) { notify(err.message, 'error'); return; }
  const names = (list) => list.slice(0, 6).join(S.locale === 'ja' ? '、' : ', ') + (list.length > 6 ? localized(' and {count} more', { count: list.length - 6 }) : '');
  const what = [
    p.change.length && tn('{count} maps return to their contents at that time: {names}', p.change.length, { names: names(p.change) }),
    p.remove.length && tn('{count} maps made after that time disappear from the list: {names}', p.remove.length, { names: names(p.remove) }),
    p.back.length && tn('{count} maps that existed at that time come back: {names}', p.back.length, { names: names(p.back) }),
    p.others && tn('{count} other files return to that time', p.others),
  ].filter(Boolean);
  if (!what.length) { notify(localized('Nothing would change. The current state is the same as this checkpoint.'), 'info'); return; }
  const locked = scope === 'tool' ? 0 : S.locks.filter((l) => l.by !== 'user').length; // The user may restore anyway
  if (locked) what.push(tn('{count} nodes locked by AIs can change too', locked));
  const keeps = { data: localized('The app itself does not change.'), tool: localized('Your maps do not change.'), all: localized('Backups are not deleted.') }[scope];
  const message = [
    localized('Restore {label} to this checkpoint: {date}', { label, date: fmtDate(c.date) }) + '\n' + c.message,
    (scope === 'tool' ? localized('What happens:') : localized('What happens (this affects all maps, not only the open one):')) + '\n' + what.map((x) => '・' + x).join('\n'),
    localized('What does not happen: ') + keeps + ' ' + localized('Nothing is sent outside.'),
    localized('Undo: the current state is saved first. To return to it, choose the checkpoint just below “Restore …” in this history.'),
  ].join('\n\n');
  if (!(await askConfirm(localized('Restore from history'), message, localized('Restore this checkpoint')))) return;
  const r = await act('git_restore', { commit: c.hash, scope, ...(locked ? { force: true } : {}) });
  if (r) notify(r.restored ? localized('Restored {value1} to {value2}', { value1: (label), value2: (r.to) }) : r.reason, r.restored ? 'success' : 'info');
  loadHistory();
}
function renderHistory() {
  if (commits === null) { loadHistory(); return [h('p', { class: 'muted' }, localized('Loading…'))]; }
  return [
    h('p', { class: 'muted' }, localized('Git tracks both data and app code. You can restore an earlier checkpoint.')),
    h('div', { class: 'btns' },
      h('button', { title: localized('Save the current state to Git. Add a note if you like, then press Enter.'), onclick: (e) => { editInPlace(e.currentTarget, { value: '', placeholder: localized('Optional note. Press Enter to save.'), commit: 'always', onSave: async (msg) => { const r = await act('git_checkpoint', { message: msg || localized('Manual checkpoint') }); if (r) notify(r.committed ? localized('Saved ({value1})', { value1: (r.hash) }) : localized('No changes to save'), r.committed ? 'success' : 'info'); loadHistory(); } }).style.width = '220px'; } }, localized('Save checkpoint')),
      h('button', { onclick: loadHistory }, localized('Refresh')),
    ),
    commits.map((c) => h('div', { class: 'commit' },
      h('div', { class: 'commit-head' }, h('span', {}, fmtDate(c.date)), c.kinds.includes('data') ? h('span', { class: 'badge data' }, localized('Data')) : null, c.kinds.includes('tool') ? h('span', { class: 'badge tool' }, localized('App code')) : null, h('code', {}, c.short)),
      h('div', { class: 'commit-msg', title: c.files.join('\n') }, c.message),
      h('div', { class: 'list-row' }, h('span', { class: 'muted' }, localized('Restore this checkpoint:')),
        h('button', { class: 'mini', onclick: () => restore(c, 'data') }, localized('Data')),
        h('button', { class: 'mini', onclick: () => restore(c, 'tool') }, localized('App code')),
        h('button', { class: 'mini', onclick: () => restore(c, 'all') }, localized('All'))),
    )),
    h('p', { class: 'muted' }, localized('If the app screen stops working, open the '), h('a', { href: '/recovery', target: '_blank' }, localized('recovery page')), localized('.')),
  ];
}

// ---------- What the AI sees ----------
const EV = { tool: localized('Operation'), ui: localized('Screen'), tool_error: localized('Error'), client_error: localized('Screen error'), tool_changed: localized('Code changed'), core_restart: localized('Core restarted'), core_crash: localized('Core stopped'), git_checkpoint: localized('Checkpoint saved'), git_restore: localized('Restored'), file_edit: localized('File edited'), agent_start: localized('AI session started'), agent_exit: localized('AI session ended'), browser_connected: localized('Browser connected'), seat: localized('List of AIs'), lock_expired: localized('Lock ended'), lock_bypassed: localized('Lock not respected') };
function describe(e) {
  const d = e.detail || {};
  if (e.type === 'tool') return `${d.tool} ${d.args && d.args !== '{}' ? d.args : ''}`;
  if (e.type === 'ui') return d.type === 'select' ? localized('Selected: {value1}{value2}', { value1: ((d.nodes || []).map((n) => n.text).join(', ') || localized('None')), value2: (d.count > 5 ? localized(' and more') : '') }) : d.type === 'edit_start' ? localized('Started editing: {value1}', { value1: (d.text) }) : d.type === 'filter' ? localized('Filter: {value1}', { value1: (d.filter ? JSON.stringify(d.filter) : localized('Clear')) }) : d.type === 'branch_filter' ? localized('Branch filter “{value1}”: {value2}', { value1: (d.text || ''), value2: (d.filter ? JSON.stringify(d.filter) : localized('Clear')) }) : d.type === 'comments_sent' ? localized('Comments sent to {value2}: {value1}', { value1: (d.count), value2: (d.agent) }) : d.type === 'view' ? localized('View changed: {value1} {value2}', { value1: (d.view || ''), value2: (d.layout || '') }) : JSON.stringify(d);
  return d.message || d.error || d.note || (d.files ? d.files.join(', ') : '') || d.reason || d.agent || '';
}
function renderEvents() {
  return [
    h('p', { class: 'muted' }, localized('AI can read this activity history and the current selection, view, and filters.')),
    h('div', { class: 'btns' }, h('button', { onclick: async () => { const s = await call('get_state'); openDialog({ title: localized('What AI receives from get_state'), content: h('pre', {}, JSON.stringify(s, null, 2)) }); } }, localized('Show the app state available to AI'))),
    h('div', { class: 'events' }, S.events.slice(-80).reverse().map((e) => h('div', { class: 'event ' + (e.type.includes('error') || e.type === 'core_crash' ? 'err' : '') + (e.actor.startsWith('ai') ? ' ai' : '') },
      h('span', { class: 'ev-time' }, e.at.slice(11, 19)), h('span', { class: 'ev-actor' }, actorLabel(e.actor)), h('span', { class: 'ev-type' }, EV[e.type] ? EV[e.type] : e.type), h('span', { class: 'ev-detail' }, describe(e))))),
  ];
}

// Tab bar, rebuilt only when plugin tabs were added or removed
let tabBar = null, tabSig = '';
function drawTabs(tabs) {
  const sig = tabs.map(([id, label]) => id + ':' + label).join('|');
  if (sig === tabSig) return;
  tabSig = sig;
  tabBar.replaceChildren(...tabs.map(([id, label, def]) => h('button', { class: 'tab', 'data-tab': id, title: def?.title || '', onclick: () => setUI({ leftTab: id }) }, label)));
}
/** Contents of a plugin tab. Its errors stay contained */
function pluginTab(def) {
  try { return def.render(render) || []; } catch (err) { pluginErrors.report(def.plugin, err); return [h('p', { class: 'muted' }, localized('Could not display this tab: ') + err.message)]; }
}
function render() {
  if (!host || !S.doc) return;
  const tabs = leftTabList();
  drawTabs(tabs);
  // If the open tab is gone, because the plugin was turned off or another map opened, show the filter
  const want = S.ui.leftTab || 'filter', tab = tabs.some(([id]) => id === want) ? want : 'filter';
  tabBar.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === tab));
  const ptab = tabs.find(([id]) => id === tab)?.[2];
  const top = body.scrollTop;
  body.dataset.area = tab;
  const end = perfStart('left');
  body.replaceChildren(...[tab === 'groups' ? renderGroups() : ptab ? pluginTab(ptab) : tab === 'display' ? renderDisplaySettings(render) : tab === 'history' ? renderHistory() : tab === 'events' ? renderEvents() : renderFilter()].flat(Infinity).filter(Boolean));
  end();
  body.scrollTop = top;
  body.dataset.tab = tab; body.dataset.map = S.ui.map || '';
}

// If the name of a new group could not be edited on the map, as for free groups, edit it here
on('edit-label', (req) => {
  if (req.done || req.kind !== 'group' || !host) return;
  req.done = true;
  setUI({ leftOpen: true, leftTab: 'groups' });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const btn = body.querySelector(`.gname[data-gid="${req.id}"]`);
    const g = (S.doc.groups || []).find((x) => x.id === req.id);
    if (btn && g) { const map = S.ui.map; btn.scrollIntoView({ block: 'nearest' }); editInPlace(btn, { value: g.name, placeholder: localized('Group name'), allowEmpty: false, onSave: (name) => act('update_group', { map, id: g.id, name }) }); }
  }));
});

export function mountLeft(el) {
  host = el;
  body = h('div', { class: 'left-body' });
  tabBar = h('div', { class: 'tabs' });
  host.append(tabBar, body);
  // Sliders (range) postpone redrawing only while moving, and redraw on release (focus returns to the same slider so
  // that keys keep working)
  let sliding = false, waiting = false;
  const slid = () => { if (!sliding) return; sliding = false; if (waiting) { waiting = false; guarded(); } };
  body.addEventListener('pointerdown', (e) => { if (e.target.type === 'range' || e.target.closest?.('[data-drag]')) sliding = true; }); // data-drag: an area for selecting a range by dragging (bars of Recall)
  body.addEventListener('change', slid);
  addEventListener('pointerup', () => setTimeout(slid, 0)); // Released without a change (no change event)
  addEventListener('pointercancel', () => setTimeout(slid, 0));
  const guarded = () => {
    if (body.dataset.map !== S.ui.map) { dropTyping(); render(); return; } // Another map was opened: redraw with the filter of that map, even while typing
    // Redrawing would move the cursor while typing, so update only the counts
    const a = document.activeElement;
    if (sliding && a?.type !== 'range') { waiting = true; return; }
    if (body.contains(a) && a.type === 'range') {
      if (!sliding) { render(); body.querySelector(`[data-key="${CSS.escape(a.dataset.key || '')}"]`)?.focus({ preventScroll: true }); return; }
      waiting = true;
    }
    if (body.contains(a) && (a.tagName === 'INPUT' && a.type !== 'checkbox' && a.type !== 'color') && body.dataset.tab === (S.ui.leftTab || 'filter')) {
      body.querySelector('#f-status')?.replaceChildren(...topStatus());
      if (a.id === 'f-text' && !typing && a.value !== (S.ui.filter?.text || '')) a.value = S.ui.filter?.text || ''; // The filter changed elsewhere
      return;
    }
    render();
  };
  on('doc', guarded);
  on('ui', (p) => { if (!p || ['filter', 'sort', 'leftTab', 'map', 'view', 'layout', 'branchFilters', 'branchFocus', 'selFilter', 'recentFilters', 'analysis', 'focusDim', 'language'].some((k) => k in p) || ('selection' in p && (S.ui.leftTab || 'filter') === 'filter')) guarded(); });
  on('registry', render);
  on('filter-count', guarded); // The source of the counts changed in a view that lists something other than nodes
  on('plugins', guarded); // A plugin started or stopped (also for the plugin section on the Display tab). Do not redraw while typing
  on('events', (e) => { if (S.ui.leftTab === 'events') render(); if (e && (e.type === 'git_checkpoint' || e.type === 'git_restore')) { commits = null; if (S.ui.leftTab === 'history') render(); } });
  render();
}
