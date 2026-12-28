// Field for writing comments to AI, used everywhere with the same layout, look, and keys:
// comment windows of nodes, groups, tags, and references (files, programs), the long text and file editors
// (plugins/comments/),
// and the new map screen (app/newmap.js), which keeps comments in its own list because the map does not exist yet.
// Only the place where comments are kept (store) and shown (container) differs.
// Order: input (one line, growing to 6 lines), key hints, presets (click to add or remove, and edit),
// existing comments (× removes), and an optional bottom row, for example with the number of unsent comments and the
// send button.
// Keys: Enter adds, Shift+Enter starts a new line, Ctrl+Enter opens the send dialog (with onSend), Ctrl+Shift+Enter
// sends at once without it (with onQuickSend),
// Alt+number adds or removes a preset, and arrow keys go to the next target (with onNavigate and an empty input, for
// node comments).
// Request types: a preset has its type as a mark at the start of the text (presetOf in app/core.js). The same mark
// works in typed text.
// Buttons show the type as a chip instead of the mark, and the store receives the text without the mark plus the type
// (intent).
import { h, keyHints, commentPresets, presetOf } from '/app/core.js';
import { parseIntent } from '/shared/model.js';
import { intentLabel, localizedCommentLabel } from '/app/aimessage.js';
import { trackWindowDraft } from '/app/window.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);
const requestIntentLabels = {
  ask: t('Ask: answer the question without editing the map.'),
  edit: t('Edit: make the requested changes and show them.'),
  check: t('Check: investigate and report. Ask before making a fix.'),
  ok: t('Acknowledge: no further action is required.'),
  auto: t('Auto: infer the action from the user\'s words and ask when uncertain.'),
};

const MAX_LINES = 6;

/**
 * store: where comments are kept
 * items(): returns the existing comments [{ text, intent?, note?, remove() }]. note is extra text such as a count.
 * add(text, intent): returns a Promise. intent is ask, edit, check, ok, or ''.
 * toggle(text, intent): returns a Promise. Removes the same text if present, otherwise adds it (presets).
 * has(text): whether it is present, for the active state of preset buttons. text has no mark.
 * opts:
 * presetsKind: kind of presets (node, group, attr, ref, or value)
 * editPresets(kind)?: edits the presets
 * placeholder: short text in the empty input. Key hints are below it.
 * listLabel(): heading of the existing comments
 * before()?: called before adding, for example to save unfinished edits
 * onSend()?, onQuickSend()?, quickOn()?: open the send dialog, send at once, and whether sending at once is available
 * quickCount()?: number of saved drafts that are sent together when sending at once (shown in the key hints)
 * onNavigate(dir)?: arrow keys with an empty input, to go to the next node
 * foot()?: elements of the bottom row (number of unsent comments, send button)
 * Returns { el, input, refresh(), focus() }.
 */
export function commentBox(store, opts = {}) {
  const kind = opts.presetsKind || 'node';
  const input = h('textarea', { rows: 1, class: 'cmbox-input', 'data-key': 'c', placeholder: opts.placeholder || t('Write a comment'), spellcheck: 'false' });
  trackWindowDraft(input, () => !!input.value.trim());
  // Fit the height to the text, from 1 to 6 lines including the border. Longer text scrolls.
  const grow = () => {
    input.style.height = 'auto';
    const cs = getComputedStyle(input);
    const lh = parseFloat(cs.lineHeight) || 18, edge = input.offsetHeight - input.clientHeight;
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const max = lh * MAX_LINES + pad + edge;
    const want = input.scrollHeight + edge;
    input.style.height = Math.min(want, max) + 'px';
    input.style.overflowY = want > max ? 'auto' : 'hidden';
  };
  input.addEventListener('input', grow);
  const hints = h('div', { class: 'cmbox-hints' });
  const list = h('div', { class: 'cm-list cmbox-list' });
  const foot = h('div', { class: 'pop-foot cm-foot' });
  const el = h('div', { class: 'cmbox' }, input, hints, list, foot);

  const presets = () => commentPresets(kind);
  const run = async (fn) => { try { opts.before?.(); await fn(); } catch (err) { console.error(err); } };
  const addTyped = async () => {
    const { text, intent } = parseIntent(input.value);
    if (!text) return false;
    await run(() => store.add(text, intent));
    input.value = ''; grow();
    return true;
  };
  input.addEventListener('keydown', async (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      if ((e.ctrlKey || e.metaKey) && !opts.onSend) return; // On the new map screen, leave it to the window's main button
      e.preventDefault(); e.stopPropagation();
      await addTyped();
      if (e.ctrlKey || e.metaKey) opts.onSend?.(); // Ctrl+Enter: add, then open the send dialog
      return;
    }
    if (e.key === 'Enter' && e.shiftKey && (e.ctrlKey || e.metaKey)) { // Ctrl+Shift+Enter: send at once, or open the send dialog where that is unavailable
      e.preventDefault(); e.stopPropagation();
      await addTyped();
      if (opts.onQuickSend && (opts.quickOn?.() ?? true)) opts.onQuickSend(); else opts.onSend?.();
      return;
    }
    if (e.altKey && /^[0-9]$/.test(e.key)) {
      const line = presets()[e.key === '0' ? 9 : Number(e.key) - 1];
      if (line) { const p = presetOf(line); e.preventDefault(); e.stopPropagation(); run(() => store.toggle(p.text, p.intent)); }
      return;
    }
    if (opts.onNavigate && e.key.startsWith('Arrow') && input.value === '' && !e.altKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      opts.onNavigate(e.key.slice(5).toLowerCase());
    }
  });

  function refresh() {
    const ps = presets();
    hints.replaceChildren(keyHints([
      ['Enter', t('Add')], ['Shift+Enter', t('Insert a line break')],
      opts.onSend ? ['Ctrl+Enter', t('Review before sending')] : null,
      opts.onQuickSend && (opts.quickOn?.() ?? true) ? ['Ctrl+Shift+Enter', opts.quickCount?.() ? tn('Send immediately, with {count} other drafts', opts.quickCount()) : t('Send immediately')] : null,
      ps.length ? [ps.length >= 10 ? t('Alt+number') : t('Alt+1–{count}', { count: ps.length }), t('Preset comments')] : null,
      opts.onNavigate ? ['←↑↓→', t('Next node when the field is empty')] : null,
      [t('[Ask] and other markers'), t('Add the intent marker at the start of the comment')],
    ]));
    const items = store.items();
    list.replaceChildren(...[
      h('div', { class: 'pop-label' }, t('Preset comments (click to toggle)'), opts.editPresets ? h('button', { class: 'mini', title: t('Add, edit, or reorder presets'), onclick: () => opts.editPresets(kind) }, t('Edit')) : null),
      h('div', { class: 'preset-row' }, ps.map((line, i) => {
        const p = presetOf(line), on = store.has(p.text), intent = intentLabel(p.intent);
        return h('button', { class: 'preset' + (on ? ' on' : ''), title: (on ? t('Click to remove') : t('Click to add')) + (i < 10 ? t(' (Alt+{value1})', { value1: ((i + 1) % 10) }) : '') + `
${requestIntentLabels[(p.intent || 'auto')]}`, onclick: () => run(() => store.toggle(p.text, p.intent)) },
          i < 10 ? h('kbd', {}, String((i + 1) % 10)) : null, p.intent ? h('small', { class: 'preset-intent' }, intent) : null, p.text);
      })),
      h('div', { class: 'pop-label' }, opts.listLabel ? opts.listLabel() : t('Current comments')),
      items.length ? items.map((c) => h('div', { class: 'cm-row' },
        h('span', { class: 'cm-text' }, localizedCommentLabel(c), c.note ? h('small', { class: 'muted' }, '　' + c.note) : null),
        h('button', { class: 'mini', title: t('Remove this comment'), onclick: () => run(() => c.remove()) }, '×')))
        : h('p', { class: 'muted' }, t('No comments yet.')),
    ].flat(Infinity).filter(Boolean));
    const f = opts.foot ? opts.foot() : [];
    foot.replaceChildren(...(f || []).filter(Boolean));
    foot.hidden = !f?.length;
  }
  refresh();
  return { el, input, refresh, focus: () => { input.focus(); grow(); } };
}
