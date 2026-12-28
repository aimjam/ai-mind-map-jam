// Window for the display rules of the chips (tags and attributes) on nodes, with all rules of the map in one list.
// How it is decided (shown as a diagram at the top):
// 1. "Always hide" or "always show" of the tag itself (definitions of tags and attributes)
// 2. The rules are checked from top to bottom, and the first match decides (show or hide, form, when to show)
// 3. The default if none match (hide or show)
// Each rule: target (all, a type of value, or a tag) + value conditions (any number, all must hold) + place (level,
// branch) → result
// Changes are saved at once (tool set_show_rules, undo with Ctrl+Z). Each rule shows how many chips it decided.
import { S, on, act, h, allAttrKeys, nodeCtx, nodeAttrs, notify, docStats, valuesOf, tagPath, tagValueText } from '/app/core.js';
import { attachSuggest } from '/app/suggest.js';
import { askConfirm, openDialog } from '/app/dialog.js';
import { autoSaveWindowField, awayConfirmationPending } from '/app/window.js';
import { showRules, showFallback, normalizeRule, ruleSummary, ruleMatches, RULE_TYPES, COND_OPS, SHOW_AS, SHOW_ON, oneLine, SYSTEM_TAGS, UPDATE_BUCKETS, isSystemKey, isIconKey, ruleTargetLabels, ruleFormatLabels } from '/shared/model.js';
import { SYSTEM_TAG } from '/shared/reserved.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
const operatorLabels = {
  eq: localized('Equals any'),
  ne: localized('Does not equal any'),
  has: localized('Contains'),
  nhas: localized('Does not contain'),
  gte: localized('≥ (at least)'),
  lte: localized('≤ (at most)'),
  gt: localized('> (more than)'),
  lt: localized('< (less than)'),
  empty: localized('No value'),
  filled: localized('Has a value'),
};

const clone = (x) => JSON.parse(JSON.stringify(x));
const nodeText = (id) => oneLine(S.index.get(id)?.node.text || localized('(missing node)'), 20);
const NO_VALUE_OPS = new Set(['empty', 'filled']);
const TARGET_KINDS = () => ({ all: localized('Any tag or attribute'), type: localized('Choose by value type'), tag: localized('Choose by tag name') });

/** Display setting of a tag, shared by the definition list and the window of a single tag */
export function tagDisplaySelect(show, attrs = {}) {
  const current = show === undefined ? '' : show ? '1' : '0';
  return h('select', { title: localized('Always show and Always hide take precedence over display rules'), ...attrs },
    [
      ['', localized('Follow display rules'), localized('The first matching display rule determines visibility.')],
      ['1', localized('Always show'), localized('Show this tag chip even when a display rule hides it.')],
      ['0', localized('Always hide'), localized('Hide this tag chip even when a display rule shows it.')],
    ].map(([value, label, title]) => h('option', { value, selected: value === current, title }, label)));
}
export const tagDisplayValue = (value) => value === '' ? null : value === '1';

/** How this tag is displayed on the map. A click opens the same window for display rules. */
export function tagRuleDecisionContext() {
  const rules = new Map(showRules(S.doc).map((rule, i) => [rule.id, { rule, number: i + 1 }]));
  return { rules, perKey: docStats().decide.perKey };
}

export function tagRuleDecisionButton(key, { context = tagRuleDecisionContext(), onOpen = openShowRules } = {}) {
  const { rules, perKey } = context;
  const reasons = perKey.get(key);
  const base = { 'data-key': 'cs:' + key };
  if (!reasons?.size) return h('button', { ...base, class: 'linklike sr-dec',
    title: localized('No node uses this tag yet. Click to see its display rules.'),
    onclick: () => onOpen({ key }) }, localized('Display rules…'));
  const items = [...reasons].map(([reason, counts]) => {
    const position = rules.get(reason);
    const label = reason === 'tag-hide' ? localized('Always hide')
      : reason === 'tag-show' ? (isIconKey(key) ? localized('Icon tag (always shown)') : localized('Always show'))
      : position ? localized('Rule ') + position.number : localized('No rule matched');
    return { ...counts, label, rule: position?.rule };
  }).sort((a, b) => b.n - a.n);
  const shown = items.reduce((sum, item) => sum + item.shown, 0);
  const hidden = items.reduce((sum, item) => sum + item.n - item.shown, 0);
  const result = ({ shown, n }) => shown === n ? localized('Shown') : shown === 0 ? localized('Hidden') : localized('Shown: {shown} · Hidden: {hidden}', { shown, hidden: n - shown });
  const detail = (item) => localized('• {label}{rule} ({count}) → {result}', { label: item.label, rule: item.rule ? ' “' + ruleSummary(item.rule, nodeText, S.locale) + '”' : '', count: item.n, result: result(item) });
  const label = items.length === 1 ? items[0].label + ' → ' + result(items[0]) : localized('Shown: {shown} · Hidden: {hidden}', { shown, hidden });
  return h('button', { ...base, class: 'linklike sr-dec ' + (!shown ? 'hide' : !hidden ? 'show' : 'mix'),
    title: localized('How this tag’s visibility is decided (click to open display rules)\n') + items.map(detail).join('\n'),
    onclick: () => onOpen({ key, open: items.find((item) => item.rule)?.rule.id ?? null }) }, label);
}

/** Number of chips by how they were decided (the totals docStats of core.js in the form needed here) */
function tally() {
  const { total, shown, byReason, perKey } = docStats().decide;
  const per = new Map([...perKey].map(([k, m]) => { let s = 0, n = 0; for (const x of m.values()) { s += x.shown; n += x.n; } return [k, { shown: s, hidden: n - s }]; }));
  return { by: byReason, per, shown, hidden: total - shown, total };
}

/** Examples of matching chips in this map (at most 4, including those already decided by a rule above) */
function examples(r) {
  const out = [];
  for (const { node } of S.index.values()) {
    const ctx = nodeCtx(node.id);
    for (const [k, v] of Object.entries(nodeAttrs(node))) {
      if (!ruleMatches(r, k, v, S.doc.schema.attrs[k] || {}, ctx)) continue;
      const label = String(v === true ? localized('“{value}”', { value: tagPath(k) }) : localized('{name} “{value}”', { name: tagPath(k), value: tagValueText(k, v) }));
      if (!out.includes(label)) out.push(label);
      if (out.length >= 4) return out;
    }
  }
  return out;
}

/** Suggested values for the value conditions. If the rule names a tag, only the values of that tag (from the totals) */
function valueChoices(target) {
  if (target?.kind === 'tag' && target.key === SYSTEM_TAG.updated) return UPDATE_BUCKETS;
  const keys = [...docStats().values.keys()].filter((k) => target?.kind !== 'tag' || k === target.key || (target.sub !== false && k.startsWith(target.key + '/')));
  const out = new Set(keys.flatMap((k) => valuesOf(k)));
  for (const d of Object.values(S.doc.schema.attrs || {})) (d.options || []).forEach((x) => out.add(String(x)));
  return [...out].slice(0, 300);
}

/** Open the display rules. key: show only the rules that concern this tag. open: ID of the rule whose editor starts open */
export function openShowRules({ key = null, open = null, onClose } = {}) {
  current?.close(); // Close it first if it is open, because the filter and the open rule can differ
  const map = S.ui.map;
  let rules = clone(showRules(S.doc));
  let filterKey = key;
  const openIds = new Set(open ? [open] : []);
  const box = h('div', { class: 'sr-body' });
  let committed = JSON.stringify(rules), pending = 0;

  const persist = async (args) => {
    pending++;
    try { await act('set_show_rules', { ...args, map }); } finally { pending--; }
  };
  const save = () => { committed = JSON.stringify(rules); return persist({ rules: rules.map(normalizeRule) }); };
  const sync = () => { rules = clone(showRules(S.doc)); committed = JSON.stringify(rules); draw(); };

  // ---------- Operations ----------
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= rules.length) return; [rules[i], rules[j]] = [rules[j], rules[i]]; save(); };
  const duplicate = (i) => { const c = normalizeRule({ ...clone(rules[i]), id: null }); rules.splice(i + 1, 0, c); openIds.add(c.id); save(); };
  const remove = (i) => { rules.splice(i, 1); save(); notify(localized('Deleted the rule. Press Ctrl+Z to undo.'), 'success'); };
  const addRule = () => {
    const r = normalizeRule({ target: filterKey ? { kind: 'tag', key: filterKey } : { kind: 'all' }, show: true });
    rules.unshift(r); openIds.add(r.id); save();
  };
  const resetStandard = async () => {
    if (!(await askConfirm(localized('Restore default display rules'), localized('Restore the default rules that show tags without a value and numeric values only?\nThis replaces the current rules. Press Ctrl+Z to undo.'), localized('Restore defaults')))) return;
    rules = [normalizeRule({ target: { kind: 'type', type: 'flag' } }), normalizeRule({ target: { kind: 'type', type: 'number' } })];
    committed = JSON.stringify(rules);
    persist({ rules, fallback: 'hide' });
  };

  // ---------- Parts ----------
  const sel = (dict, cur, onPick, attrs = {}) => h('select', { ...attrs, onchange: (e) => onPick(e.target.value) }, Object.entries(dict).map(([v, l]) => h('option', { value: v, selected: cur === v }, l)));
  const options = (values, labels) => Object.fromEntries(values.map((key) => [key, labels[key]]));
  const step = (no, title, text, extra = null) => h('div', { class: 'sr-step' }, h('div', { class: 'sr-step-title' }, h('span', { class: 'sr-badge' }, no), title), h('div', { class: 'sr-step-text' }, text), extra);

  /** Editor for a rule (target, value conditions, place, result, note) */
  function editor(r) {
    const t = r.target || { kind: 'all' };
    const keys = [...allAttrKeys().map(([k]) => k), ...SYSTEM_TAGS]; // System tags can be chosen by name too
    // Target
    const target = h('div', { class: 'sr-line' },
      sel(TARGET_KINDS(), t.kind, (v) => { r.target = v === 'type' ? { kind: 'type', type: 'text' } : v === 'tag' ? { kind: 'tag', key: filterKey || keys[0] || '' } : { kind: 'all' }; save(); }),
      t.kind === 'type' ? sel(options(RULE_TYPES, ruleTargetLabels), t.type, (v) => { r.target = { kind: 'type', type: v }; save(); }) : null,
      t.kind === 'tag' ? [
        h('select', { onchange: (e) => { r.target = { ...t, key: e.target.value }; save(); } },
          (keys.includes(t.key) ? keys : [t.key, ...keys]).map((k) => h('option', { value: k, selected: k === t.key }, tagPath(k)))),
        h('label', { class: 'check', title: localized('Include nested tags such as Plan/Due date when selecting Plan') }, h('input', { type: 'checkbox', checked: t.sub !== false, onchange: (e) => { r.target = { ...t, sub: e.target.checked ? undefined : false }; save(); } }), localized('Include nested tags')),
      ] : null);
    // Value conditions (all must hold)
    const conds = (r.when || []).map((c, ci) => h('div', { class: 'sr-line' },
      sel(options(COND_OPS, operatorLabels), c.op, (v) => { c.op = v; if (NO_VALUE_OPS.has(v)) delete c.value; if (NO_VALUE_OPS.has(v) || String(c.value ?? '').trim()) save(); else draw(); }),
      NO_VALUE_OPS.has(c.op) ? null : attachSuggest(autoSaveWindowField(h('input', { class: 'sr-val', value: c.value ?? '', placeholder: c.op === 'eq' || c.op === 'ne' ? localized('Value (comma-separated alternatives)') : localized('Value'),
        onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) e.target.blur(); } }), (value) => { c.value = value; save(); }), () => valueChoices(t), { multi: c.op === 'eq' || c.op === 'ne' }),
      h('button', { class: 'mini', title: localized('Remove this condition'), onclick: () => { r.when.splice(ci, 1); save(); } }, '×')));
    const condBox = h('div', { class: 'sr-conds' }, conds.length ? conds : h('span', { class: 'muted' }, localized('No conditions (any value)')),
      h('div', { class: 'sr-line' },
        h('button', { class: 'mini add', onclick: () => { r.when = [...(r.when || []), { op: 'eq', value: '' }]; draw(); } }, localized('+ Add condition')),
        h('span', { class: 'muted small' }, localized('All conditions must match. For a numeric range, set two conditions such as ≥ 1 and ≤ 5.'))));
    // Place
    const num = (v, onSet) => autoSaveWindowField(h('input', { class: 'sr-num', type: 'number', min: 0, value: v ?? '', placeholder: localized('None') }),
      (value) => onSet(value === '' ? null : Number(value)));
    const d = r.depth || {};
    const branches = [...S.index.values()].filter((e) => e.depth >= 1 && e.depth <= 2);
    if (r.branch && !branches.some((e) => e.node.id === r.branch) && S.index.get(r.branch)) branches.push(S.index.get(r.branch));
    const place = h('div', { class: 'sr-line' },
      h('span', { class: 'muted' }, localized('Depth')), num(d.min, (v) => { r.depth = { ...d, min: v }; save(); }), h('span', { class: 'muted' }, '–'), num(d.max, (v) => { r.depth = { ...d, max: v }; save(); }),
      h('span', { class: 'muted small' }, localized('(root = 0)')),
      h('span', { class: 'muted' }, localized('Branch')),
      h('select', { onchange: (e) => { r.branch = e.target.value || undefined; save(); } }, h('option', { value: '' }, localized('All branches')),
        branches.map((e) => h('option', { value: e.node.id, selected: r.branch === e.node.id }, '　'.repeat(Math.max(0, e.depth - 1)) + oneLine(e.node.text, 24)))));
    // Result
    const show = r.show !== false;
    const result = h('div', { class: 'sr-line' },
      h('span', { class: 'sr-seg' },
        h('button', { class: show ? 'on' : '', onclick: () => { if (!show) { r.show = true; save(); } } }, localized('Show')),
        h('button', { class: !show ? 'on danger-on' : '', onclick: () => { if (show) { r.show = false; save(); } } }, localized('Hidden'))),
      show ? [h('span', { class: 'muted' }, localized('Format')), sel(options(SHOW_AS, ruleFormatLabels), r.as || 'both', (v) => { r.as = v; save(); }), h('span', { class: 'muted' }, localized('When')), sel({ always: localized('Always'), selected: localized('Selected only'), hover: localized('Hover only') }, r.on || 'always', (v) => { r.on = v; save(); })] : null);
    const note = autoSaveWindowField(h('input', { class: 'sr-note', value: r.note || '', placeholder: localized('Optional note about the rule') }), (value) => { r.note = value; save(); });
    const row = (label, help, el) => [h('div', { class: 'sr-label' }, label, help ? h('div', { class: 'muted small' }, help) : null), h('div', {}, el)];
    return h('div', { class: 'sr-editor' },
      row(localized('Target'), localized('Which chips the rule applies to'), target),
      row(localized('Value conditions'), localized('Filter by value'), condBox),
      row(localized('Location'), localized('Filter by node location'), place),
      row(localized('Result'), localized('What happens on a match'), result),
      row(localized('Note'), '', note));
  }

  /** One rule. The heading summarizes it in a sentence, and a click opens the editor */
  function card(r, i, t) {
    const open = openIds.has(r.id);
    const toggle = () => { if (open) openIds.delete(r.id); else openIds.add(r.id); draw(); };
    const tool = (label, title, run, opts = {}) => h('button', { class: 'mini' + (opts.danger ? ' danger' : ''), title, disabled: !!opts.disabled, onclick: run }, label);
    const n = t.by.get(r.id) || 0;
    const head = h('div', { class: 'sr-head', onclick: (e) => { if (!e.target.closest('button, input, select, label')) toggle(); } },
      h('span', { class: 'sr-no', title: localized('Check order (top first)') }, i + 1),
      (() => {
        // Show the condition and the result separately, with examples of matching chips in this map below
        const nr = normalizeRule(r), [ifPart, thenPart] = ruleSummary(nr, nodeText, S.locale).split(' → ');
        const ex = examples(nr);
        return h('div', { class: 'sr-sum' },
          h('div', { class: 'sr-sentence' }, h('span', {}, ifPart), h('span', { class: 'sr-then' }, '→'), h('span', { class: 'sr-result ' + (r.show === false ? 'hide' : 'show') }, thenPart)),
          h('div', { class: 'muted small' }, ex.length ? localized('Examples of matching chips in this map: {value1}', { value1: (ex.join(' / ')) }) : localized('No matching chips in this map yet')),
          r.note ? h('div', { class: 'muted small' }, localized('Note: ') + r.note) : null);
      })(),
      h('span', { class: 'sr-count' + (n ? '' : ' zero'), title: localized('Chips decided by this rule (excludes chips decided by an earlier rule)') }, localized('Count: {value1}', { value1: (n) })),
      h('label', { class: 'check', title: localized('Clear the checkbox to pause this rule') }, h('input', { type: 'checkbox', checked: !r.off, onchange: (e) => { r.off = !e.target.checked; save(); } }), localized('Enabled')),
      h('span', { class: 'sr-tools' },
        tool('↑', localized('Move up (check earlier)'), () => move(i, -1), { disabled: i === 0 }),
        tool('↓', localized('Move down'), () => move(i, 1), { disabled: i === rules.length - 1 }),
        tool(localized('Duplicate'), localized('Duplicate this rule'), () => duplicate(i)),
        tool(localized('Delete'), localized('Delete this rule. Press Ctrl+Z to undo.'), () => remove(i), { danger: true }),
        tool(open ? localized('Close ▴') : localized('Edit ▾'), localized('Edit conditions'), toggle)));
    return h('div', { class: 'sr-card' + (r.off ? ' off' : '') + (open ? ' open' : '') }, head, open ? editor(r) : null);
  }

  function draw() {
    const t = tally();
    const fb = showFallback(S.doc);
    // How it is decided (three steps)
    const flow = h('div', { class: 'sr-flow' },
      step('①', localized('Overrides by tag'), localized('Always hide and Always show in Tag and attribute definitions take precedence.') + (t.by.get('tag-hide') ? localized(' (currently {value1})', { value1: (t.by.get('tag-hide')) }) : '')),
      h('div', { class: 'sr-arrow' }, '→'),
      step('②', localized('Rules from top to bottom'), localized('The first matching rule sets visibility, format, and when to show the chip. System tags only match rules for system tags or their exact names.')),
      h('div', { class: 'sr-arrow' }, '→'),
      step('③', localized('When no rule matches'), localized('Currently applies to {value1}. System tags stay hidden.', { value1: (t.by.get('fallback') || 0) }),
        sel({ hide: localized('Hide'), show: localized('Show') }, fb, (v) => persist({ fallback: v }))));
    // Filter, when opened with the rules button on the row of a tag
    const relevant = (r) => {
      if (!filterKey) return true;
      const t = r.target || { kind: 'all' };
      const named = t.kind === 'tag' && (t.key === filterKey || (t.sub !== false && filterKey.startsWith(t.key + '/')));
      // Only rules for system tags, or for that name, affect a system tag. Rules for all tags or for a type also
      // affect ordinary tags
      if (isSystemKey(filterKey)) return named || (t.kind === 'type' && t.type === 'system');
      return named || (t.kind !== 'tag' && !(t.kind === 'type' && t.type === 'system'));
    };
    const p = filterKey ? t.per.get(filterKey) : null;
    const filterBar = filterKey ? h('div', { class: 'sr-filter' },
      h('span', {}, localized('Showing rules relevant to tag “{value1}”', { value1: (filterKey) })),
      p ? h('span', { class: 'muted' }, localized(' (Tag chips shown: {value1}, hidden: {value2})', { value1: (p.shown), value2: (p.hidden) })) : null,
      h('button', { class: 'mini', onclick: () => { filterKey = null; draw(); } }, localized('Show all rules'))) : null;
    const cards = rules.map((r, i) => (relevant(r) ? card(r, i, t) : null)).filter(Boolean);
    box.replaceChildren(...[
      flow,
      h('div', { class: 'sr-summary' }, localized('Chips in this map: {value1}. Shown: {value2}. Hidden: {value3}.', { value1: (t.total), value2: (t.shown), value3: (t.hidden) })),
      filterBar,
      h('div', { class: 'list-row sr-actions' },
        h('button', { class: 'add', onclick: addRule }, filterKey ? localized('+ Add rule for “{value1}”', { value1: (filterKey) }) : localized('+ Add rule')),
        h('span', { class: 'muted small grow' }, localized('New rules appear first. Use ↑ and ↓ to change the order.')),
        h('button', { class: 'mini', onclick: resetStandard }, localized('Restore defaults'))),
      cards.length ? h('div', { class: 'sr-list' }, cards) : h('p', { class: 'muted' }, filterKey ? localized('There are no rules for this tag yet. Click Add rule to create one.') : localized('There are no rules yet. All chips follow the default in step 3.')),
    ].filter(Boolean));
  }

  // Every save sends the map, so redraw unless the user is typing in the editor
  const offDoc = on('doc', () => {
    if (awayConfirmationPending(w) || (w.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox])'))) return;
    sync();
  });
  const offUI = on('ui', () => { if (S.ui.map !== map) d.close(); });
  // Common dialog (app/dialog.js). Stop listening for map updates when it closes
  const d = openDialog({ id: 'show-rules', cls: 'sr-dialog', title: localized('Display rules for tag and attribute chips'), head: h('span', { class: 'muted small' }, localized('Applies to the entire map')),
    content: box, hasDraft: () => JSON.stringify(rules) !== committed, isBusy: () => pending > 0,
    onClose: () => { offDoc(); offUI(); if (current === d) current = null; onClose?.(); } });
  const w = d.w;
  current = d;
  draw();
  if (open) w.querySelector('.sr-card.open')?.scrollIntoView({ block: 'nearest' });
  return d;
}
/** Display rule window that is open now, closed before opening it again */
let current = null;

