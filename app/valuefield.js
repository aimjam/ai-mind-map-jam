// Input for the value of an attribute (tag), shared by the metadata panel, tag window, and table, so that every place
// offers the field for its type:
// - select: a list. Without defined choices, it offers the values used in this map.
// - boolean: a check box.
// - date: a date field.
// - others (text, numbers): a text field. For numbers, the wheel, ↑↓, and ＋− change the value, and changes are saved
// together after a pause.
import { S, h, notify, valuesOf, longTextByPlugin, pluginChoicesFor, keyHints, editorAssists, pluginErrors, service, systemLabel, tagValueText } from '/app/core.js';
import { attrValueText, parseAttrValue } from '/shared/model.js';
import { numField, debounced } from '/app/numfield.js';
import { openDialog } from '/app/dialog.js';
import { awayConfirmationPending, confirmAction, trackWindowDraft } from '/app/window.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

/** Whether the value is long text: the type is long text, or the value has line breaks. */
export const isLongText = (key, value, def = S.doc?.schema?.attrs?.[key] || {}) => def.type === 'longtext' || (typeof value === 'string' && value.includes('\n')) || longTextByPlugin(key);
/** First line and number of lines of long text, for fields, chips, and tables. */
export const longTextPreview = (value) => { const s = typeof value === 'string' ? value : attrValueText(value); const lines = s.split('\n'); return { first: lines[0], lines: lines.length }; };
/**
 * Window for long text. Ctrl+Enter, the save button, and Esc save. Cancel, and discarding after an outside click, do
 * not.
 * onSave(text): called only if the text changed. Trailing spaces are removed.
 * ai: { nodeId, key } (tag value of a node) or { kind: 'ref', id, label } (file on the references tab) enables plugin
 * panels
 * (editorAssists in app/core.js, such as comments to AI with Alt+C). openAi: true opens the first panel at once.
 */
export function openLongTextEditor({ title, value = '', onSave, placeholder = '', note = '', ai = null, openAi = false }) {
  let cancelled = false;
  const ta = h('textarea', { class: 'longtext-edit', rows: 16, placeholder, spellcheck: 'false' });
  ta.value = value;
  const saveNow = () => { const v = ta.value.replace(/\s+$/, ''); if (v !== value.replace(/\s+$/, '')) { onSave(v); value = v; } }; // Save unfinished text, so that plugin panels can use the current value
  // Plugin panels. Their errors stay contained.
  const assists = [];
  if (ai) for (const a of editorAssists) {
    try { const r = a.render({ ...ai, nodeId: ai.nodeId, key: ai.key, saveNow, close: () => dlg?.close() }); if (r) assists.push({ ...r, keys: a.keys, label: a.label }); } catch (err) { pluginErrors.report(a.plugin, err); }
  }
  const dlg = openDialog({
    title, cls: 'longtext-modal', note,
    hasDraft: () => ta.value !== value.replace(/\r\n?/g, '\n'),
    content: h('div', {}, ta,
      keyHints([['Esc', localized('Save and close')], ...assists.filter((a) => a.keys).map((a) => ['Alt+' + a.keys.toUpperCase(), a.label || ''])]),
      h('div', { class: 'btns' },
      assists.map((a) => a.button),
      h('span', { class: 'muted small longtext-count' }),
      h('button', { onclick: () => { cancelled = true; dlg.close(); } }, localized('Cancel')),
      confirmAction(h('button', { onclick: () => dlg.close() }, localized('Save and close')))), assists.map((a) => a.panel)),
    onClose: (reason) => { if (!cancelled && reason === 'explicit') saveNow(); },
    onKey: (e) => {
      const hit = e.altKey && assists.find((a) => a.keys && e.key.toLowerCase() === a.keys);
      if (hit) { e.preventDefault(); hit.show?.(); return true; }
      return false;
    },
  });
  if (!dlg) return;
  const count = dlg.body.querySelector('.longtext-count');
  const upd = () => { count.textContent = localized('Lines: {value1} · Characters: {value2}', { value1: (ta.value.split('\n').length), value2: (ta.value.length) }); };
  ta.addEventListener('input', upd); upd();
  setTimeout(() => { if (openAi && assists[0]?.show) assists[0].show(); else ta.focus(); }, 0);
}

/** Choices of a tag, or the values used in this map if none are defined. */
export function choicesOf(key, def = S.doc.schema.attrs[key] || {}) {
  return def.options?.length ? def.options.map(String) : valuesOf(key);
}

/**
 * Select field for the type, or null if it is neither select nor boolean.
 * onPick(value) is called on a choice. The first entry, "—", gives emptyValue: true by default (a tag without a
 * value), or null in the table (no tag).
 */
export function choiceField(key, value, onPick, { dataKey, className = '', emptyValue = true, emptyLabel = localized('— (no value)') } = {}) {
  const def = S.doc.schema.attrs[key] || {};
  if (def.type === 'boolean') {
    return h('input', { type: 'checkbox', 'data-key': dataKey, checked: value === true || value === 'true', title: localized('Yes (checked) / No'), onchange: (e) => onPick(e.target.checked) });
  }
  // If a plugin supplies the choices, such as for the kind of a diagram, use a select even with another type
  const plug = def.type !== 'select' ? pluginChoicesFor(key) : null;
  if (def.type !== 'select' && !plug) return null;
  const opts = plug ? plug.map((o) => o.value) : choicesOf(key, def);
  const optInfo = new Map((plug || []).map((o) => [o.value, o]));
  const cur = value === undefined || value === true ? '' : String(value);
  const odd = cur && !opts.includes(cur); // Also show a value that is not among the choices, for example one entered by an AI or earlier
  return h('select', {
    class: className, 'data-key': dataKey,
    title: def.options?.length ? localized('Choose a value. Edit the choices under Tag definitions.') : localized('Choose a value used in this map, or set the choices under Tag definitions.'),
    onchange: (e) => onPick(e.target.value === '' ? emptyValue : e.target.value),
  },
  h('option', { value: '', selected: !cur }, emptyLabel),
  opts.map((o) => h('option', { value: o, selected: o === cur, title: optInfo.get(o)?.title || null }, optInfo.get(o)?.label || o)),
  odd ? h('option', { value: cur, selected: true }, localized('{value1} (outside the choices)', { value1: (cur) })) : null);
}

/**
 * Input for a value by its type. onSave(value) is called when it is confirmed: for text on Enter or leaving the
 * field, for steps after a pause.
 * opts: dataKey, className, placeholder, title, enterBlurs (Enter leaves the field), onInvalid (text that is not a
 * number in a numeric type, for example to redraw)
 */
export function valueField(key, value, onSave, { aiTarget = null, dataKey, className = '', placeholder = localized('Tag without a value'), title = localized('Enter a value, such as a weight. Leave blank for a tag without a value. Use the wheel, arrow keys, or + and − to adjust numbers.'), enterBlurs = false, onInvalid } = {}) {
  const choice = choiceField(key, value, onSave, { dataKey, className });
  if (choice) return choice;
  const def = S.doc.schema.attrs[key] || {};
  // File in maps/<map name>.data/: the field of plugins/files/ (choose, create, edit). Without that plugin, an
  // ordinary text field.
  if (def.type === 'file' && service('files')) { try { return service('files').field({ key, value, onSave, dataKey, className, nodeId: aiTarget }); } catch (err) { console.error(err); } }
  // Long text (by type, or a value with line breaks): show the first line, with a button that opens a large field
  if (isLongText(key, value, def)) {
    const { first, lines } = longTextPreview(value === true || value === undefined ? '' : value);
    const edit = (openAi = false) => openLongTextEditor({ title: localized('Long text for {value1}', { value1: (systemLabel(key)) }), value: value === true || value === undefined ? '' : String(value), onSave: (t) => onSave(t === '' ? true : t), ai: aiTarget ? { nodeId: aiTarget, key } : null, openAi });
    return h('span', { class: 'longtext-field ' + className, 'data-key': dataKey },
      h('span', { class: 'longtext-preview', title: (typeof value === 'string' ? value : '') + localized('\nClick to edit'), onclick: () => edit() }, first || h('span', { class: 'muted lt-empty' }, value === true ? localized('(no value)') : localized('(empty)')), lines > 1 ? h('span', { class: 'muted' }, localized(' … ({value1} lines)', { value1: (lines) })) : null),
      h('button', { class: 'mini', title: localized('Edit long text. You can add line breaks and send AI a comment about this value.'), onclick: (e) => { e.preventDefault(); edit(); } }, localized('Edit…')));
  }
  let committed = tagValueText(key, value);
  const commit = (raw) => {
    committed = el.value;
    const nv = typeof raw === 'number' ? raw : parseAttrValue(raw, def);
    if (typeof nv === 'number' && Number.isNaN(nv)) { notify(localized('Enter a number for {value1}', { value1: (systemLabel(key)) }), 'warn'); onInvalid?.(); return; }
    // If the formula was completed with missing parentheses, update the field too, since an unchanged saved value
    // causes no redraw
    if (typeof nv === 'string' && /^=/.test(nv) && el.value.trim() !== nv) el.value = nv;
    committed = el.value;
    onSave(nv);
  };
  const later = debounced(commit);
  const saveTyped = () => {
    if (awayConfirmationPending(el)) return;
    later.cancel(); commit(el.value);
  };
  const el = h('input', {
    type: def.type === 'date' ? 'date' : 'text', class: className, value: committed, 'data-key': dataKey, placeholder, title,
    onchange: saveTyped, onblur: () => {
      if (awayConfirmationPending(el)) return;
      later.flush();
      if (el.value !== committed) saveTyped();
    },
    onkeydown: enterBlurs ? (e) => { if (e.key === 'Enter') e.target.blur(); } : null,
  });
  committed = el.value;
  trackWindowDraft(el, () => el.value !== committed);
  return def.type === 'date' ? el : numField(el, { def, onStep: later });
}
