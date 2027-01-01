// Small pop-up windows for tags and icons (icons are tags too), comments to AI, and branch filters.
// They apply to the selected nodes and stay open for further changes. Clicking another node moves the target there,
// so that many nodes can be edited in turn. Esc or a click outside the nodes closes them.
import { S, on, emit, act, h, views, allAttrKeys, selectedNodes, firstSelected, notify, copyText, commentPresets, commentCount, TAG_COLOR, toggleTagFilter, tagFiltered, calcMap, toggleValueFilter, valueFiltered, sysFilterValue, sysFilterWhat, branchPanels, knownTagList, pluginChoicesFor, safeRender, pluginErrors, selTops, branchFilterRaw, setBranchFilter, selFilterRaw, setSelFilter, filterLabel, isLiveFormula, attachInputAssists, keyHints, systemLabel, systemDescription, tagValueText, tagText, tagPrefix, tagPath, enteredTag } from '/app/core.js';
import { valueField as attrValueField, openLongTextEditor } from '/app/valuefield.js';
import { editInPlace } from '/app/inline.js';
import { colorButton, tagColorDot, valueColorDot } from '/app/colorpick.js';
import { SYSTEM_TAGS, isFormulaValue, isIconKey, attrValueText, parseAttrValue, oneLine, commentTarget, isEmptyFilter, cleanLink, isLocalLink, isSystemKey, isNumberType, ATTR_TYPES, splitAttrOptions } from '/shared/model.js';
import { openDialog, askConfirm } from '/app/dialog.js';
import { saveField } from '/app/conflict.js';
import { openShowRules, tagDisplaySelect, tagDisplayValue, tagRuleDecisionButton } from '/app/showrules.js';
import { openFileDialog } from '/app/filedialog.js';
import { IS_VIEW } from '/app/subwindow.js';
import { blockEdit } from '/app/windows.js';
import { awayConfirmationPending, confirmAction, openWindow, placeNear, keepInView, trackWindowDraft } from '/app/window.js';
import { NO, YES } from '/shared/reserved.js';
import { textFor, localizedError } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
const emojiCategoryLabels = {
  common: localized('Common'),
  status: localized('Status'),
  work: localized('Work'),
  people: localized('People and ideas'),
  objects: localized('Objects and symbols'),
};
const tagTypeHelpLabels = {
  auto: localized('Detect whether the value is a number or text automatically. Enter a name alone to use it as a marker.'),
  number: localized('Store whole or decimal numbers for numeric filters and sorting.'),
  percent: localized('With Value bars enabled, show a number and a bar on the node. Use a percentage from 0 to 100.'),
  bar: localized('With Value bars enabled, show a number and a bar on the node. The largest value for the tag fills the bar.'),
  text: localized('Store short text such as an assignee or tracking number. Leading zeros are preserved.'),
  longtext: localized('Store multiline instructions or descriptions. The first line appears in lists. Choose Edit… to open the full text.'),
  file: localized('Reference a file in the map’s data folder. Use Map files to choose from a list.'),
  date: localized('Choose a deadline or scheduled date from a calendar. Sort or filter by date.'),
  boolean: localized('Use a checkbox for a confirmed item or a yes/no value.'),
  select: localized('Choose a value from a list. Set the choices in tag settings (⚙).'),
  list: localized('Enter several comma-separated values in the same tag. Filter them individually.'),
};
const tagTypeExampleLabels = {
  auto: localized('Needs review or Priority=3'),
  number: localized('Hours=2.5'),
  percent: localized('Progress=70'),
  bar: localized('Count=120 (out of a maximum of 300)'),
  text: localized('Tracking ID=001'),
  longtext: localized('Put each step on a separate line under Instructions'),
  file: localized('Diagram=References/network.pdf'),
  date: localized('Due=2026-12-01'),
  boolean: localized('Confirmed=yes'),
  select: localized('Choices for Progress: To do, In progress, Done'),
  list: localized('Assignee=Kim,Rivera'),
};
const tagTypeLabels = {
  auto: localized('Automatic'),
  number: localized('Number'),
  percent: localized('Percentage'),
  bar: localized('Value bar'),
  text: localized('Text'),
  longtext: localized('Long text'),
  file: localized('File'),
  date: localized('Date'),
  boolean: localized('Yes/No'),
  select: localized('Choice'),
  list: localized('List'),
};

// [emoji, search words]
const EMOJI = {
  common: [["⭐",localized('star important favorite')],["❗",localized('exclamation attention important urgent')],["❓",localized('question help unknown')],["💡",localized('light bulb idea inspiration')],["✅",localized('check completed done OK')],["⚠️",localized('warning caution risk')],["🔥",localized('fire urgent popular hot')],["📌",localized('pin fixed important')],["🎯",localized('target goal objective')],["🚩",localized('flag issue')],["👍",localized('thumbs up approve like')],["👎",localized('thumbs down disagree dislike')],["❤️",localized('heart love like')],["🎉",localized('party celebration achievement')],["🙏",localized('please thanks gratitude')]],
  status: [["🟢",localized('green circle on track OK')],["🟡",localized('yellow circle caution on hold')],["🔴",localized('red circle problem stop')],["🔵",localized('blue circle')],["⚪",localized('white circle not started')],["⏳",localized('hourglass waiting in progress')],["🚧",localized('construction in progress work')],["⏸️",localized('pause on hold')],["🔁",localized('repeat recurring loop')],["❌",localized('cross canceled blocked no')],["⭕",localized('circle accepted yes OK')],["➕",localized('plus add')],["➖",localized('minus remove delete')],["🆕",localized('new')],["🔒",localized('lock locked final private')],["🔓",localized('unlock open draft public')]],
  work: [["📅",localized('calendar date deadline schedule')],["⏰",localized('clock deadline time alarm')],["💰",localized('money budget cost')],["📈",localized('chart up growth sales')],["📉",localized('chart down decrease')],["📊",localized('bar chart data analysis')],["📝",localized('note record document')],["📎",localized('paperclip attachment')],["📁",localized('folder category')],["📧",localized('email contact')],["📞",localized('phone contact')],["🔧",localized('wrench tool fix settings')],["⚙️",localized('gear settings system')],["🧪",localized('experiment test verification')],["🐛",localized('bug defect issue')],["🚀",localized('rocket start launch publish release')],["🏁",localized('finish goal completed')],["🔍",localized('magnifying glass search investigate')],["🔗",localized('link related connection')],["🧩",localized('puzzle part extension')]],
  people: [["👤",localized('person owner assignee individual')],["👥",localized('people team group')],["🤝",localized('handshake agreement cooperation contract')],["💬",localized('speech bubble conversation comment discussion')],["🧠",localized('brain thought knowledge')],["🤔",localized('thinking consider unsure')],["😀",localized('smile happy')],["😢",localized('sad crying')],["😡",localized('angry upset')],["😴",localized('sleep pause on hold')],["🙋",localized('raise hand question volunteer')],["🏆",localized('trophy winner achievement first')],["🥇",localized('gold medal first top')],["🥈",localized('silver medal second')],["🥉",localized('bronze medal third')],["🎓",localized('learning graduation education')]],
  objects: [["🏠",localized('house home')],["🏢",localized('company office organization')],["🌐",localized('globe world web internet')],["📱",localized('mobile phone app')],["💻",localized('computer PC development')],["🤖",localized('robot AI automated')],["📦",localized('box package product shipment')],["🛒",localized('shopping cart purchase')],["✈️",localized('plane travel trip')],["🚗",localized('car transport')],["🍽️",localized('meal lunch food')],["☕",localized('coffee break')],["🌱",localized('sprout growth new beginning')],["🌟",localized('bright glowing star special')],["⚡",localized('lightning fast electricity')],["💎",localized('diamond value gem')],["🔔",localized('bell notification announcement')],["🎁",localized('gift bonus reward')],["🧭",localized('compass direction strategy')],["🗝️",localized('key essential')],["➡️",localized('right arrow next')],["⬆️",localized('up arrow higher')],["⬇️",localized('down arrow lower')],["1️⃣",localized('1 one number')],["2️⃣",localized('2 two number')],["3️⃣",localized('3 three number')]],
};
const RECENT_KEY = 'recentIcons';
const recent = () => {
  try {
    const icons = JSON.parse(localStorage.getItem(RECENT_KEY)) || [];
    return icons.filter((icon) => !/^[👀👁]\uFE0F?$/u.test(icon));
  } catch { return []; }
};

// Pop-up window for tags, notes, links, comments, branch filters, and so on. app/window.js supplies the frame,
// heading, moving, Esc, and closing on an outside click.
let pop = null, popWin = null, offDoc = null, offSel = null, onClose = null;
export const pickerOpen = () => !!pop;
export function closePicker() { popWin?.close(); } // Cleanup is in onClose of openWindow (cleanup below)
function cleanup(win, reason) {
  if (popWin !== win) return; // Another window has already been opened
  const fn = onClose; onClose = null;
  try { fn?.(reason); } catch (err) { console.error(err); } // For example, save before closing
  pop = null; popWin = null;
  offDoc?.(); offDoc = null; offSel?.(); offSel = null;
  if (reason === 'explicit') document.getElementById('stage')?.focus();
}
// Clicking another node moves the target instead of closing. The color window (app/colorpick.js) opens from this one,
// so using it does not close it either.
const AWAY_IGNORE = '.view.on .node, .view.on .orow, .view.on tr[data-id], .color-pop';

// Attach formula assistance to a text value. It works only when the value starts with "=".
const withAssist = (el) => { const inp = el.tagName === 'INPUT' ? el : el.querySelector?.('input'); if (inp && inp.type === 'text') attachInputAssists(inp); return el; };
// Result of a formula (Σ 16 or ⚠)
const fxResult = (id, k) => { const r = calcMap().get(id)?.[k], err = calcMap().errors?.get(id)?.[k];
  return r !== undefined ? h('span', { class: 'fx-res', title: localized('Formula result') }, h('i', { class: 'calc-mark' }, 'Σ'), attrValueText(r)) : h('span', { class: 'fx-res err', title: err || localized('Cannot calculate') }, '⚠'); };

/** Place the window near its anchor, or near the selected node without one. */
const place = (anchor) => placeNear(pop, (anchor && anchor.isConnected ? anchor : null) || document.querySelector('.view.on .selected'));
/** Return focus to the field in use (identified by data-key) after a redraw. */
function redraw(refresh) {
  if (awayConfirmationPending(pop)) return;
  const a = document.activeElement;
  if (pop.contains(a) && a.classList.contains('inline-edit')) return;
  const key = pop.contains(a) ? a.dataset.key : null;
  refresh();
  if (key) { const el = pop.querySelector(`[data-key="${CSS.escape(key)}"]`); if (el) { el.focus(); return; } }
  if (!document.activeElement.closest('.win')) pop.querySelector('input')?.focus();
}

function open(anchor, title, build, { cls = '', single = false, free = false, head: action = null, isBusy } = {}) {
  // free: the target is not a node (group, tag, reference). Opens regardless of the selected nodes and stays open
  // when the selection changes.
  closePicker();
  if (!free && !(S.ui.selection || []).length) { notify(localized('Select a node first'), 'warn'); return; }
  const openMap = S.ui.map;
  const body = h('div', { class: 'pop-body' });
  const count = h('span', { class: 'muted' });
  const head = () => { count.textContent = !free && !single && S.ui.selection.length > 1 ? localized('Applies to {value1} nodes', { value1: (S.ui.selection.length) }) : ''; };
  // A window opened from a button with data-key appears below it. After a panel redraw, find the new button with the
  // same data-key and follow it.
  const anchorKey = anchor?.dataset?.key && !anchor.closest('.view') ? anchor.dataset.key : null;
  const inView = !anchorKey && !!anchor?.closest?.('.view');
  const anchorNow = () => {
    let el;
    if (inView) { // A window opened from a node (map, outline, or table row) appears near the selected node and moves when another is selected
      const id = anchor.closest('[data-id]')?.dataset.id;
      el = anchor.isConnected && (S.ui.selection || []).includes(id) ? anchor : null;
    } else el = anchor?.isConnected ? anchor : anchorKey ? document.querySelector(`[data-key="${CSS.escape(anchorKey)}"]`) : null;
    return el && el.getClientRects().length ? el : null; // If the button is missing or its panel is closed, place the window near the selected node
  };
  const win = openWindow({ kind: 'popover', cls, title, head: [count, action], content: body, closeOnAway: true, awayIgnore: AWAY_IGNORE, isBusy,
    onClose: (reason) => cleanup(win, reason), onReset: () => place(anchorNow()) });
  popWin = win; pop = win.w;
  const me = pop; // Keep late positioning and redrawing of this window from affecting another one opened after it
  head();
  // build returns a redraw function or { refresh, onClose }
  const built = build(body);
  place(anchor); // Position the window once its contents give it its real size, near the node each time it opens
  const refresh = typeof built === 'function' ? built : built.refresh;
  onClose = typeof built === 'function' ? null : built.onClose || null;
  // Redraw the list when the data changes
  offDoc = on('doc', () => { if (pop) redraw(refresh); });
  // Selecting another node moves the target there
  let selKey = (S.ui.selection || []).join();
  offSel = on('ui', (p) => {
    // Close only when the map really changes. Compare the value too, not only whether map is present.
    if (pop && p && 'map' in p && S.ui.map !== openMap) { closePicker(); return; }
    if (free || !pop || !p || !('selection' in p)) return;
    const k = (S.ui.selection || []).join();
    if (k === selKey) return;
    selKey = k;
    if (!k) { closePicker(); return; }
    requestAnimationFrame(() => {
      if (pop !== me) return;
      head(); place(anchorNow()); redraw(refresh);
      if (!document.activeElement.closest('.win') || me.contains(document.activeElement)) me.querySelector('input:not(:disabled)')?.focus();
    });
  });
}

// ---------- Icons, which are a kind of tag ----------
// An icon is a tag named with emoji, such as "⭐", added or removed from the list in the tag window.
// Ordinary tags can have an icon as a label (icon in the definition, shown as "⭐ Important").
const ICONS_OPEN_KEY = 'aimm.iconsOpen';
const iconsOpen = () => { try { return localStorage.getItem(ICONS_OPEN_KEY) === '1'; } catch { return false; } };
const KNOWN_OPEN_KEY = 'aimm.knownTagsOpen'; // Whether the plugin tags section of the tag window is open
const knownOpen = () => { try { return localStorage.getItem(KNOWN_OPEN_KEY) === '1'; } catch { return false; } };
const setKnownOpen = (v) => { try { localStorage.setItem(KNOWN_OPEN_KEY, v ? '1' : '0'); } catch { /* Works even if it cannot be saved */ } };
const setIconsOpen = (v) => { try { localStorage.setItem(ICONS_OPEN_KEY, v ? '1' : '0'); } catch { /* Works even if it cannot be saved */ } };
const rememberIcon = (i) => { try { localStorage.setItem(RECENT_KEY, JSON.stringify([i, ...recent().filter((x) => x !== i)].slice(0, 16))); } catch { /* Works even if it cannot be saved */ } };
/**
 * Emoji by category. query searches, has(i) tells whether it is set, onPick(i) handles a click, title(i, words) gives
 * the description.
 * all=false shows only those used in this map, recent, and common ones, and onAll adds a button for the rest.
 */
function emojiSections({ query = '', has, onPick, title, all = true, onAll = null, used = [], compact = false }) {
  const btn = ([i, words]) => h('button', { class: 'emoji' + (has(i) ? ' on' : ''), title: title(i, words ? words : i), onclick: () => onPick(i) }, i);
  const row = (list) => h('div', { class: 'emoji-row' }, list.map(btn));
  if (query) {
    const hits = Object.values(EMOJI).flat().filter(([i, w]) => w.toLocaleLowerCase(S.locale).includes(query.toLocaleLowerCase(S.locale)) || i === query);
    for (const i of used) if (i === query && !hits.some(([x]) => x === i)) hits.push([i]);
    if (!hits.length && isIconKey(query)) hits.push([query]); // An emoji missing from the list can be typed directly
    return hits.length ? [h('div', { class: 'pop-label' }, localized('Icons')), row(hits)] : [];
  }
  // compact (tag window): one row without headings, with recent and common icons. Icons used in this map are in the
  // tag list below.
  // The button at the right end opens the full list by category.
  if (compact && !all) {
    const seen = new Set(), items = [...recent().map((i) => [i]), ...(EMOJI.common || [])].filter(([i]) => !seen.has(i) && seen.add(i));
    return [h('div', { class: 'emoji-strip' }, h('div', { class: 'emoji-row one-line' }, items.map(btn)),
      onAll ? h('button', { class: 'mini emoji-all', title: localized('Show all icon categories'), onclick: onAll }, localized('▾ All')) : null)];
  }
  const out = [];
  if (used.length && !compact) out.push(h('div', { class: 'pop-label' }, localized('Icons used in this map')), row(used.map((i) => [i])));
  // Leave out the icons used in the map only if they have their own section
  const rc = recent().filter((i) => compact || !used.includes(i));
  if (rc.length) out.push(h('div', { class: 'pop-label' }, localized('Recently used')), row(rc.map((i) => [i])));
  for (const [name, list] of Object.entries(EMOJI)) {
    if (!all && name !== 'common') continue;
    out.push(h('div', { class: 'pop-label' }, emojiCategoryLabels[name], name === 'common' && onAll ? h('button', { class: 'mini', onclick: onAll }, all ? localized('▴ Collapse') : localized('▾ All icons')) : null), row(list));
  }
  return out;
}
// ---------- System tags ----------
/**
 * System tags of a node, in a window like the one for tags. Values are automatic and read-only.
 * Clicking a name adds or removes a filter for that value. focusKey marks the row of the chip clicked on the node.
 */
export function openSysTagPicker(anchor, { focusKey } = {}) {
  open(anchor, localized('System tags (automatic, read-only)'), (body) => {
    const list = h('div', { class: 'tag-list' });
    body.append(list, h('div', { class: 'pop-foot muted' }, localized('System tags come from each node’s position or update time. Click a name to filter nodes with the same value. Click again to clear.')));
    function draw() {
      const node = selectedNodes()[0];
      const a = (node && S.sys?.get(node.id)) || {};
      const rows = SYSTEM_TAGS.map((k) => {
        const raw = a[k], has = raw !== undefined;
        // Value for the filter (sysFilterValue; for children, the children of this node). null cannot filter.
        const v = sysFilterValue(node, k, raw), text = has ? tagValueText(k, raw) : '—';
        const on = v != null && valueFiltered(k, v);
        const what = sysFilterWhat(k, v);
        // The class name "sys" belongs to headings in the metadata panel (line above), so it is not used here
        return h('div', { class: 'tag-row sysrow' + (has ? ' on' : '') + (k === focusKey ? ' focus' : ''), 'data-attr': k, style: { paddingLeft: '6px' } },
          h('div', { class: 'tag-toggle' },
            h('span', { class: 'check sys-lock', title: localized('System tags are assigned automatically') }, has ? '✓' : ''), tagColorDot(k),
            h('button', { class: 'tname flt' + (on ? ' on' : ''), style: { '--tc': S.doc.schema.attrs[k]?.color || '#64748b' }, disabled: v == null,
              title: `${systemDescription(k)}\n` + (v == null ? localized(' (no nodes to filter)') : on ? localized('Filtering by {value1}. Click to clear.', { value1: (what) }) : localized('Click to filter by {value1}', { value1: (what) })),
              onclick: () => { if (toggleValueFilter(k, v)) notify(localized('Filtered by {value1}. Click again to clear.', { value1: (what) })); setTimeout(draw, 0); } },
            systemLabel(k))),
          // The value field has the shape and size of other tags, but is read-only
          h('input', { type: 'text', class: 'tval sys-ro', readonly: true, tabindex: '-1', value: text, title: (has ? String(Array.isArray(raw) ? raw.join(', ') : raw) + '\n' : '') + localized('This value is automatic and read-only') }));
      });
      list.replaceChildren(...rows);
      setTimeout(() => list.querySelector('.tag-row.focus')?.scrollIntoView({ block: 'nearest' }), 0);
    }
    draw();
    return draw;
  }, { single: true });
}

// ---------- Tags and attributes ----------
/**
 * Window for tags, attributes, and icons. Icons are tags named with emoji, added or removed with a click in the list
 * at the top.
 * ☺ of a tag chooses its label icon, and the list then switches to choosing labels.
 * focusKey opens the window with the value of that tag focused (after a click on a tag of a node). icons: true opens
 * the full icon list (: key).
 */
const cleanTagName = (text) => text.trim().replace(/^[#＃]/, '').trim()
  .replace(/\s*\/\s*/g, '/').replace(/^\/+|\/+$/g, '');
const tagNameProblem = (key) => {
  if (!key) return localized('Enter a tag name');
  if (isSystemKey(key)) return localized('Names starting with System/ are reserved for system tags');
  if (key.split('/').some((part) => !part || Object.hasOwn(Object.prototype, part))) return localized('Some characters are invalid in a tag name');
  return '';
};
const splitTagEntry = (text) => {
  const match = text.match(/^(.+?)\s*[=＝:：]\s*(.*)$/s);
  return { key: enteredTag(cleanTagName(match ? match[1] : text)), raw: match?.[2] };
};

const BOOLEAN_TEXT = new RegExp(`^(?:|✓|true|false|0|1|${YES}|${NO}|yes|no)$`, 'i');
function typedTagValue(raw, type) {
  const value = parseAttrValue(raw ?? '', { type });
  if (typeof value === 'number' && !Number.isFinite(value)) throw localizedError(localized('Enter a number'));
  if (type === 'percent' && typeof value === 'number' && (value < 0 || value > 100)) throw localizedError(localized('Enter a percentage from 0 to 100'));
  if (type === 'boolean' && !BOOLEAN_TEXT.test(raw?.trim() ?? '')) throw localizedError(localized('Enter a supported Boolean value, such as yes or no'));
  if (type === 'date' && typeof value === 'string' && !isFormulaValue(value)) {
    const date = new Date(value + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+date) || !date.toISOString().startsWith(value + 'T')) {
      throw localizedError(localized('Enter a date in YYYY-MM-DD format, such as 2026-11-29'));
    }
  }
  return value;
}

function createTypedTag({ map, ids }, def, value = true) {
  return act('batch', { map, ops: [
    { tool: 'define_attr', args: { ...def, createOnly: true } },
    { tool: 'set_meta', args: { ids, attrs: { [def.key]: value } } },
  ] });
}

const TAG_TYPE_CHARTS = {
  percent: { value: 70, max: 100 },
  bar: { value: 120, max: 300 },
};

function tagTypeHelp(type) {
  if (!ATTR_TYPES.includes(type)) return null;
  const description = tagTypeHelpLabels[type];
  const example = tagTypeExampleLabels[type];
  const chart = TAG_TYPE_CHARTS[type];
  const inputExample = h('span', { class: 'tag-type-example' }, localized('Example: ') + example);
  const examples = chart ? h('span', { class: 'tag-type-examples' }, inputExample,
    h('span', { class: 'tag-type-chart', 'aria-hidden': 'true' }, localized('Preview'),
      h('span', { class: 'tag-type-chart-track' }, h('span', { style: { width: 100 * chart.value / chart.max + '%' } })),
      h('b', {}, chart.value))) : inputExample;
  return h('span', { class: 'tag-type-help' }, h('span', {}, description), examples);
}

/** Tag types with descriptions, the same in the definition list and the window of a single tag. */
export function tagTypeSelect(type, attrs = {}) {
  const current = type || 'auto';
  const types = ATTR_TYPES.includes(current) ? ATTR_TYPES : [...ATTR_TYPES, current];
  return h('select', attrs, types.map((value) => {
    const known = ATTR_TYPES.includes(value);
    const title = known ? tagTypeHelpLabels[value] + localized('\nExample: ') + tagTypeExampleLabels[value] : localized('This type is stored on the tag.');
    return h('option', { value, selected: value === current, title }, known ? tagTypeLabels[value] : value);
  }));
}

/** Edit the definition of one tag. Changes, including icons and colors, are kept until saved. */
function openTagDefinition({ key, initialType = 'auto', targets = { map: S.ui.map }, onSaved, onClose }) {
  const creating = key === undefined;
  const fixedNames = knownTagList().map((t) => t.key);
  const fixed = !creating && fixedNames.includes(key);
  const original = creating ? {} : S.doc.schema.attrs[key] || {};
  const initialName = creating ? '' : fixed ? (original.label || '') : key;
  let icon = original.icon ?? null, color = original.color ?? null;
  let busy = false;

  const name = h('input', { value: initialName, placeholder: fixed ? systemLabel(key) : localized('Example: Plan/Progress'), 'data-key': 'tag-def-name',
    oninput: () => { error.textContent = ''; drawIcon(); } });
  const typeHelp = h('div', { id: 'tag-def-type-help' });
  const type = tagTypeSelect(original.type || initialType, { onchange: syncType, 'aria-describedby': typeHelp.id });
  const startingType = type.value;
  const show = tagDisplaySelect(original.show);
  const ruleStatus = creating ? null : h('div', { class: 'def-rule-status' });
  const options = h('input', { value: (original.options || []).join(', '), placeholder: localized('Example: To do, In progress, Done') });
  const step = h('input', { type: 'number', min: 0, step: 'any', value: original.step ?? '', placeholder: localized('Automatic when blank') });
  const field = (label, control, cls = '') => h('label', { class: 'field ' + cls }, h('span', { class: 'flabel' }, label), control);
  const optionsField = field(localized('Choices (comma-separated)'), options);
  const stepField = field(localized('Step size'), step);
  function syncType() {
    optionsField.hidden = type.value !== 'select';
    stepField.hidden = !isNumberType(type.value);
    const help = tagTypeHelp(type.value);
    typeHelp.replaceChildren(...(help ? [help] : []));
  }

  const colorBox = h('div', { class: 'def-color-choice' });
  function drawColor(refocus = false) {
    const button = colorButton({ cls: 'sw', color: color || TAG_COLOR, title: localized('Tag color'), onPick: (value) => {
      color = value; drawColor(true);
    }, onReset: color ? () => { color = null; drawColor(true); } : null });
    colorBox.replaceChildren(button, h('span', { class: 'muted' }, color ? localized('Custom color') : localized('Default color')));
    if (refocus) button.focus();
  }

  const iconSummary = h('summary');
  const iconSearch = h('input', { type: 'search', 'aria-label': localized('Find an icon for the label'), placeholder: localized('Search by emoji or name'), oninput: drawIconChoices,
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        iconGrid.querySelector('.emoji')?.click();
      }
    } });
  const iconGrid = h('div', { class: 'emoji-grid' });
  const clearIcon = h('button', { class: 'mini', onclick: () => pickIcon(null) }, localized('Remove icon'));
  const iconChoices = h('details', { class: 'def-icon-choice', ontoggle: drawIconChoices },
    iconSummary, h('div', { class: 'def-icon-search' }, iconSearch, clearIcon), iconGrid);
  const iconField = h('div', { class: 'field' }, h('div', { class: 'flabel' }, localized('Label icon')), iconChoices);
  function pickIcon(value) {
    icon = value;
    iconChoices.open = false;
    iconSearch.value = '';
    drawIcon();
    iconSummary.focus();
  }
  function drawIconChoices() {
    if (!iconChoices.open) return;
    iconGrid.replaceChildren(...emojiSections({ query: iconSearch.value.trim(), has: (value) => value === icon, used: icon ? [icon] : [],
      onPick: pickIcon, title: (_value, words) => words }));
  }
  function drawIcon() {
    iconField.hidden = isIconKey(fixed ? key : cleanTagName(name.value));
    iconSummary.textContent = icon ? icon + localized(' Change icon') : localized('Choose an icon');
    clearIcon.hidden = !icon;
  }

  const error = h('p', { class: 'def-error', role: 'alert' });
  const fields = h('fieldset', { class: 'def-editor-fields' },
    field(fixed ? localized('Label') : localized('Name'), name),
    fixed ? h('p', { class: 'muted' }, localized('Name used by extensions: ') + key) : null,
    h('div', { class: 'def-editor-row' }, field(localized('Type'), type), field(localized('On-node display'), show)),
    ruleStatus, typeHelp, stepField, optionsField,
    h('div', { class: 'def-editor-row' }, h('div', { class: 'field' }, h('div', { class: 'flabel' }, localized('Color')), colorBox), iconField),
    error);
  function changes() {
    const next = { type: type.value === 'auto' ? null : type.value, show: tagDisplayValue(show.value), color, icon };
    if (iconField.hidden) next.icon = original.icon ?? null;
    if (fixed) next.label = name.value.trim() || null;
    if (type.value === 'select') next.options = splitAttrOptions(options.value);
    if (isNumberType(type.value)) next.step = step.value === '' ? null : Number(step.value);
    if (!stepField.hidden && step.validity.badInput) next.step = NaN;
    return Object.fromEntries(Object.entries(next).filter(([k, v]) => {
      const previous = k === 'options' ? original[k] || [] : k === 'type' && original[k] === 'auto' ? null : original[k] ?? null;
      return JSON.stringify(previous) !== JSON.stringify(v) || Number.isNaN(v);
    }));
  }

  let dlg, ruleDialog, offDoc, offUI;
  function drawRuleStatus() {
    const focused = ruleStatus.contains(document.activeElement);
    const button = tagRuleDecisionButton(key, { onOpen: (args) => {
      ruleDialog = openShowRules({ ...args, onClose: () => {
        ruleDialog = null;
        if (ruleStatus.isConnected && S.ui.map === targets.map) ruleStatus.querySelector('button')?.focus({ preventScroll: true });
      } });
    } });
    ruleStatus.replaceChildren(h('span', { class: 'muted small' }, localized('Current saved appearance')), button);
    if (focused) button.focus({ preventScroll: true });
  }

  const save = h('button', { onclick: async () => {
    if (busy) return;
    const to = fixed ? key : name.value === initialName && !creating ? key : enteredTag(cleanTagName(name.value));
    const moving = !creating && to !== key;
    const patch = changes();
    const touchesFixedName = fixedNames.some((k) => k === to || (moving && (k.startsWith(key + '/') || k.startsWith(to + '/'))));
    const message = (creating || moving) && (tagNameProblem(to) || (touchesFixedName ? localized('An extension uses this name or hierarchy. Choose another name.') : ''));
    if (message) { error.textContent = message; name.focus(); return; }
    if ('step' in patch && patch.step !== null && !(Number.isFinite(patch.step) && patch.step > 0)) {
      error.textContent = localized('Enter a step size greater than 0'); step.focus(); return;
    }
    error.textContent = '';
    const ops = [];
    if (moving) ops.push({ tool: 'rename_attr', args: { from: key, to, noMerge: true } });
    if (Object.keys(patch).length) ops.push({ tool: 'define_attr', args: { key: to, ...patch } });
    busy = true;
    fields.disabled = save.disabled = cancel.disabled = true;
    let saved = false;
    try {
      const result = creating ? await createTypedTag(targets, { key: to, ...patch })
        : ops.length ? await act('batch', { map: targets.map, ops }) : true;
      if (!result || !dlg.w.isConnected) return;
      saved = true;
      if (patch.icon) rememberIcon(patch.icon);
      dlg.close();
      onSaved?.(to);
    } finally {
      busy = false;
      fields.disabled = save.disabled = cancel.disabled = false;
      if (!saved && dlg.w.isConnected) name.focus();
    }
  } }, creating ? localized('Create and apply') : localized('Save'));
  const cancel = h('button', { onclick: () => dlg.requestClose() }, localized('Cancel'));
  dlg = openDialog({ id: 'tag-definition', cls: 'tag-definition', title: localized('Tag definition'),
    note: creating ? localized('Enter a name to create a tag and apply it to the selected nodes.') : localized('Changes apply to this tag across the map.'),
    content: [fields, h('div', { class: 'btns' }, cancel, confirmAction(save))], confirmOnClose: true, isBusy: () => busy,
    hasDraft: () => name.value !== initialName || Object.keys(changes()).some((k) => k !== 'type' || type.value !== startingType),
    onClose: () => { offDoc?.(); offUI?.(); ruleDialog?.close(); onClose?.(); } });
  if (!dlg) return null;
  offUI = on('ui', () => { if (S.ui.map !== targets.map) dlg.close(); });
  if (ruleStatus) {
    drawRuleStatus();
    offDoc = on('doc', drawRuleStatus);
  }
  drawIcon(); drawColor(); syncType();
  name.focus();
  if (!creating) name.select();
  return dlg;
}

/** Settings button shared by the tag list, definition list, and node information. */
export function tagSettingsButton(key, edit) {
  const title = localized('“{name}” settings', { name: tagPath(key) });
  return h('button', { class: 'mini tag-settings', 'data-key': 'tag-settings:' + key, title, 'aria-label': title,
    onclick: (e) => {
      if (edit) { edit(key); return; }
      const opener = e.currentTarget;
      openTagDefinition({ key, onClose: () => { if (opener.isConnected) opener.focus({ preventScroll: true }); } });
    } }, '⚙');
}

export function openTagPicker(anchor, { focusKey, icons: wantIcons = false } = {}) {
  if (blockEdit()) return;
  let busy = false, goToDefinitions;
  const definitions = h('button', { class: 'mini add', title: localized('Open Tag and attribute definitions in the right panel'),
    onclick: () => goToDefinitions?.() }, localized('Open definitions'));
  open(anchor, localized('Tags, attributes, and icons'), (body) => {
    let query = '', active = null, openedInSearch = true, editor = null;
    let showAll = wantIcons || iconsOpen();
    let candidates = [];
    const input = h('input', { type: 'search', 'data-key': 'q', 'aria-label': localized('Tag name or name=value'), placeholder: localized('Tag name (e.g. Important or Progress=70)'),
      oninput: (e) => { query = e.target.value.trim(); active = null; openedInSearch = true; draw(); } });
    trackWindowDraft(input, () => !!input.value.trim());
    const iconBox = h('div', { class: 'emoji-grid tag-icons' });
    const list = h('div', { class: 'tag-list' });
    const knownBox = h('div', { class: 'known-tags' });
    const announcement = h('span', { class: 'tag-active-label', role: 'status' });
    const hints = keyHints([['↑ ↓', localized('Choose')], ['Enter', localized('Apply')], ['Tab', localized('Go to settings or the value field')]]);
    body.append(input, hints, announcement, iconBox, list, knownBox, h('div', { class: 'pop-foot muted' },
      localized('Click a name to apply or remove it, ▽ to filter, and ⚙ for settings. Use Parent/Child for nested tags.')));
    goToDefinitions = async () => {
      if (busy) return;
      if (input.value.trim() && !await askConfirm(localized('Tag and attribute definitions'), localized('Discard the name or value you entered and open the definitions?'), localized('Open definitions'))) return;
      if (!body.isConnected) return;
      closePicker();
      emit('tagDefinitions');
    };

    const ids = () => S.ui.selection || [];
    const setAttr = (key, value) => act('set_meta', { ids: ids(), attrs: { [key]: value } });
    const targets = () => ({ map: S.ui.map, ids: [...ids()] });
    const addTag = async (key) => {
      const result = await act('set_meta', { ids: ids(), addTags: [key] });
      if (result && isIconKey(key)) {
        rememberIcon(key);
        if (body.isConnected) redraw(drawIcons);
      }
      return result;
    };
    const toggleIcon = (i) => {
      const nodes = selectedNodes(), all = nodes.length && nodes.every((n) => n.meta.attrs[i] !== undefined);
      return all ? setAttr(i, null) : addTag(i);
    };
    function clearQuery() {
      input.value = ''; query = ''; active = null;
    }
    function drawIcons() {
      const nodes = selectedNodes();
      const used = allAttrKeys().map(([k]) => k).filter(isIconKey);
      const has = (i) => nodes.length && nodes.every((n) => n.meta.attrs[i] !== undefined);
      const parts = emojiSections({ query, used, compact: true, all: showAll, onAll: () => { showAll = !showAll; setIconsOpen(showAll); draw(); },
        has, onPick: toggleIcon, title: (i, w) => (has(i) ? localized('Remove: ') : localized('Apply tag: ')) + String(w).split(' ')[0] });
      iconBox.replaceChildren(...parts);
      iconBox.classList.toggle('open', showAll);
      iconBox.hidden = !parts.length;
    }

    function mark({ scroll = false } = {}) {
      for (const c of candidates) c.row.classList.toggle('keyboard-active', c.id === active);
      const current = candidates.find((c) => c.id === active);
      if (scroll && current) current.row.scrollIntoView({ block: 'nearest' });
      announcement.textContent = current?.label || '';
    }
    const candidate = (id, label, row, run) => {
      candidates.push({ id, label, row, run });
      return row;
    };
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) return;
      const index = candidates.findIndex((c) => c.id === active);
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.ctrlKey && !e.metaKey && candidates.length) {
        e.preventDefault();
        const n = candidates.length;
        active = candidates[index === -1 ? (e.key === 'ArrowDown' ? 0 : n - 1) : (index + (e.key === 'ArrowDown' ? 1 : -1) + n) % n].id;
        mark({ scroll: true });
      } else if (e.key === 'Enter' && index >= 0) {
        e.preventDefault();
        if (!busy && !e.repeat) candidates[index].run();
      }
    });

    function enterTag(key, toggle) {
      const { key: typedKey, raw } = splitTagEntry(input.value);
      const problem = tagNameProblem(key);
      if (problem) { notify(problem, 'warn'); return; }
      const def = S.doc.schema.attrs[key];
      const value = key === typedKey && raw !== undefined ? parseAttrValue(raw, def) : undefined;
      if (typeof value === 'number' && !Number.isFinite(value)) { notify(localized('Enter a number'), 'warn'); return; }
      return applyTag(value === undefined ? toggle : () => setAttr(key, value));
    }

    async function applyTag(run) {
      if (busy) return;
      const originalInput = input.value;
      busy = true;
      try {
        const result = await run();
        if (!result || !body.isConnected) return;
        if (input.value === originalInput) clearQuery();
        draw();
        input.focus();
      } finally { busy = false; }
    }

    function editDefinition(key, initialType) {
      if (busy || editor) return;
      editor = openTagDefinition({ key, initialType, targets: targets(),
        onSaved: (saved) => {
          if (key === undefined) clearQuery();
          else if (saved !== key && query) { input.value = saved; query = saved; }
          draw();
          if (key === undefined) focusRow(saved);
          else input.focus();
        },
        onClose: () => { editor = null; if (body.isConnected) input.focus({ preventScroll: true }); } });
    }

    async function pickType(type) {
      if (busy || editor) return;
      const { key, raw } = splitTagEntry(input.value);
      if (!key) { editDefinition(undefined, type); return; }
      const problem = tagNameProblem(key);
      if (problem) { notify(problem, 'warn'); return; }
      if (allAttrKeys().some(([k]) => k === key) || knownTagList().some((t) => t.key === key)) {
        notify(localized('“{name}” already exists. Open its settings with ⚙.', { name: tagPath(key) }), 'warn');
        return;
      }
      let value;
      try { value = typedTagValue(raw, type); }
      catch (error) { notify(error.message, 'warn'); return; }
      const originalInput = input.value;
      busy = true;
      try {
        const result = await createTypedTag(targets(), { key, ...(type === 'auto' ? {} : { type }) }, value);
        if (!result || !body.isConnected) return;
        if (input.value === originalInput) clearQuery();
        draw();
        if (raw === undefined) focusRow(key);
        else input.focus();
      } finally { busy = false; }
    }

    /** Value field, shared with the metadata panel and table. */
    const valueField = (k, v) => attrValueField(k, v, (nv) => { if (JSON.stringify(nv) !== JSON.stringify(selectedNodes()[0]?.meta.attrs[k])) setAttr(k, nv); },
      { aiTarget: selectedNodes().length === 1 ? selectedNodes()[0].id : null, dataKey: 'v:' + k, className: 'tval', placeholder: localized('Value, such as weight'), title: localized('Leave blank for a tag without a value'), enterBlurs: true, onInvalid: () => draw() });
    function draw() {
      candidates = [];
      drawIcons();
      const top = list.scrollTop;
      const nodes = selectedNodes();
      const { key } = splitTagEntry(query), q = key.toLowerCase();
      const allKeys = allAttrKeys(), used = new Set(allKeys.map(([k]) => k));
      const known = knownTagList();
      const rows = [];
      const exactKnown = known.some((t) => t.key === key);
      if (key && !used.has(key) && !exactKnown) {
        const label = localized('“{name}” — create and apply', { name: tagPath(key) });
        const run = () => enterTag(key, () => addTag(key));
        rows.push(candidate('new', label, h('div', { class: 'tag-row new' }, h('button', { class: 'tag-toggle', onclick: run }, '＋ ', label)), run));
      }
      for (const [k, count] of allKeys) {
        const def = S.doc.schema.attrs[k] || {};
        if (q && !k.toLowerCase().includes(q) && !tagPath(k).toLowerCase().includes(q) && !def.label?.toLowerCase().includes(q)) continue;
        const all = nodes.length && nodes.every((n) => n.meta.attrs[k] !== undefined);
        const some = nodes.some((n) => n.meta.attrs[k] !== undefined);
        const v = nodes.length === 1 ? nodes[0].meta.attrs[k] : undefined;
        const toggle = () => all ? setAttr(k, null) : addTag(k);
        const row = h('div', { class: 'tag-row' + (all ? ' on' : some ? ' some' : ''), 'data-attr': k },
          h('div', { class: 'tag-toggle' },
            h('button', { class: 'check', title: all ? localized('Remove from this node') : localized('Apply to this node'), onclick: toggle }, all ? '✓' : some ? '−' : ''), tagColorDot(k),
            h('button', { class: 'tname flt' + (tagFiltered(k) ? ' filtered' : ''), style: { '--tc': def.color || TAG_COLOR },
              title: (all ? localized('Remove: ') : localized('Apply: ')) + tagPath(k), onclick: toggle },
              k.includes('/') ? h('span', { class: 'muted' }, tagPrefix(k)) : null, tagText(k)),
            h('button', { class: 'mini tag-flt' + (tagFiltered(k) ? ' on' : ''),
              title: tagFiltered(k) ? localized('“{name}” — clear filter', { name: tagPath(k) }) : localized('“{name}” — filter nodes with this tag', { name: tagPath(k) }),
              onclick: () => { if (toggleTagFilter(k)) notify(localized('“{name}” added to the filter. Click again to remove.', { name: systemLabel(k) })); setTimeout(draw, 0); } }, '▽'),
            tagSettingsButton(k, editDefinition)),
          all && nodes.length === 1 ? [valueColorDot(k, v), isLiveFormula(v) ? fxResult(nodes[0].id, k) : null, withAssist(valueField(k, v))]
            : h('span', { class: 'muted tcount' }, count ? count + localized(' items') : localized('Unused')));
        rows.push(candidate('tag:' + k, tagText(k), row, () => enterTag(k, toggle)));
      }
      list.replaceChildren(...(rows.length ? rows : !q ? [h('p', { class: 'muted' }, localized('No tags yet'))] : []));
      list.scrollTop = top;
      drawKnown(known, used, key, q, nodes);
      if (!candidates.some((c) => c.id === active)) {
        active = key ? (used.has(key) ? 'tag:' + key : exactKnown ? 'known:' + key : 'new') : null;
      }
      mark();
    }

    function drawKnown(known, used, key, q, nodes) {
      const top = knownBox.querySelector('.known-list')?.scrollTop || 0;
      const hits = q ? known.filter((t) => !used.has(t.key) && (t.key.toLowerCase().includes(q) || tagPath(t.key).toLowerCase().includes(q) || t.desc.toLowerCase().includes(q))) : known;
      const opened = q ? openedInSearch : knownOpen();
      const typeHint = !key ? localized('You can enter a name after choosing the type.') : used.has(key) || known.some((t) => t.key === key)
        ? localized('“{name}” already exists. Use ⚙ to change its type.', { name: tagPath(key) }) : localized('With the selected type, “{name}” will be created and applied.', { name: tagPath(key) });
      const heading = h('button', { class: 'mini known-head', 'data-key': 'known-tags', 'aria-expanded': String(opened),
        onclick: () => {
          if (q) openedInSearch = !opened;
          else setKnownOpen(!opened);
          draw();
          knownBox.querySelector('.known-head').focus();
          const panel = body.closest('.win');
          if (panel) keepInView(panel);
        } }, (opened ? '▾ ' : '▸ ') + localized('Extension tags and tag types'));
      const groups = [];
      if (opened) {
        for (const t of known) {
          if (!t.pickerGroup) continue;
          const matchesGroup = !q || [t.pickerGroup, t.key, t.desc].some((text) => text.toLowerCase().includes(q));
          const options = (pluginChoicesFor(t.key) || []).filter(({ value, label, title }) =>
            matchesGroup || [value, label, title].some((text) => text.toLowerCase().includes(q)));
          if (!options.length) continue;
          groups.push(h('div', { class: 'pop-label known-section' }, t.pickerGroup),
            ...options.map(({ value, label, title }) => {
              const on = nodes.length > 0 && nodes.every((n) => n.meta.attrs[t.key] === value);
              const run = () => applyTag(() => on || setAttr(t.key, value));
              const row = h('button', { class: 'known-row known-value' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: run },
                h('span', { class: 'known-name' }, label, on ? ' ✓' : ''),
                h('span', { class: 'known-desc muted' }, title));
              return candidate(JSON.stringify(['known-value', t.key, value]), label, row, run);
            }));
        }
        if (hits.length) groups.push(h('div', { class: 'pop-label known-section' }, q ? localized('Extension tags (matches: {count})', { count: hits.length }) : localized('Extension tags')),
          ...hits.map((t) => {
            const on = nodes.length && nodes.every((n) => n.meta.attrs[t.key] !== undefined);
            const label = tagText(t.key);
            const run = () => addKnown(t);
            const button = h('button', { class: 'known-row' + (on ? ' on' : ''), title: t.desc, onclick: run },
              h('span', { class: 'known-name' }, t.key.includes('/') ? h('span', { class: 'muted' }, tagPrefix(t.key)) : null, label, on ? ' ✓' : ''),
              h('span', { class: 'known-desc muted' }, t.desc));
            const row = used.has(t.key) ? h('div', { class: 'known-tag-actions' }, button, tagSettingsButton(t.key, editDefinition)) : button;
            return candidate('known:' + t.key, label, row, () => {
              const entry = splitTagEntry(input.value);
              if (entry.key === t.key && entry.raw !== undefined) {
                enterTag(t.key, run);
              } else run();
            });
          }));
        groups.push(h('div', { class: 'pop-label known-section' }, localized('Choose a type and create a tag')),
          h('p', { class: 'tag-type-note muted' }, typeHint),
          ...ATTR_TYPES.map((type) => {
            const label = tagTypeLabels[type];
            const run = () => pickType(type);
            return candidate('type:' + type, label, h('button', { class: 'known-row tag-type', 'data-tag-type': type, onclick: run },
              h('span', { class: 'known-name' }, label),
              tagTypeHelp(type)), run);
          }));
      }
      const region = h('div', { class: 'known-list' }, groups);
      knownBox.replaceChildren(...(opened ? [heading, region] : [heading]));
      if (opened) region.scrollTop = top;
    }
    const VALUE_TYPES = new Set(['text', 'longtext', 'number', 'date', 'select']);
    /** Add a plugin tag, and move to its value field if it needs a value. */
    async function addKnown(t) {
      const nodes = selectedNodes();
      if (busy || !nodes.length) return;
      if (!t.flagOk && t.type === 'longtext') {
        const n = nodes[0], cur = n.meta.attrs[t.key];
        openLongTextEditor({ title: localized('“{name}” value', { name: tagPath(t.key) }), value: typeof cur === 'string' ? cur : '', note: t.desc, ai: nodes.length === 1 ? { nodeId: n.id, key: t.key } : null,
          onSave: (v) => setAttr(t.key, v === '' ? true : v) });
        return;
      }
      if (!t.flagOk && t.type === 'date' && !S.doc.schema.attrs[t.key]?.type) await act('define_attr', { key: t.key, type: 'date' });
      const missing = t.flagOk ? nodes.some((n) => n.meta.attrs[t.key] === undefined) : nodes.every((n) => n.meta.attrs[t.key] === undefined);
      if (missing) await act('set_meta', { ids: nodes.map((n) => n.id), addTags: [t.key] });
      clearQuery();
      draw();
      if (!t.flagOk && VALUE_TYPES.has(t.type)) focusRow(t.key);
      else input.focus();
    }
    function focusRow(k) {
      const row = k && [...list.querySelectorAll('.tag-row')].find((r) => r.dataset.attr === k);
      const val = row?.querySelector('.tval, input[type=checkbox]');
      row?.scrollIntoView({ block: 'nearest' });
      (val || input).focus();
      if (val?.tagName === 'INPUT' && val.type !== 'checkbox') val.select();
    }
    draw();
    const offRegistry = on('registry', () => { if (body.isConnected) redraw(draw); });
    setTimeout(() => { if (body.isConnected && !editor) focusRow(focusKey); }, 0);
    return { refresh: draw, onClose: () => { offRegistry(); editor?.close(); } };
  }, { cls: 'tag-pop', head: definitions, isBusy: () => busy });
}

// ---------- Groups ----------
// Works like the tag window: click to add to or remove from a group, type a name and press Enter to filter or create
// one, and ✎ to rename.
const GROUP_KINDS = { boundary: localized('Boundary'), summary: localized('Summary'), set: localized('Set') };
const GROUP_COLORS = ['#f59e0b', '#10b981', '#6366f1', '#ef4444', '#06b6d4'];
const KIND_KEY = 'aimm.groupKind';
export function openGroupPicker(anchor) {
  let query = '';
  let kind = (() => { try { return GROUP_KINDS[localStorage.getItem(KIND_KEY)] ? localStorage.getItem(KIND_KEY) : 'boundary'; } catch { return 'boundary'; } })();
  open(anchor, localized('Groups'), (body) => {
    const input = h('input', { type: 'search', 'data-key': 'q', placeholder: localized('Enter a group name and press Enter. New names create a group.'), oninput: (e) => { query = e.target.value.trim(); draw(); } });
    trackWindowDraft(input, () => !!input.value.trim());
    const list = h('div', { class: 'tag-list' });
    const kindSel = h('select', { title: localized('Type of new group'), onchange: (e) => { kind = e.target.value; try { localStorage.setItem(KIND_KEY, kind); } catch { /* Works even if it cannot be saved */ } } },
      Object.entries(GROUP_KINDS).map(([v, l]) => h('option', { value: v, selected: v === kind }, l + (v === 'boundary' ? localized(' (border around a branch)') : v === 'summary' ? localized(' (bracket around siblings)') : localized(' (across branches)')))));
    body.append(input, list, h('div', { class: 'pop-foot muted' }, h('div', { class: 'list-row' }, h('span', {}, localized('New group type')), kindSel), localized('Click a group to add or remove nodes, or ✎ to rename it. Click its name in the inspector to filter by group.')));
    const ids = () => S.ui.selection || [];
    const groups = () => S.doc.groups || [];
    const toggle = (g) => {
      const all = ids().every((id) => g.nodeIds.includes(id));
      act('update_group', all ? { id: g.id, removeNodeIds: ids() } : { id: g.id, addNodeIds: ids() });
    };
    const create = async (name) => {
      const g = await act('create_group', { name, kind, nodeIds: ids(), color: GROUP_COLORS[groups().length % GROUP_COLORS.length] });
      if (g) notify(localized('Created “{value1}” ({value2}) and added the selection', { value1: (name), value2: GROUP_KINDS[kind] }), 'success');
    };
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229 || e.key !== 'Enter') return;
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      const hit = groups().find((g) => g.name === name);
      if (hit) toggle(hit); else create(name);
      input.value = ''; query = ''; draw();
    });
    function draw() {
      const sel = ids(), q = query.toLowerCase();
      const rows = groups().filter((g) => !q || g.name.toLowerCase().includes(q)).map((g) => {
        const all = sel.length && sel.every((id) => g.nodeIds.includes(id));
        const some = sel.some((id) => g.nodeIds.includes(id));
        const tog = h('button', { class: 'tag-toggle', title: all ? localized('Remove') : localized('Add'), onclick: () => toggle(g) },
          h('span', { class: 'check' }, all ? '✓' : some ? '−' : ''), h('i', { class: 'dot', style: { background: g.color } }), h('span', { class: 'tname' }, g.name));
        const map = S.ui.map;
        return h('div', { class: 'tag-row' + (all ? ' on' : some ? ' some' : ''), 'data-gid': g.id, style: { paddingLeft: '6px' } },
          tog,
          h('span', { class: 'muted gkind' }, GROUP_KINDS[g.kind] ? GROUP_KINDS[g.kind] : g.kind),
          h('span', { class: 'muted tcount' }, localized('Count: {value1}', { value1: (g.nodeIds.length) })),
          h('button', { class: 'mini', title: localized('Rename'), onclick: () => editInPlace(tog, { value: g.name, placeholder: localized('Group name'), allowEmpty: false, onSave: (name) => act('update_group', { map, id: g.id, name }) }) }, '✎'));
      });
      if (query && !groups().some((g) => g.name === query)) rows.unshift(h('div', { class: 'tag-row new' }, h('button', { class: 'tag-toggle', onclick: () => { create(query); input.value = ''; query = ''; draw(); input.focus(); } }, localized('+ Create “{value1}” ({value2}) and add the selection', { value1: (query), value2: GROUP_KINDS[kind] }))));
      list.replaceChildren(...(rows.length ? rows : [h('p', { class: 'muted' }, localized('No groups yet. Enter a name and press Enter to create one.'))]));
    }
    draw();
    setTimeout(() => input.focus(), 0);
    return draw;
  });
}

// ---------- Notes ----------
// Opened from 📝 on a node or the context menu. Changes are saved when the window closes, the field loses focus,
// or another node is selected, so Esc does not lose them. Empty text removes the note.
export function openNoteEditor(anchor) {
  let id = null, original = '', map = null;
  open(anchor, localized('Note'), (body) => {
    const label = h('div', { class: 'pop-label' });
    // Pin: keep the note visible on the map (read-only) without focus. It affects the layout.
    const pin = h('button', { class: 'mini pin-btn', title: localized('Pin the note to show it on the map. The layout adjusts to fit.'), onclick: () => togglePin() }, localized('📌 Pin'));
    const ta = h('textarea', { class: 'note-edit', 'data-key': 'note', rows: 7, readonly: IS_VIEW || null, placeholder: IS_VIEW ? localized('This node has no note') : localized('Enter details, sources, or URLs. Leave blank to remove the note.') });
    const copy = h('button', { class: 'mini', 'data-key': 'note-copy', 'aria-label': localized('Copy note'), title: localized('Copy the note to the clipboard'),
      disabled: true, onpointerdown: (e) => e.preventDefault(), onclick: () => copyText(ta.value, localized('Note')) }, localized('⧉ Copy'));
    const syncCopy = () => { copy.disabled = !ta.value.trim(); };
    ta.addEventListener('input', syncCopy);
    const togglePin = () => {
      if (!id) return;
      save(); // Save the current text before changing the pin
      const n = S.index.get(id)?.node;
      if (!n) return;
      if (!n.notePinned && !ta.value.trim()) { notify(localized('Add a note before pinning it'), 'warn'); return; }
      act('update_node', { map, id, notePinned: !n.notePinned });
    };
    const unchanged = () => ta.value === original.replace(/\r\n?/g, '\n');
    const save = () => {
      if (IS_VIEW || !id || unchanged()) return;
      const v = ta.value.replace(/\s+$/, '');
      if (v !== original) { saveField({ map, id, field: 'note', value: v, original }).then((ok) => { if (!ok) refresh(); }); original = v; } // If saving fails, a window opens, so this field returns to the current note
    };
    trackWindowDraft(ta, () => !unchanged());
    ta.addEventListener('blur', () => { if (!awayConfirmationPending(ta)) save(); });
    body.append(h('div', { class: 'list-row np-head' }, label, h('span', { class: 'list-row' }, copy, IS_VIEW ? null : pin)), ta,
      h('div', { class: 'pop-foot muted' }, IS_VIEW ? localized('Click another node to switch to its note.') : localized('Notes save automatically. Click another node to switch to its note.')));
    if (!IS_VIEW) body.append(h('div', { class: 'list-row' }, confirmAction(h('button', { onclick: closePicker }, localized('Save and close')))));
    const refresh = () => {
      const n = firstSelected();
      if (!n) return;
      if (n.id !== id) { save(); id = n.id; map = S.ui.map; original = n.note || ''; ta.value = original; ta.rows = Math.min(22, Math.max(7, original.split('\n').reduce((sum, l) => sum + Math.max(1, Math.ceil(l.length / 26)), 1))); } // Long notes get more room
      else if (unchanged() && (n.note || '') !== original) { original = n.note || ''; ta.value = original; } // Show changes by others, such as an AI, unless there are unsaved edits
      syncCopy();
      label.textContent = localized('Note for “{value1}”', { value1: (oneLine(n.text, 30)) }) + (S.ui.selection.length > 1 ? localized(' (first selected node)') : '');
      pin.textContent = n.notePinned ? localized('📌 Pinned (unpin)') : localized('📌 Pin');
      pin.classList.toggle('on', !!n.notePinned);
    };
    refresh();
    setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 0);
    return { refresh, onClose: (reason) => { if (reason === 'explicit') save(); } };
  }, { cls: 'wide', single: true });
}

/**
 * Window for a link (from the context menu): a URL or the path of a local file or folder.
 * 📂 chooses a file or folder. Clicking another node switches to its link.
 */
export function openLinkEditor(anchor) {
  if (blockEdit()) return;
  let id = null, original = '', map = null;
  open(anchor, localized('Link'), (body) => {
    const label = h('div', { class: 'pop-label' });
    const inp = h('input', { type: 'text', class: 'link-edit', 'data-key': 'link-edit', placeholder: localized('https://… or a local file path') });
    trackWindowDraft(inp, () => cleanLink(inp.value) !== original);
    const save = () => {
      if (!id) return;
      const v = cleanLink(inp.value);
      if (v !== original) { act('update_node', { map, id, link: v }); original = v; }
    };
    const pick = h('button', { class: 'mini link-pick', title: localized('Choose a local file or folder to link'), onclick: async () => {
      const target = id, tmap = map, cur = cleanLink(inp.value);
      const r = await openFileDialog({ title: localized('Choose a file or folder to link'), ok: localized('Link'), start: cur && isLocalLink(cur) ? cur.replace(/[\\/][^\\/]*$/, '') : null });
      if (!r?.length || !target) return;
      if (target === id) { inp.value = r[0].path; original = r[0].path; }
      act('update_node', { map: tmap, id: target, link: r[0].path });
    } }, '📂');
    body.append(h('div', { class: 'list-row' }, label), h('div', { class: 'link-row' }, inp, pick),
      h('div', { class: 'pop-foot muted' }, localized('Links save automatically. Leave blank to remove the link. Click another node to switch to its link.')),
      h('div', { class: 'list-row' }, confirmAction(h('button', { onclick: closePicker }, localized('Save and close')))));
    const refresh = () => {
      const n = firstSelected();
      if (!n) return;
      if (n.id !== id) { save(); id = n.id; map = S.ui.map; original = n.link || ''; inp.value = original; }
      else if (cleanLink(inp.value) === original && (n.link || '') !== original) { original = n.link || ''; inp.value = original; } // Show changes by others, such as an AI, unless there are unsaved edits
      label.textContent = localized('Link for “{value1}”', { value1: (oneLine(n.text, 30) || localized('(no text)')) }) + (S.ui.selection.length > 1 ? localized(' (first selected node)') : '');
    };
    refresh();
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
    return { refresh, onClose: (reason) => { if (reason === 'explicit') save(); } };
  }, { cls: 'wide', single: true });
}

// ---------- Branch filter (▽) ----------
// Filters only the descendants of the selected node. The display mode and highlight follow the map filter.
// The target follows the selected node, but stays when a node without children is selected.
// With several nodes selected, it is the selection filter for them and their descendants (ui.selFilter).
// Plugins can replace the contents (branchPanels in app/core.js). plugins/analysis/ shows the breakdown of tags for
// filtering.
// In maps without such a plugin, a simple text filter appears (simpleBranchFilter below).
let lastBranchId = null; // Current target of the simple filter, kept when a node without children is selected
export function openBranchFilter(anchor) {
  let usedPanel = null;
  open(anchor, localized('Filter descendants'), (body) => {
    function draw() {
      const panel = branchPanels[branchPanels.length - 1] || null;
      if (usedPanel && usedPanel !== panel) { try { usedPanel.close?.(); } catch (err) { pluginErrors.report(usedPanel.plugin, err); } } // The plugin was turned off
      usedPanel = panel;
      const sels = selectedNodes(), sel = sels[0] || null, cur = panel ? S.ui.analysis?.id : lastBranchId;
      const title = body.closest('.popover')?.querySelector('.pop-head b');
      const keep = body.querySelector('input[data-key="an-text"]') === document.activeElement; // While typing, return the cursor to the field
      const onChange = () => setTimeout(draw, 0);
      // Tell the plugin the target, but later: starting the analysis redraws the map, and a redraw during click
      // handling would detach the pressed button and close the window as an outside click
      const tell = (target) => { if (panel?.open) setTimeout(() => { if (body.isConnected && usedPanel === panel) { try { panel.open(target); } catch (err) { pluginErrors.report(panel.plugin, err); } } }, 0); };
      let view;
      if (sels.length > 1) {
        if (title) title.textContent = localized('Filter selection');
        const ids = selTops(sels).map((n) => n.id);
        tell({ sel: ids });
        view = panel ? safeRender(panel, { sel: sels }, { onChange }) : simpleBranchFilter({ sel: sels }, onChange);
      } else {
        if (title) title.textContent = localized('Filter descendants');
        const id = sel?.children.length ? sel.id : cur && S.index.get(cur)?.node.children.length ? cur : null;
        if (!id) { body.replaceChildren(h('p', { class: 'muted' }, !sel ? localized('Select a node.') : localized('Select a node with children.'))); return; }
        lastBranchId = id;
        tell(id);
        view = panel ? safeRender(panel, id, { onChange }) : simpleBranchFilter(id, onChange);
      }
      body.replaceChildren(view || h('p', { class: 'muted' }, localized('An extension error prevented this window from loading.')));
      if (keep) { const i = body.querySelector('input[data-key="an-text"]'); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); }
      // Redraws can change the height or replace the anchor node, so move the window back onto the screen if needed
      requestAnimationFrame(() => {
        const p = body.closest('.popover');
        if (!p) return;
        const r = p.getBoundingClientRect();
        if (r.bottom > innerHeight - 8) p.style.top = Math.max(8, innerHeight - r.height - 8) + 'px';
      });
    }
    draw();
    // Tell the plugin on closing. Branch analysis then removes the bars of the branch, unless bars for the whole map
    // are on. The filter stays.
    return { refresh: draw, onClose: () => { const p = usedPanel; usedPanel = null; if (p?.close) { try { p.close(); } catch (err) { pluginErrors.report(p.plugin, err); } } } };
  }, { cls: 'wide analysis-pop', single: true });
}
/** Simple filter used without a plugin: filters the branch or selection by text only. */
function simpleBranchFilter(target, onChange) {
  const isSel = typeof target === 'object' && !!target?.sel;
  let sc, what;
  if (isSel) {
    const tops = selTops(target.sel), ids = tops.map((n) => n.id);
    sc = { get: () => selFilterRaw(), set: (f) => setSelFilter(f, ids) };
    what = localized('the {value1} selected nodes and their descendants', { value1: (tops.length) });
  } else {
    sc = { get: () => branchFilterRaw(target) || {}, set: (f) => setBranchFilter(target, f) };
    what = localized('descendants of “{value1}”', { value1: (oneLine(S.index.get(target)?.node.text, 30)) });
  }
  const f = sc.get(), active = !isEmptyFilter(f);
  return h('div', { class: 'analysis simple-bf' },
    h('p', { class: 'muted small' }, localized('Filter text within {value1}. The filter panel controls display and highlighting. The filter stays active after this window closes.', { value1: (what) })),
    h('input', { type: 'search', 'data-key': 'an-text', value: f.text || '', placeholder: localized('Filter by text'),
      oninput: (e) => { sc.set({ ...sc.get(), text: e.target.value.trim() }); onChange(); } }),
    active ? h('div', { class: 'an-count' }, h('span', { class: 'muted small' }, localized('Filtering by: ') + filterLabel(f)), h('button', { class: 'mini', onclick: () => { sc.set(null); onChange(); } }, localized('Clear'))) : null,
    h('p', { class: 'muted small' }, localized('To filter by tag counts, enable Branch analysis under Display → Extensions for this map.')));
}

/**
 * Open a pop-up window. Plugins can use it too, for example for comments to AI. build(body) returns a redraw function
 * or { refresh, onClose }.
 * opts: { cls, single (only the first selected node is the target), free (the target is not a node, and the window
 * stays open when the selection changes) }
 */
export const openPopover = (anchor, title, build, opts) => open(anchor, title, build, opts);
