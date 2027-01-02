// Metadata panel (right): view and edit the contents and metadata of the selected nodes
import { S, on, act, call, select, selectedNodes, h, displaySettings, calcMap, fmtDate, actorLabel, allAttrKeys, inspectorSections, notify, copyText, PALETTE, toggleTagFilter, toggleGroupFilter, tagFiltered, groupFiltered, tagColor, TAG_COLOR, GROUP_COLOR, nodeCtx, toggleValueFilter, valueFiltered, sysFilterValue, chipCondCount, condModeSwitch, filterModeSwitch, filterLabel, highlightSwitch, sysFilterWhat, isLiveFormula, formulasOn, barItemsFor, targetActionParts, emit, branchColor, setUI, service, systemLabel, systemDescription, systemValue, tagValueText, tagText, tagPrefix, tagPath } from '/app/core.js';
import { openColorPicker, colorButton, tagColorDot, valueColorDot } from '/app/colorpick.js';
import { tagSettingsButton, tagTypeSelect, openTagPicker, openGroupPicker, openBranchFilter } from '/app/pickers.js';
import { groupSelection, deleteSelected, sendSelectionToAI, askAICheck, requestEdit, REORDER, reorder, reorderBlocked, CHILD_SORTS, sortChildren, toggleNotePins, toggleTextPins, toggleImagePins, copyNodeText, copyNodeNotes, noteSavePatch } from '/app/actions.js';
import { openImageViewer } from '/app/imageview.js';
import { clipScroll, unclipScroll } from '/app/clipscroll.js';
import { editInPlace } from '/app/inline.js';
import { isNumberType, isFormulaValue, nodeVector, oneLine, cleanLink, isLocalLink, linkIsImage, isIconKey, attrDepth, attrValueText, parseAttrValue, showRules, showFallback, ruleSummary, attrDecision, SYSTEM_TAGS, splitAttrOptions } from '/shared/model.js';
import { openShowRules, tagDisplaySelect, tagDisplayValue, tagRuleDecisionButton, tagRuleDecisionContext } from '/app/showrules.js';
import { valueField } from '/app/valuefield.js';
import { openFileDialog } from '/app/filedialog.js';
import { askConfirm } from '/app/dialog.js';
import { saveField } from '/app/conflict.js';
import { attachFormulaAssist, checkFormula } from '/app/formula.js';
import { perfStart, perfTime } from '/app/perf.js';
import { textFor } from '/shared/t.js';
import { setAttr, setText } from '/app/textplace.js';

const { t } = textFor(import.meta.url);
const perfTimeMap = (fn) => perfTime('inspector.map', fn); // Map overview, shown when nothing is selected

let host;
let focusNext = null; // Field (data-key) to focus after the next redraw
let mapPanel = false; // true: show the map overview with the tag definitions even with a node selected (opened from the heading). Changing the selection returns to the node.
let changesView = null; // Result of comparing with earlier versions { id, loading, data, error }, kept across redraws

async function loadChanges(id) {
  changesView = { id, loading: true };
  render();
  try { changesView = { id, data: await call('node_changes', { id }) }; }
  catch (err) { changesView = { id, error: err.message }; }
  render();
}

/** List of changes, before and after, from earlier Git versions. */
function renderChanges(id) {
  const v = changesView;
  if (!v || v.id !== id) return null;
  if (v.loading) return h('div', { class: 'changes muted' }, t('Checking saved versions…'));
  if (v.error) return h('div', { class: 'changes muted' }, t('Error: ') + v.error);
  const d = v.data;
  const val = (cls, x) => h('div', { class: `chg-val ${cls}${x == null || x === '' ? ' empty' : ''}` }, x == null || x === '' ? t('(none)') : x);
  return h('div', { class: 'changes' },
    !d.changes.length ? h('div', { class: 'muted' }, t('No value changes were found in the recorded history.')) : null,
    d.changes.map((c) => h('div', { class: 'chg' },
      h('div', { class: 'chg-when' }, `${fmtDate(c.at)}　${actorLabel(c.by)}${c.commit ? '' : t(' (pending Git checkpoint)')}`),
      c.items.map((it) => h('div', { class: 'chg-item' }, h('span', { class: 'chg-label' }, it.label), val('before', it.before), val('after', it.after))),
    )),
    h('div', { class: 'muted' }, t('History starts at {value1} ({value2}). {value3}', { value1: (fmtDate(d.base.at)), value2: (d.base.commit ? t('First version saved in Git') : t('Current version')), value3: (d.note) })),
  );
}

const field = (label, ...body) => h('label', { class: 'field' }, h('span', { class: 'flabel' }, label), ...body);
const onEnter = (fn) => (e) => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); fn(e); } };

/** Input for an attribute value by its type. Shared with the tag window and table (app/valuefield.js). */
function valueInput(key, value, save, aiTarget = null) {
  return valueField(key, value, save, { aiTarget, dataKey: 'a:' + key, onInvalid: () => render() });
}

/**
 * Switch for showing the attribute on nodes, for all nodes that have it. Each click goes to the next of automatic,
 * shown, and hidden.
 * Automatic follows the display rules of the map (removes show from define_attr).
 */
function showCycle(k, def, shown, ruleId = null) {
  const mode = def.show === undefined ? 'auto' : def.show ? 'show' : 'hide';
  const next = { auto: true, show: false, hide: null }[mode];
  const nextLabel = { auto: t('Show'), show: t('Hide'), hide: t('Automatic') }[mode];
  const now = mode === 'auto' ? t('Automatic ({value1} by display rules)', { value1: (shown ? t('Show') : t('Hide')) }) : mode === 'show' ? t('Always show') : t('Always hide');
  return h('button', { class: 'mini eye' + (shown ? ' on' : '') + (mode === 'auto' ? ' auto' : ''),
    title: t('On-node display: {value1}\nClick to use “{value2}” for this attribute (Automatic → Show → Hide).\nRight-click for this tag’s display rules.', { value1: (now), value2: (nextLabel) }),
    onclick: () => act('define_attr', { key: k, show: next }),
    oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); openShowRules({ key: k, open: ruleId }); } }, (mode === 'auto' ? t('Auto · ') : '') + (shown ? t('Show') : t('Hide')));
}

/**
 * Value field that works like a spreadsheet cell. A value that starts with "=" is a formula for this node only.
 * For a formula, it shows the result (Σ 16 or ⚠), and a click shows the formula for editing, with suggestions.
 */
function cellInput(k, stored, result, err, ids) {
  const save = (nv) => act('set_meta', { ids, attrs: { [k]: nv } });
  if (!isLiveFormula(stored)) { // Without the formula plugin, a formula is an ordinary text field
    const el = valueInput(k, stored, save, ids.length === 1 ? ids[0] : null);
    const inp = el.tagName === 'INPUT' ? el : el.querySelector?.('input');
    const box = h('div', { class: 'aval' }, valueColorDot(k, stored), el);
    if (inp && inp.type === 'text' && formulasOn()) { // Only while the formula plugin is active
      inp.title += t('\nStart with = to enter a formula, for example =sum(desc, [Hours]).');
      // Typing "=" opens a wide formula field below the row, since the narrow one is hard to write in
      let moved = false;
      inp.addEventListener('change', (e) => { if (moved) e.stopImmediatePropagation(); }, true);
      inp.addEventListener('input', () => {
        if (moved || !/^\s*[=＝]/.test(inp.value)) return;
        moved = true;
        openFxEditor(box, k, inp.value.trim(), (v) => save(v === '' ? (stored ?? true) : parseAttrValue(v, S.doc.schema.attrs[k] || {})), () => render());
      });
    }
    return box;
  }
  const box = h('div', { class: 'aval formula' });
  const edit = () => openFxEditor(box, k, stored, (v) => { if (v !== stored) save(v === '' ? true : parseAttrValue(v, S.doc.schema.attrs[k] || {})); else render(); }, () => render());
  box.append(h('div', { class: 'fx-view' + (err ? ' err' : ''), tabindex: 0, 'data-key': 'fx:' + k,
    title: t('Formula: {value1}{value2}\nClick to edit', { value1: (stored), value2: (err ? '\n' + err : '') }),
    onclick: edit, onkeydown: (e) => { if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); edit(); } } },
  err ? [h('span', { class: 'fx-err' }, '⚠ ' + err)] : [h('i', { class: 'calc-mark' }, 'Σ'), h('b', {}, attrValueText(result))],
  h('span', { class: 'fx-src' }, stored)));
  return box;
}

/**
 * Wide field for a formula, opened below the tag row at the full panel width. Reports mistakes while typing.
 * Enter saves unless there is a mistake, Esc cancels, and a click outside saves the formula.
 */
function openFxEditor(box, k, initial, onCommit, onCancel) {
  const row = box.closest('.attr-row');
  host.querySelectorAll('.fx-editor').forEach((x) => x.remove());
  let done = false;
  const input = h('input', { class: 'fx-input', value: initial, 'data-key': 'fxe:' + k, spellcheck: false, placeholder: t('=sum(desc, [Hours])') });
  const msg = h('div', { class: 'fx-msg' });
  const check = () => {
    const v = input.value.trim();
    if (!v) { msg.className = 'fx-msg'; msg.textContent = t('Clear the field and confirm to remove the formula'); return true; }
    if (!/^[=＝]/.test(v)) { msg.className = 'fx-msg'; msg.textContent = t('Start with = for a formula. Other input is stored as a value.'); return true; }
    const r = checkFormula(v); // Check the syntax, node names, and tag names, as in the tag window and table
    msg.className = 'fx-msg ' + r.level;
    msg.textContent = r.level === 'ok' ? r.msg + t(' · Enter to confirm') : r.msg;
    return r.level !== 'bad';
  };
  const finish = (ok, force = false) => {
    if (done) return;
    if (ok && !force && !check()) { input.focus(); return; } // Enter: do not save with a mistake
    done = true;
    ed.remove(); box.classList.remove('fx-editing');
    if (ok) onCommit(input.value.trim()); else onCancel();
  };
  const ed = h('div', { class: 'fx-editor' },
    h('div', { class: 'fx-head' }, h('b', {}, t('Formula for {value1}', { value1: (systemLabel(k)) })), h('span', { class: 'muted' }, t('Enter to confirm · Esc to cancel'))),
    msg, input, // Put the check result above the input, because the suggestions cover the space below
    h('div', { class: 'fx-help' }, t('Examples: =sum(desc, [Hours]), =avg(children, [Progress]), =[Estimate] - [Actual], =[Hours@parent], =[Hours] / sum(all, [Hours]) * 100')));
  input.addEventListener('keydown', (e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
  input.addEventListener('input', check);
  input.addEventListener('blur', () => setTimeout(() => { if (!done && document.activeElement !== input) finish(true, true); }, 0));
  attachFormulaAssist(input, { status: false }); // The check result appears in this field instead
  box.classList.add('fx-editing');
  (row || box).after(ed);
  check();
  input.focus(); input.setSelectionRange(input.value.length, input.value.length);
}

/**
 * Attributes of the nodes: name, value, whether shown on the node, and remove. calc: results of formulas { tag:
 * number } (single node only).
 */
function attrRows(attrs, ids, calc = {}) {
  const keys = Object.keys(attrs).sort((a, b) => a.localeCompare(b, 'ja'));
  if (!keys.length) return h('p', { class: 'muted' }, t('None yet.'));
  return keys.map((k) => {
    const def = S.doc.schema.attrs[k] || {}, v = attrs[k], formula = isLiveFormula(v);
    const fErr = formula && calc[k] === undefined ? calcMap().errors?.get(ids[0])?.[k] || t('Cannot calculate this formula') : null;
    const on = tagFiltered(k);
    const d = attrDecision(S.doc, k, calc[k] ?? v, nodeCtx(ids[0]));
    const chip = labelChip({ text: tagText(k), prefix: k.includes('/') ? tagPrefix(k) : '', color: tagColor(k), on,
      colorTitle: t('Color of “{value1}” across the map', { value1: (systemLabel(k)) }), onColor: (c) => act('define_attr', { key: k, color: c }), onColorReset: def.color ? () => act('define_attr', { key: k, color: null }) : null,
      title: on ? t('Filtering by “{value1}”. Click to clear.', { value1: tagPath(k) }) : t('Click to filter nodes with “{value1}”{value2}', { value1: tagPath(k), value2: (k.includes('/') ? '' : t(' (includes nested tags)')) }),
      onToggle: () => { if (toggleTagFilter(k)) notify(t('Added “{value1}” to the filter. Click again to remove.', { value1: (systemLabel(k)) })); },
      removeTitle: t('Remove from this node'), onRemove: () => act('set_meta', { ids, attrs: { [k]: null } }) });
    return h('div', { class: 'attr-row' },
      h('div', { class: 'attr-tag-name' }, chip, tagSettingsButton(k)),
      // Value. A formula shows its result like a cell, and a click edits it. Select tags have a dot in the color of
      // the value on the left.
      cellInput(k, v, calc[k], fErr, ids),
      showCycle(k, def, !!d.display, d.rule?.id || null),
      whyLine(k, d));
  });
}

/** Button in the heading that opens the display rules of the whole map, which decide the chips shown on nodes. */
/**
 * Button in the heading that opens the tag definitions of the map (type, choices, color, display). A button at the
 * top returns to the node.
 */
function showTagDefinitions() {
  if (!S.ui.inspectorOpen) setUI({ inspectorOpen: true });
  mapPanel = 'defs';
  render();
}
const defsButton = () => h('button', { class: 'mini add', 'data-key': 'defs-open', title: t('Open the map’s tag and attribute definitions to set types, choices, colors, and visibility. Use ← Back to node to return.'), onclick: showTagDefinitions }, t('Definitions…'));
const rulesButton = () => h('button', { class: 'mini add', 'data-key': 'sr-open-node', title: t('Open display rules for tag and attribute chips across the map'), onclick: () => openShowRules() }, t('Display rules…'));
/**
 * Line below a tag row that says how it was decided, such as by rule 2. Click to open the display rules at that rule,
 * filtered by the tag.
 * Also says so if tags are turned off in the toolbar.
 */
function whyLine(k, d) {
  const rules = showRules(S.doc), i = d.rule ? rules.findIndex((r) => r.id === d.rule.id) : -1;
  const res = d.display ? t('Show') : t('Hide');
  const nodeText = (id) => oneLine(S.index.get(id)?.node.text || id, 16);
  const text = isIconKey(k) && d.display ? t('Icon tag: shown before the text')
    : d.by === 'tag-hide' ? t('Hidden by Always hide')
    : d.by === 'tag-show' ? t('Shown by Always show')
    : i >= 0 ? t('Rule {value1}: {value2}', { value1: (i + 1), value2: (res) })
    : t('No rule matched: {value1}', { value1: (res) });
  const off = displaySettings().tags === false ? t(' (Tags are currently off in the toolbar.)') : '';
  return h('button', { class: 'linklike attr-why' + (d.display ? ' show' : ' hide'), title: (i >= 0 ? t('Rule {value1}: {value2}\n', { value1: (i + 1), value2: (ruleSummary(rules[i], nodeText, S.locale)) }) : '') + t('Open display rules filtered to this tag'), onclick: () => openShowRules({ key: k, open: d.rule?.id || null }) }, '↳ ' + text + off);
}

// ---------- Branch: ancestors up to the root ----------
// One row per level from the root down to the parent, indented, with the branch color on the left. Clicking a row
// selects that node and centers it.
// The compact view shows three rows at a time, and the expanded view shows all ancestors from the root to the parent.
const CRUMB_PAGE = 3;
let crumbFor = null, crumbShift = 0; // Displayed node, and number of rows moved from the parent toward the root
let crumbExpanded = localStorage.getItem('crumbExpanded') === '1';
function crumbsField(id) {
  const chain = [];
  for (let x = S.index.get(id)?.parent; x; x = S.index.get(x.id)?.parent) chain.unshift(x); // From the root to the parent
  if (!chain.length) return null; // Root node
  if (crumbFor !== id) { crumbFor = id; crumbShift = 0; }
  const total = chain.length;
  const rowsBox = h('div', { class: 'crumb-rows', id: 'inspector-crumb-rows' });
  const up = h('button', { class: 'mini', onclick: () => { crumbShift += CRUMB_PAGE; draw(); } });
  const toggle = h('button', { class: 'mini', 'data-key': 'crumb-view', 'aria-controls': rowsBox.id, onclick: () => {
    crumbExpanded = !crumbExpanded;
    localStorage.setItem('crumbExpanded', crumbExpanded ? '1' : '0');
    draw();
  } });
  const box = h('div', { class: 'field crumbs' },
    h('span', { class: 'flabel note-head' }, t('Branch path ({value1} ancestors)', { value1: total }), h('span', { class: 'h3-btns' }, toggle, up)), rowsBox);
  const go = (x) => { select([x.id]); emit('cmd', { name: 'focus', id: x.id }); };
  const draw = () => {
    crumbShift = Math.max(0, Math.min(crumbShift, total - CRUMB_PAGE));
    const hiddenBelow = crumbExpanded ? 0 : crumbShift;
    const end = total - hiddenBelow;
    const start = crumbExpanded ? 0 : Math.max(0, end - CRUMB_PAGE);
    const paging = !crumbExpanded && total > CRUMB_PAGE;
    box.classList.toggle('expanded', crumbExpanded);
    setText(toggle, crumbExpanded ? t('Compact view') : t('Expanded view'));
    toggle.setAttribute('aria-expanded', String(crumbExpanded));
    up.hidden = !paging;
    up.disabled = start === 0;
    setAttr(up, 'title', start ? t('Show earlier ancestors ({value1} more)', { value1: start }) : t('Root node is visible'));
    setText(up, start ? `▲ ${start}` : '▲');
    const rows = chain.slice(start, end).map((x, i) => {
      const k = start + i; // Position from the root (0 = root)
      const indent = `min(${i * 12}px, 40%)`; // Leave room for the text in the right panel even in deep branches
      const label = crumbExpanded ? x.text : oneLine(x.text, 40);
      const button = h('button', { class: 'crumb-row', 'data-crumb-id': x.id,
        title: t('{value1}\n({value2}. Click to go to this node.)', { value1: (x.text), value2: (k === 0 ? t('Root node') : (total - k) + t(' levels up')) }), onclick: () => go(x) },
        h('span', { class: 'crumb-text' }, label?.trim() ? label : t('(no text)')));
      const entry = h('div', { class: 'crumb-entry', style: { marginLeft: indent, width: `calc(100% - ${indent})`, '--bc': branchColor(x) } }, button);
      if (crumbExpanded) clipScroll(button, { verticalOutside: true });
      return entry;
    });
    for (const button of rowsBox.querySelectorAll('.crumb-row.cs-clip')) unclipScroll(button);
    rowsBox.replaceChildren(...rows,
      // If ancestors in between are hidden, do not make this node look like a direct child
      h('div', { class: 'crumb-here', style: { paddingLeft: `min(${rows.length * 12 - 6}px, 40%)` } },
        hiddenBelow ? t('⋮ {value1} closer ancestors (show with ▼)', { value1: hiddenBelow }) : t('└ This node'),
        paging ? h('button', { class: 'mini', disabled: hiddenBelow === 0, title: hiddenBelow ? t('Show closer ancestors ({value1} more)', { value1: hiddenBelow }) : t('Direct parent is visible'), onclick: () => { crumbShift -= CRUMB_PAGE; draw(); } }, '▼', hiddenBelow ? ' ' + hiddenBelow : '') : null));
  };
  draw();
  return box;
}
/** Plugin sections (registerInspectorSection). Those with before: 'groups' come before the groups, others after. */
function pluginSections(n, before) {
  return inspectorSections.filter((s) => (s.before || null) === before).map((s) => { const box = h('div', { class: 'plugin-section' }); try { s.render(n, box); } catch (err) { box.textContent = t('Error: ') + err.message; } return [h('h3', {}, s.title), box]; });
}
function renderSingle(n) {
  const m = n.meta, sys = m.system, id = n.id;
  const info = S.index.get(id);
  const upd = (args) => act('update_node', { id, ...args });
  // Text and notes: if they changed elsewhere while writing, ask instead of overwriting (app/conflict.js). If saving
  // fails, the field returns to the current contents (your text stays in the window)
  const map = S.ui.map, began = { text: n.text || '', note: n.note || '' };
  const saveText = async (field, el) => {
    const value = el.value, original = began[field];
    began[field] = el.defaultValue = value; // defaultValue: what has been saved (shows whether there is unsaved text)
    const patch = field === 'note' ? noteSavePatch(id, original, value) : null;
    if (await saveField({ map, id, field, value, original, patch })) return;
    el.value = el.defaultValue = began[field] = S.index.get(id)?.node[field] || '';
  };
  const meta = (args) => act('set_meta', { id, ...args });
  const groups = S.doc.groups || [];
  const mine = groups.filter((g) => g.nodeIds.includes(id));
  const vec = nodeVector(n);
  const noteInput = h('textarea', { rows: 3, 'data-key': 'note', 'data-node': id, placeholder: t('Add details or context'),
    oninput: () => { noteCopy.disabled = !noteInput.value.trim(); }, onchange: () => saveText('note', noteInput) }, n.note || '');
  const noteCopy = h('button', { class: 'mini', 'data-key': 'note-copy', 'aria-label': t('Copy note'), title: t('Copy the note to the clipboard'),
    disabled: !noteInput.value.trim(), onpointerdown: (e) => e.preventDefault(), onclick: () => copyText(noteInput.value, t('Note')) }, t('⧉ Copy'));
  return [
    h('h3', {}, t('Node')),
    crumbsField(id), // Branch: ancestors up to the root, three rows at a time, click to go there
    h('div', { class: 'field' },
      h('span', { class: 'flabel note-head' }, t('Text'),
        h('span', { class: 'h3-btns' },
          h('button', { class: 'mini', 'data-key': 'text-copy', title: t('Copy text to the clipboard (Alt+C)'), onclick: () => copyNodeText() }, t('⧉ Copy')),
          h('button', { class: 'mini pin-btn' + (n.textPinned ? ' on' : ''), 'data-key': 'text-pin',
            title: n.textPinned ? t('Unpin full text and collapse long text again') : t('Pin to keep full text visible on the map. The layout adjusts to fit.'),
            onclick: () => toggleTextPins([n]) }, n.textPinned ? t('📌 Full text pinned (unpin)') : t('📌 Pin full text')))),
      h('textarea', { rows: 2, 'data-key': 'text', 'data-node': id, onchange: (e) => saveText('text', e.target) }, n.text)),
    h('div', { class: 'field' },
      h('span', { class: 'flabel note-head' }, t('Note'),
        h('span', { class: 'h3-btns' }, noteCopy,
          h('button', { class: 'mini pin-btn' + (n.notePinned ? ' on' : ''), 'data-key': 'note-pin', disabled: !n.notePinned && !(n.note || '').trim(),
            title: n.notePinned ? t('Unpin the note to hide it on the map') : t('After adding a note, pin it to show it on the map. The layout adjusts to fit.'),
            onclick: () => toggleNotePins([n]) }, n.notePinned ? t('📌 Pinned (unpin)') : t('📌 Pin')))),
      noteInput),
    // Link: a URL or the path of a local file or folder. Pasted quotes are removed. 📂 chooses a local file or
    // folder.
    // For an image link, buttons show it in a large view or pin it on the node, like a note.
    h('div', { class: 'field' }, h('span', { class: 'flabel note-head' }, t('Link'),
        n.link && linkIsImage(n.link) ? h('span', { class: 'h3-btns' },
          h('button', { class: 'mini', 'data-key': 'img-view', title: t('Enlarge the image. Scroll to zoom, or press Esc to close.'), onclick: () => openImageViewer(n.link, { title: n.text }) }, t('🖼 Enlarge')),
          h('button', { class: 'mini pin-btn' + (n.linkPinned ? ' on' : ''), 'data-key': 'img-pin',
            title: n.linkPinned ? t('Unpin the image to hide it on the map') : t('Pin to show the image below the node text. The layout adjusts to fit. Change its size in the Display tab.'),
            onclick: () => toggleImagePins([n]) }, n.linkPinned ? t('📌 Image pinned (unpin)') : t('📌 Pin image'))) : service('markdownLink')?.controls(n)),
      h('div', { class: 'link-row' },
        h('input', { type: 'text', value: n.link || '', 'data-key': 'link', placeholder: t('https://… or a local file path'), onchange: (e) => { const v = cleanLink(e.target.value); e.target.value = v; upd({ link: v }); } }),
        h('button', { class: 'mini link-pick', 'data-key': 'link-pick', title: t('Link to a local file or folder. Click the link to open it in the default app.'),
          onclick: async () => { const r = await openFileDialog({ title: t('Choose a file or folder to link'), ok: t('Link'), start: n.link && isLocalLink(n.link) ? cleanLink(n.link).replace(/[\\/][^\\/]*$/, '') : null }); if (r?.length) upd({ link: r[0].path }); } }, '📂'))),
    h('div', { class: 'row' },
      field(t('Color'), h('div', { class: 'swatches' }, PALETTE.concat(['#334155']).map((c) => h('button', { class: 'swatch' + (n.style.color === c ? ' on' : ''), style: { background: c }, title: c, onclick: () => upd({ style: { color: c } }) })), h('button', { class: 'swatch none', title: t('Clear custom color'), onclick: () => upd({ style: { color: null } }) }, '×'))),
    ),
    h('div', { class: 'field' }, h('span', { class: 'flabel' }, t('Order and hierarchy')),
      h('div', { class: 'reorder' },
        info.parent ? REORDER.map(([w, sym, label, key]) => { const why = reorderBlocked(w, n); return h('button', { class: 'mini', 'data-key': 'ro:' + w, disabled: !!why, title: why ? `${label} (${why})` : `${label} (${key})`, onclick: () => reorder(w) }, sym); }) : h('span', { class: 'muted' }, t('Root node')),
        n.children.length > 1 ? h('select', { class: 'narrow', title: t('Sort all children. Press Ctrl+Z to undo.'), onchange: (e) => { const v = e.target.value; e.target.value = ''; if (v) { const [by, dir] = v.split(':'); sortChildren(by, dir); } } }, h('option', { value: '' }, t('Sort children…')), CHILD_SORTS.map(([v, l]) => h('option', { value: v }, l))) : null)),
    info.depth === 1 ? field(t('Branch side'), h('select', { 'data-key': 'side', onchange: (e) => upd({ side: e.target.value }) }, [['', t('Automatic')], ['right', t('Right')], ['left', t('Left')]].map(([v, l]) => h('option', { value: v, selected: (n.side || '') === v }, l)))) : null,

    condBar(),
    h('h3', {}, t('Tags and attributes'), h('span', { class: 'h3-btns' }, defsButton(), rulesButton(), h('button', { class: 'mini add', 'data-key': 'tag-add', title: t('Add tags, attributes, or icons (#)'), onclick: (e) => openTagPicker(e.currentTarget) }, t('+ # Add')))),
    attrRows(m.attrs, [id], calcMap().get(id) || {}),
    h('h3', {}, t('System tags'), h('span', { class: 'muted small' }, t(' (automatic, read-only)'))),
    sysRows(n),


    pluginSections(n, 'groups'), // Plugin sections shown before the groups, such as comments to AI
    h('h3', {}, t('Groups'), h('span', { class: 'h3-btns' }, mine.length ? groupRenameToggle() : null, h('button', { class: 'mini add', 'data-key': 'grp-add', title: t('Add to, remove from, create, or rename groups'), onclick: (e) => openGroupPicker(e.currentTarget) }, t('+ ◎ Add')))),
    h('div', { class: 'tag-editor' },
      mine.map((g) => { const on = groupFiltered(g.id); return labelChip({ text: g.name, color: g.color || GROUP_COLOR, on,
        colorTitle: t('Color of group “{value1}”', { value1: (g.name) }), onColor: (c) => act('update_group', { id: g.id, color: c }),
        title: on ? t('Filtering by “{value1}”. Click to clear.', { value1: (g.name) }) : t('Click to filter nodes in “{value1}”', { value1: (g.name) }),
        onToggle: () => { toggleGroupFilter(g.id); if (!on) notify(t('Filtered by group “{value1}”. Click again to clear.', { value1: (g.name) })); },
        removeTitle: t('Remove from group'), onRemove: () => act('update_group', { id: g.id, removeNodeIds: [id] }),
        rename: renamingGroups ? { value: g.name, placeholder: t('Group name'), onSave: (name, map) => act('update_group', { map, id: g.id, name }) } : null }); }),
      !mine.length ? h('span', { class: 'muted' }, t('None yet.')) : null,
    ),

    pluginSections(n, null), // Other plugin sections

    h('details', { class: 'sys', open: localStorage.getItem('sysOpen') === '1', ontoggle: (e) => localStorage.setItem('sysOpen', e.target.open ? '1' : '0') },
      h('summary', {}, t('History and system details')),
      h('dl', {},
        h('dt', {}, 'ID'), h('dd', {}, h('code', { class: 'id', title: t('Click to copy'), onclick: () => { navigator.clipboard?.writeText(id); notify(t('Copied ID')); } }, id)),
        h('dt', {}, t('Created')), h('dd', {}, `${fmtDate(sys.createdAt)}　${actorLabel(sys.createdBy)}`),
        h('dt', {}, t('Updated')), h('dd', {}, `${fmtDate(sys.updatedAt)}　${actorLabel(sys.updatedBy)}`),
        h('dt', {}, t('Revision')), h('dd', {}, String(sys.revision)),
        h('dt', {}, t('Vector')), h('dd', {}, t('{value1} / {value2} dimensions ', { value1: (m.vector ? t('AI-provided') : t('Calculated automatically')), value2: (vec.values.length) })),
      ),
      h('div', { id: 'similar' }),
      h('div', { class: 'hist-head' },
        h('div', { class: 'flabel' }, t('Change history')),
        h('button', { class: 'mini', title: t('See what changed compared with past versions saved automatically in Git'), onclick: () => loadChanges(id) }, changesView?.id === id ? t('↻ Compare again') : t('Compare with previous version')),
        changesView?.id === id ? h('button', { class: 'mini', onclick: () => { changesView = null; render(); } }, t('Close')) : null, // ui-rule-ok: collapses the list of changes in the panel (not a window)
      ),
      renderChanges(id),
      h('ul', { class: 'history' }, (sys.history || []).slice().reverse().map((x) => h('li', {}, `${fmtDate(x.at)}　${actorLabel(x.by)}　${x.change}`))),
    ),
  ];
}

function renderMulti(nodes) {
  const ids = nodes.map((n) => n.id);
  const common = {};
  for (const [k, v] of Object.entries(nodes[0].meta.attrs)) if (nodes.every((n) => JSON.stringify(n.meta.attrs[k]) === JSON.stringify(v))) common[k] = v;
  return [
    h('h3', {}, t('Selected nodes: {value1}', { value1: (nodes.length) })),
    h('ul', { class: 'history' }, nodes.slice(0, 8).map((n) => h('li', {}, oneLine(n.text, 30))), nodes.length > 8 ? h('li', {}, '…') : null),
    h('div', { class: 'btns' },
      h('button', { 'data-key': 'tag-add', onclick: (e) => openTagPicker(e.currentTarget) }, t('+ # Tags and icons')),
      ...barItemsFor('multi'), // Plugin buttons, such as the one that adds a comment to AI
      h('button', { 'data-key': 'grp-add', title: t('Add or remove selected nodes, or create a group'), onclick: (e) => openGroupPicker(e.currentTarget) }, t('+ ◎ Groups')),
      h('button', { 'data-key': 'sel-filter', title: t('View tag counts and filter the selected nodes and their descendants. You can also press /.'),
        onclick: (e) => { const a = e.currentTarget; setTimeout(() => openBranchFilter(a), 0); } }, t('▽ Filter selection ({value1})', { value1: (nodes.length) })),
      h('button', { 'data-key': 'note-pin', title: t('Pin notes on the selected nodes. If all notes are pinned, unpin them.'),
        onclick: () => toggleNotePins(nodes) },
        nodes.some((n) => (n.note || '').trim() !== '') && nodes.filter((n) => (n.note || '').trim() !== '').every((n) => n.notePinned) ? t('📌 Unpin notes') : t('📌 Pin notes')),
      h('button', { 'data-key': 'text-pin', title: t('Pin full text for the selection. If all nodes are already pinned, unpin them.'), onclick: () => toggleTextPins(nodes) },
        nodes.every((n) => n.textPinned) ? t('📌 Unpin full text') : t('📌 Pin full text')),
      (() => { const withImg = nodes.filter((n) => n.link && linkIsImage(n.link)); return withImg.length ? h('button', { 'data-key': 'img-pin', title: t('Pin linked images for the selection. If all are pinned, unpin them.'), onclick: () => toggleImagePins(withImg) },
        withImg.every((n) => n.linkPinned) ? t('📌 Unpin images ({value1})', { value1: (withImg.length) }) : t('📌 Pin images ({value1})', { value1: (withImg.length) })) : null; })(),
      h('button', { 'data-key': 'text-copy', title: t('Copy text from the selection, separated by blank lines (Alt+C)'), onclick: () => copyNodeText() }, t('⧉ Copy text')),
      h('button', { 'data-key': 'note-copy', title: t('Copy notes from the selection, separated by blank lines (Alt+Shift+C)'),
        disabled: !nodes.some((n) => (n.note || '').trim()), onclick: copyNodeNotes }, t('⧉ Copy notes'))),
    h('h3', {}, t('Common tags and attributes'), h('span', { class: 'h3-btns' }, defsButton(), rulesButton())),
    attrRows(common, ids),
    field(t('Color'), h('div', { class: 'swatches' }, PALETTE.map((c) => h('button', { class: 'swatch', style: { background: c }, onclick: () => act('batch', { ops: ids.map((id) => ({ tool: 'update_node', args: { id, style: { color: c } } })) }) })))),
    h('h3', {}, t('Group nodes')),
    h('div', { class: 'btns' },
      h('button', { onclick: () => groupSelection('boundary') }, t('Draw a boundary')),
      h('button', { onclick: () => groupSelection('summary') }, t('Add a summary')),
      h('button', { onclick: () => groupSelection('set') }, t('Create a set')),
    ),
    nodes.length === 2 ? h('div', { class: 'btns' }, h('button', { title: t('Draw a dashed arrow from the first selected node to the second. You can then add a label.'), onclick: async () => { const r = await act('add_relation', { from: ids[0], to: ids[1] }); if (r) requestEdit('relation', r.id); } }, t('Connect the two nodes'))) : null,
    h('div', { class: 'btns' }, h('button', { title: t('Ask AI to check (Ctrl+Shift+K). Sends “Check this” with the parents, siblings, and children after 3 seconds. Move the mouse or press a key to cancel.'), onclick: askAICheck }, t('Ask AI to check')), h('button', { title: t('Adds references to the selected nodes to the AI prompt. You write the rest of the request.'), onclick: sendSelectionToAI }, t('📎 Insert a reference in the AI prompt')), h('button', { class: 'danger', onclick: deleteSelected }, t('Delete'))),
  ];
}

/**
 * State of the filters set by clicking chips, and the all/any switch.
 * Always the same height, even without conditions, so that the chips below do not move.
 */
function condBar() {
  const f = S.ui.filter, n = chipCondCount(f);
  return h('div', { class: 'cond-bar' + (n ? '' : ' idle'), title: n ? t('Filtering by: ') + filterLabel(f) : t('Click a chip to add it to the filter') },
    h('div', { class: 'cond-line' }, h('span', { class: 'cond-label' }, n ? t('Active conditions: {value1}', { value1: (n) }) : t('No filter')), condModeSwitch(f)),
    h('div', { class: 'cond-line' }, h('span', { class: 'cond-sub' }, t('Show')), filterModeSwitch(f)),
    h('div', { class: 'cond-line' }, h('span', { class: 'cond-sub', title: t('Outline matching nodes in color. This works with any display mode.') }, t('Highlight')), highlightSwitch(f)));
}

// ---------- System tags: automatic, from position and state, read-only ----------
/**
 * System tags of the selected node, in the same three columns as ordinary tags (chip, value, display).
 * Clicking a chip filters by the same value, and clicking again clears it. Values are automatic and read-only.
 * The display button tells whether it is shown on the node, as decided by the rules. Click it to open that rule.
 */
function sysRows(n) {
  const a = S.sys?.get(n.id) || {}, ctx = nodeCtx(n.id);
  return h('div', { class: 'sys-rows' }, SYSTEM_TAGS.filter((k) => a[k] !== undefined).map((k) => {
    // Value for the filter (for children, the children of this node). null cannot filter.
    const d = attrDecision(S.doc, k, a[k], ctx), v = sysFilterValue(n, k, a[k]), on = v != null && valueFiltered(k, v);
    const what = sysFilterWhat(k, v);
    return h('div', { class: 'attr-row' },
      h('button', { class: 'tag chip lchip tag-sys' + (on ? ' on' : ''), disabled: v == null, style: S.doc.schema.attrs[k]?.color ? { '--tc': S.doc.schema.attrs[k].color } : null,
        title: `${systemDescription(k)}\n` + (v == null ? t(' (no nodes to filter)') : t('Click to filter by {value1}{value2}', { value1: (what), value2: (on ? t(' (active filter, click again to clear)') : '') })),
        onclick: () => { if (toggleValueFilter(k, v)) notify(t('Filtered by {value1}. Click again to clear.', { value1: (what) })); } },
        h('i', { class: 'cdot sys-dot' }), h('span', { class: 'lname' }, systemLabel(k))),
      h('span', { class: 'sys-val', title: (Array.isArray(a[k]) ? a[k].map((x) => systemValue(k, x)).join(', ') : tagValueText(k, a[k])) + t(' (automatically generated, read-only)') }, tagValueText(k, a[k])),
      h('button', { class: 'mini eye' + (d.display ? ' on' : ''), title: (d.display ? t('Shown on nodes') : t('Hidden on nodes')) + t(' (set by display rules, click to open)'), onclick: () => openShowRules({ key: k, open: d.rule?.id || null }) }, d.display ? t('Show') : t('Hide')));
  }));
}
/** System tags below the tag definitions of the map: description, and how they are decided on nodes. */
function sysDefRows(ruleOptions) {
  return [
    h('div', { class: 'def-row header' }, h('div', { class: 'def-head' }, h('b', {}, t('System tags')), h('span', { class: 'muted small' }, t('System tags follow the node’s position and state. Use display rules to control visibility.')))),
    SYSTEM_TAGS.map((k) => h('div', { class: 'def-row def-sys' },
      h('div', { class: 'def-head' }, h('i', { class: 'dot', style: { background: '#94a3b8' } }), h('b', {}, systemLabel(k)), tagRuleDecisionButton(k, ruleOptions)),
      h('div', { class: 'muted small sys-desc' }, systemDescription(k)))),
  ];
}

// ---------- Display rules for chips on nodes ----------
/** Summary of the display rules in the map section. They apply to the whole map and are edited in their own window. */
function showRulesCard() {
  const rules = showRules(S.doc).filter((r) => !r.off);
  const nodeText = (id) => oneLine(S.index.get(id)?.node.text || id, 16);
  return h('div', { class: 'sr-mini' },
    h('div', { class: 'list-row' }, h('b', { class: 'grow' }, t('Tag chip display rules')),
      h('button', { class: 'mini add', 'data-key': 'sr-open', title: t('Set conditions for showing tags and attributes on nodes across the map'), onclick: () => openShowRules() }, t('Edit rules… ({value1})', { value1: (rules.length) }))),
    h('ol', { class: 'sr-mini-list' }, rules.slice(0, 4).map((r) => h('li', { class: r.show === false ? 'hide' : '' }, ruleSummary(r, nodeText, S.locale))),
      rules.length > 4 ? h('li', { class: 'muted' }, t('{value1} more', { value1: (rules.length - 4) })) : null),
    h('div', { class: 'muted small' }, t('The first matching rule applies. Default when no rule matches: {value1}. A tag’s Always show or Always hide setting takes precedence.', { value1: (showFallback(S.doc) === 'show' ? t('Show') : t('Hide')) })));
}

/** Color of each choice, used for the value part of chips on nodes. Click to choose, right-click to remove. */
function optionColorRow(k, def) {
  const opts = def.options || [];
  if (!opts.length) return null;
  const oc = def.optionColors || {};
  return h('div', { class: 'opt-colors' }, opts.map((o) => {
    const c = oc[o];
    const set = (v) => act('define_attr', { key: k, optionColors: { [o]: v } });
    const btn = colorButton({ cls: 'opt-color' + (c ? ' set' : ''), color: c || def.color || TAG_COLOR, title: t('Color when “{value1}” is “{value2}”', { value1: (systemLabel(k)), value2: (o) }),
      onPick: set, onReset: c ? () => set(null) : null, content: [h('i'), o] });
    if (c) btn.style.setProperty('--vc', c); else btn.style.removeProperty('--sw');
    btn.oncontextmenu = (e) => { if (!c) return; e.preventDefault(); set(null); };
    return btn;
  }));
}

function renderMap() {
  const defs = S.doc.schema.attrs;
  const keys = allAttrKeys();
  // Also list names that exist only as an intermediate level, such as "Plan" when only "Plan/Due" exists, as headings
  const rows = [];
  const seen = new Set();
  for (const [k, count] of keys) {
    const parts = k.split('/');
    for (let i = 1; i < parts.length; i++) { const p = parts.slice(0, i).join('/'); if (!seen.has(p) && !keys.some(([x]) => x === p)) { seen.add(p); rows.push({ key: p, header: true }); } }
    seen.add(k); rows.push({ key: k, count });
  }
  const setDef = (key, patch) => act('define_attr', { key, ...patch });
  // Comments on a tag are requests about all nodes that have it. They are sent together with node comments.
  const tparts = (k) => targetActionParts({ kind: 'attr', id: k }); // Plugin additions to the row, such as 💬 for comments to AI
  const tbelow = (k, parts) => (parts.below.length ? h('div', { style: { marginLeft: attrDepth(k) * 14 + 'px' } }, parts.below) : null);
  const ruleOptions = { context: tagRuleDecisionContext() };
  // If the definitions were opened with a node selected, put a button for returning at the top
  const back = mapPanel && selectedNodes().length ? h('div', { class: 'insp-back' }, h('button', { class: 'mini add', 'data-key': 'defs-back', title: t('Return to the selected node details'), onclick: () => { mapPanel = false; render(); } }, t('← Back to node'))) : null;
  return [
    back,
    h('h3', {}, t('Map')),
    field(t('Title'), h('input', { value: S.doc.title, 'data-key': 'title', onchange: (e) => act('set_title', { title: e.target.value }) })),
    h('p', { class: 'muted' }, t('Nodes {nodes} / Groups {groups} / Relations {relations}', { nodes: S.index.size, groups: S.doc.groups.length, relations: S.doc.relations.length })),
    h('p', { class: 'muted' }, t('Select a node to see its details here.')),
    showRulesCard(),
    h('h3', { 'data-key': 'defs-head' }, t('Tag and attribute definitions')),
    h('p', { class: 'muted' }, t('Tags can have values, including numeric weights. Use a slash in a tag name to create a hierarchy. Use 💬 to send AI a request about all nodes with that tag.')),
    rows.length ? null : h('p', { class: 'muted' }, t('Select a node and press Ctrl+Shift+3 to add a tag.')),
    rows.map(({ key: k, header, count }) => {
      const def = defs[k] || {};
      const head = h('div', { class: 'def-head', style: { paddingLeft: attrDepth(k) * 14 + 'px' } },
        header ? h('i', { class: 'dot', style: { background: def.color || 'transparent' } }) : tagColorDot(k), tagName(k, h('b', {}, tagText(k))), header ? null : h('span', { class: 'muted' }, t('Count: {value1}', { value1: (count) })),
        header ? null : tagRuleDecisionButton(k, ruleOptions));
      const tp = tparts(k);
      if (header) { head.append(h('span', { class: 'grow' }), ...tp.buttons); return h('div', { class: 'def-row header' }, head, tbelow(k, tp)); }
      return h('div', { class: 'def-row' }, head,
        h('div', { class: 'def-ctrl', style: { paddingLeft: attrDepth(k) * 14 + 'px' } },
          tagTypeSelect(def.type, { title: t('Value type'), 'data-key': 'dt:' + k, onchange: (e) => { const type = e.target.value; if (type === 'select' && !(def.options || []).length) focusNext = 'do:' + k; setDef(k, { type: type === 'auto' ? null : type }); } }),
          tagDisplaySelect(def.show, { 'data-key': 'ds:' + k, onchange: (e) => setDef(k, { show: tagDisplayValue(e.target.value) }) }),
          isNumberType(def.type) ? h('input', { class: 'dstep', 'data-key': 'dp:' + k, title: t('Increment for the wheel and ↑↓. Leave blank to choose automatically.'), placeholder: t('Step'), value: def.step ?? '', onchange: (e) => { const v = e.target.value.trim(); setDef(k, { step: v === '' || !(Number(v) > 0) ? null : Number(v) }); } }) : null,
          tagSettingsButton(k),
          ...tp.buttons,
          h('button', { class: 'mini', title: t('Remove from all nodes and delete'), onclick: async () => {
            const map = S.ui.map;
            if (await askConfirm(t('Delete tag'), t('Delete “{value1}”{value2}? Press Ctrl+Z to undo.', { value1: tagPath(k), value2: (count ? t(' from {value1} nodes', { value1: (count) }) : '') }), t('Delete'))) act('remove_attr', { map, key: k });
          } }, '×')),
        tbelow(k, tp),
        def.type === 'select' ? h('div', { class: 'def-opts', style: { paddingLeft: attrDepth(k) * 14 + 'px' } },
          h('input', { 'data-key': 'do:' + k, title: t('Separate choices with commas. Press Enter or click outside to save.'), placeholder: t('Enter choices, for example To do, In progress, Done'), value: (def.options || []).join(', '), onchange: (e) => { const o = splitAttrOptions(e.target.value); setDef(k, { options: o.length ? o : null }); }, onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) e.target.blur(); } }),
          optionColorRow(k, def)) : null);
    }),
    sysDefRows(ruleOptions),
    h('div', { class: 'row tight' },
      h('input', { id: 'new-skey', placeholder: t('New name, for example Plan/Due date'), 'data-key': 'new-skey' }),
      tagTypeSelect('auto', { id: 'new-stype', class: 'narrow', 'data-key': 'new-stype' }),
      h('button', { onclick: async () => { const el = host.querySelector('#new-skey'); const k = el.value.trim(); const type = host.querySelector('#new-stype').value; if (!k) return; if (type === 'select') focusNext = 'do:' + k; const r = await act('define_attr', { key: k, type: type === 'auto' ? null : type }); if (r !== null) el.value = ''; } }, t('Add')),
    ),
  ];
}

/**
 * Whether the text or note of the same node is being written (redrawing would erase it, so wait until the field loses
 * focus; differences are handled when saving)
 */
function writing() {
  const el = document.activeElement;
  return host.contains(el) && el.matches('textarea[data-node]') && el.value !== el.defaultValue && el.dataset.node === firstOnly()?.id;
}
const afterWriting = () => setTimeout(render, 0);
const firstOnly = () => { const l = selectedNodes(); return l.length === 1 ? l[0] : null; };
function render() {
  if (!host || !S.doc) return;
  // Do not redraw while typing in an input in place, such as a tag name. Saving it redraws the panel.
  if (host.contains(document.activeElement) && (document.activeElement.classList.contains('inline-edit') || document.activeElement.classList.contains('fx-input'))) return; // Also while writing a formula
  if (writing()) { document.activeElement.addEventListener('blur', afterWriting, { once: true }); return; }
  const active = focusNext || (host.contains(document.activeElement) ? document.activeElement.dataset.key : null);
  focusNext = null;
  const nodes = selectedNodes();
  const top = host.scrollTop;
  const crumbScrollTargets = '.crumbs .crumb-row.cs-clip';
  const crumbScroll = new Map();
  const keepCrumbScroll = nodes.length === 1 && nodes[0].id === crumbFor;
  for (const el of host.querySelectorAll(crumbScrollTargets)) {
    if (keepCrumbScroll && el.scrollTop) crumbScroll.set(el.dataset.crumbId, el.scrollTop);
    unclipScroll(el);
  }
  const end = perfStart('inspector');
  const jump = mapPanel === 'defs'; // Right after opening the definitions, scroll to their heading
  if (jump) mapPanel = true;
  host.replaceChildren(h('div', { class: 'inspector' }, mapPanel && nodes.length ? perfTimeMap(renderMap) : nodes.length === 1 ? renderSingle(nodes[0]) : nodes.length > 1 ? renderMulti(nodes) : perfTimeMap(renderMap)));
  end();
  if (crumbScroll.size) {
    for (const el of host.querySelectorAll(crumbScrollTargets)) {
      const offset = crumbScroll.get(el.dataset.crumbId);
      if (offset) el.scrollTop = offset;
    }
  }
  if (jump) { const hd = host.querySelector('[data-key="defs-head"]'); host.scrollTop = hd ? Math.max(0, hd.getBoundingClientRect().top - host.getBoundingClientRect().top - 40) : 0; } // 40: height of the button that stays at the top
  if (active) host.querySelector(`[data-key="${CSS.escape(active)}"]`)?.focus();
}

export function mountInspector(el) {
  host = el;
  on('doc', render);
  on('registry', render);
  on('ui', (p) => { if (p && ('selection' in p || 'map' in p)) mapPanel = false; if (!p || 'selection' in p || 'map' in p || 'filter' in p || 'language' in p) render(); });
  on('tagDefinitions', showTagDefinitions);
  render();
}


/** Name of a tag. Click to add or remove it from the map filter. Colors are inverted while filtering. */
/**
 * Chip shared by tags and groups: color dot, name, and ×. Clicking the name adds or removes it from the map filter,
 * and × removes the tag or group.
 * The border and text stand out while filtering.
 */
function labelChip({ text, prefix = '', color, on, title, onToggle, removeTitle, onRemove, colorTitle = t('Change color'), onColor, onColorReset, rename = null }) {
  // rename = { value, placeholder, onSave }: in rename mode, clicking the name turns it into an input
  const nameClick = rename
    ? (e) => { const map = S.ui.map; editInPlace(e.currentTarget, { value: rename.value, placeholder: rename.placeholder, allowEmpty: false, onSave: (v) => rename.onSave(v, map) }); }
    : onToggle;
  return h('span', { class: 'tag chip lchip' + (on ? ' on' : '') + (rename ? ' renaming' : ''), style: { '--tc': color } },
    // Click ● to change the color: of the tag for the whole map, or of the group
    h('button', { class: 'cdot', style: { background: color }, title: colorTitle + t(' (click)'), onclick: (e) => { e.stopPropagation(); openColorPicker(e.currentTarget, { color, title: colorTitle, onPick: onColor, onReset: onColorReset }); } }),
    h('span', { class: 'flt', role: 'button', title: rename ? t('Click to rename. Press Enter to save or Esc to cancel.') : title, onclick: nameClick }, prefix ? h('span', { class: 'muted' }, prefix) : null, h('span', { class: 'lname' }, text)),
    h('button', { class: 'cx', title: removeTitle, onclick: onRemove }, '×'));
}

// The button in the groups heading switches to renaming.
let renamingGroups = false;
const groupRenameToggle = () => h('button', { class: 'mini add rename-toggle' + (renamingGroups ? ' on' : ''), 'data-key': 'rn-groups',
  title: renamingGroups ? t('Finish renaming. Clicking names will filter again.') : t('Turn on editing and click a group name to rename it'),
  onclick: () => { renamingGroups = !renamingGroups; render(); } }, renamingGroups ? t('✓ Done') : t('Rename'));

function tagName(k, el) {
  const on = tagFiltered(k);
  el.classList.add('flt');
  if (on) el.classList.add('on');
  el.setAttribute('role', 'button');
  el.title = on ? t('Filtering by “{value1}”. Click to clear.', { value1: tagPath(k) }) : t('Click to filter nodes with “{value1}”{value2}', { value1: tagPath(k), value2: (k.includes('/') ? '' : t(' (includes nested tags)')) });
  el.onclick = (e) => { e.preventDefault(); if (toggleTagFilter(k)) notify(t('Added “{value1}” to the filter. Click again to remove.', { value1: (systemLabel(k)) })); };
  return el;
}
