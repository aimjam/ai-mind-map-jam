// Help for entering formulas: suggestions that fit the position, as in Excel
// attachFormulaAssist(input)
// Works only when the value starts with "=". The suggestions depend on the cursor position:
// - Ordinary position: functions (sum, average, and so on) and [ for a tag
// - Right after a function and "(": scopes (descendants, children, filtered, all)
// - Inside [: tag names (choosing one also adds ])
// - After [tag@: node names (parent, root, and nodes in the map)
// ↑↓ moves, Enter or Tab inserts, and Esc closes.
import { S, h, allAttrKeys } from '/app/core.js';
import { CALC_FUNCS, parseCalc, closeFormula } from '/shared/model.js';
import { CALC_FUNC_NAMES, CALC_NODE, CALC_NODE_ENGLISH, CALC_SCOPE_NAMES } from '/shared/reserved.js';
import { textFor, errorIn } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
const formulaScopeLabels = {
  desc: localized('Closest value in each descendant branch, including subtotals'),
  children: localized('Direct children only'),
  filtered: localized('Filtered descendants, using the closest matching value in each branch'),
  all: localized('Entire map, using the closest value in each branch'),
};
const formulaFunctionLabels = {
  sum: localized('sum(scope, [Tag])'),
  avg: localized('avg(scope, [Tag])'),
  max: localized('max(scope, [Tag])'),
  min: localized('min(scope, [Tag])'),
  count: localized('count(scope, [Tag]) counts values. Use count(scope, [Tag]=value|value) for matches.'),
  ratio: localized('ratio(scope, [Tag]=value|value) gives a percentage, e.g. ratio(desc, [Progress]=Done).'),
};

let open = null; // { input, list }
const formulaName = (id, canonical) => (S.locale === 'en' ? id : canonical);


/** Find out from the text before the cursor what is being written */
function context(input) {
  const v = input.value, pos = input.selectionStart ?? v.length;
  if (!/^\s*[=＝]/.test(v)) return null;
  const before = v.slice(0, pos);
  const lb = Math.max(before.lastIndexOf('['), before.lastIndexOf('［')), rb = Math.max(before.lastIndexOf(']'), before.lastIndexOf('］'));
  if (lb > rb) { // Inside [
    const inner = before.slice(lb + 1), at = Math.max(inner.lastIndexOf('@'), inner.lastIndexOf('＠'));
    if (at >= 0) return { kind: 'node', start: lb + 1 + at + 1, prefix: inner.slice(at + 1) };
    return { kind: 'tag', start: lb + 1, prefix: inner };
  }
  const m = before.match(/([^\s=＝+\-*/()（）,，、[\]0-9.＋－×÷]*)$/);
  const prefix = m ? m[1] : '', start = pos - prefix.length;
  const prev = before.slice(0, start).replace(/\s+$/, '');
  if (/[(（]$/.test(prev) && FUNCTION_END.test(prev.slice(0, -1).trim())) return { kind: 'scope', start, prefix };
  return { kind: 'func', start, prefix };
}

/** Whether the text ends with a function name, before the parenthesis */
const FUNCTION_END = new RegExp('(' + Object.keys(CALC_FUNCS).join('|') + ')$', 'i');

function candidates(c) {
  const q = c.prefix.trim().toLowerCase();
  const hit = (s) => !q || s.toLowerCase().includes(q);
  if (c.kind === 'tag') {
    return allAttrKeys().map(([k]) => k).filter(hit).map((k) => ({ label: `[${k}]`, insert: k, close: ']' }));
  }
  if (c.kind === 'node') {
    const names = new Set();
    for (const { node } of S.index?.values() || []) { const t = String(node.text || '').trim().split('\n')[0].trim(); if (t && !/[\]@]/.test(t)) names.add(t); }
    return [{ label: localized('Parent'), hint: localized('Parent node'), insert: (S.locale === 'ja' ? CALC_NODE : CALC_NODE_ENGLISH).parent }, { label: localized('Root'), hint: localized('Root node'), insert: (S.locale === 'ja' ? CALC_NODE : CALC_NODE_ENGLISH).root },
      ...[...names].map((t) => ({ label: t, insert: t }))].filter((x) => hit(x.label) || hit(x.insert)).slice(0, 60).map((x) => ({ ...x, close: ']' }));
  }
  if (c.kind === 'scope') {
    // Insert only the scope name if ", [tag]" already follows (decided in pick)
    return Object.entries(CALC_SCOPE_NAMES).filter(([id, name]) => hit(id) || hit(name)).map(([id, name]) => ({ label: formulaName(id, name), hint: formulaScopeLabels[id], insert: formulaName(id, name), then: ', [', skipIf: /^\s*[,，、]/ }));
  }
  const funcs = Object.entries(CALC_FUNC_NAMES).filter(([id, name]) => hit(id) || hit(name)).map(([id, name]) => ({ label: formulaName(id, name), hint: formulaFunctionLabels[id], insert: formulaName(id, name), then: '(', skipIf: /^\s*[(（]/ }));
  return q ? funcs : [...funcs, { label: localized('[Tag]'), hint: localized('Value of a tag on this node. Use [Tag@parent] or [Tag@Node name] for another node.'), insert: '[' }];
}

/**
 * Check the formula while it is entered. Returns null if it does not start with "=".
 * { level: 'ok' | 'warn' | 'bad', msg }. Mistakes and missing nodes are bad. Tags that do not exist yet are warn,
 * because they count as 0
 */
export function checkFormula(text) {
  const v = String(text ?? '').trim();
  if (!/^[=＝]/.test(v)) return null;
  let ast, closed = false;
  try { ast = parseCalc(v); } catch (e) {
    // If only closing parentheses at the end are missing, they are added on confirmation (closeFormula)
    const fixed = closeFormula(v);
    if (fixed === v) return { level: 'bad', msg: '⚠ ' + errorIn(e, S.locale) };
    ast = parseCalc(fixed); closed = fixed.slice(v.replace(/\s+$/, '').length);
  }
  const tags = new Set(allAttrKeys().map(([k]) => k)), names = new Set(), ids = new Set();
  for (const { node } of S.index?.values() || []) { ids.add(node.id); const t = String(node.text || '').trim(); names.add(t); names.add(t.split('\n')[0].trim()); names.add(t.replace(/\s+/g, ' ')); }
  const noNode = [], noTag = [];
  (function walkAst(a) {
    if (!a) return;
    if (a.t === 'ref' || a.t === 'agg') {
      if (!tags.has(a.key)) noTag.push(a.key);
      const nm = a.node;
      if (nm && ![...Object.values(CALC_NODE), ...Object.values(CALC_NODE_ENGLISH)].includes(nm) && !(nm.startsWith('#') ? ids.has(nm.slice(1)) : names.has(nm) || names.has(nm.replace(/\s+/g, ' ')))) noNode.push(nm);
    }
    walkAst(a.a); walkAst(a.b);
  })(ast);
  if (noNode.length) return { level: 'bad', msg: localized('⚠ Could not find node “{value1}”', { value1: [...new Set(noNode)].join(', ') }) };
  if (noTag.length) return { level: 'warn', msg: localized('△ Tag “{value1}” does not exist yet and counts as 0', { value1: [...new Set(noTag)].join(', ') }) };
  return { level: 'ok', msg: closed ? localized('✓ Valid formula. The missing “{value1}” is added on save.', { value1: closed }) : localized('✓ Valid formula') };
}

/** opts.status: show the check result above the suggestions (true by default, false for fields that show it themselves) */
export function attachFormulaAssist(input, { status = true } = {}) {
  let items = [], active = 0, ctx = null, chosen = false, itemEls = [];
  let initial = input.value, touched = false; // Value when the field received focus, to see whether it changed, and whether typing has started
  const close = () => { if (open?.input === input) { open.list.remove(); open = null; } };
  const show = () => {
    // No suggestions while text is selected, for example the whole formula, but still show the check result
    const selecting = input.selectionStart !== input.selectionEnd;
    ctx = selecting || !touched ? null : context(input); // Suggest only after typing or moving the cursor with a key
    items = ctx ? candidates(ctx) : [];
    // Show the check result only after a change, or if the unchanged formula has a mistake
    let st = status && document.activeElement === input ? checkFormula(input.value) : null;
    if (st && st.level === 'ok' && input.value === initial) st = null;
    if (!items.length && !st) { close(); return; }
    // In an ordinary position with nothing typed, select no suggestion, so that Enter confirms the formula (↑↓ still
    // select)
    const loose = ctx?.kind === 'func' && !ctx.prefix.trim();
    if (active >= items.length || (loose && !chosen)) active = loose && !chosen ? -1 : 0;
    if (!open || open.input !== input) { open?.list.remove(); open = { input, list: h('div', { class: 'suggest fx-suggest', role: 'listbox' }) }; document.body.append(open.list); }
    itemEls = items.map((it, i) => h('div', { class: 'suggest-item' + (i === active ? ' active' : ''), role: 'option',
      onmousedown: (e) => e.preventDefault(), onclick: () => pick(it) },
    h('span', { class: 'sg-text' }, it.label), it.hint ? h('span', { class: 'fx-hint' }, it.hint) : null));
    // replaceChildren would turn null into the text "null", so leave it out
    open.list.replaceChildren(...(st ? [h('div', { class: 'fx-status ' + st.level, onmousedown: (e) => e.preventDefault() }, st.msg)] : []), ...itemEls);
    const r = input.getBoundingClientRect(), list = open.list;
    list.style.minWidth = Math.max(200, r.width) + 'px';
    list.style.left = Math.max(8, Math.min(innerWidth - list.offsetWidth - 8, r.left)) + 'px';
    const below = r.bottom + 4, hh = list.offsetHeight;
    list.style.top = (below + hh > innerHeight - 8 && r.top - hh - 4 > 8 ? r.top - hh - 4 : below) + 'px';
    itemEls[active]?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (it) => {
    const v = input.value, pos = input.selectionStart ?? v.length;
    // Also replace the rest of the word after the cursor, when correcting the middle of a word
    const tailRe = ctx.kind === 'tag' ? /^[^@\]］]*/ : ctx.kind === 'node' ? /^[^\]］]*/ : /^[^\s=＝+\-*/()（）,，、[\]［］0-9.＋－×÷]*/;
    const end = pos + (v.slice(pos).match(tailRe)?.[0].length || 0);
    const rest = v.slice(end);
    let ins = it.insert, caret;
    if (it.close) { // Tag and node names: if ] already follows, do not add it, and move the cursor after it
      const m = rest.match(/^\s*[\]］]/);
      if (m) caret = ctx.start + ins.length + m[0].length; else { ins += it.close; caret = ctx.start + ins.length; }
    } else {
      // Functions and scopes: do not add "(" or ", [" again if it already follows
      if (it.then && !(it.skipIf && it.skipIf.test(rest))) ins += it.then;
      caret = ctx.start + ins.length;
    }
    input.value = v.slice(0, ctx.start) + ins + rest;
    input.setSelectionRange(caret, caret);
    active = 0; chosen = false;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    show();
  };
  input.setAttribute('autocomplete', 'off');
  input.addEventListener('input', () => { touched = true; active = 0; chosen = false; show(); });
  input.addEventListener('click', show);
  // Focus can be followed by selecting all text, so check after the selection has settled
  input.addEventListener('focus', () => { initial = input.value; touched = false; setTimeout(show, 0); });
  input.addEventListener('select', show); // Close when text is selected
  input.addEventListener('keyup', (e) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || e.shiftKey) { touched = true; show(); } }); // Update the suggestions when the cursor moves
  input.addEventListener('blur', () => setTimeout(close, 0));
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || open?.input !== input) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); chosen = true; active = active < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; show(); }
    else if ((e.key === 'Enter' || e.key === 'Tab') && items[active]) { e.preventDefault(); e.stopImmediatePropagation(); pick(items[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  }, true);
  return input;
}
addEventListener('resize', () => { open?.list.remove(); open = null; });
