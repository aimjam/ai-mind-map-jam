import { confirmAction } from '/app/window.js';
import { setText } from '/app/textplace.js';
import { textFor, localizedError } from '/shared/t.js';
import { isKnowledge, sourcesOf } from './logic.js';

const { t, tn } = textFor(import.meta.url);

// The knowledge to merge is given by the caller. When splitting, the assignment of each original is kept across pages.
export function organizationPane(api, node, mode, mount, hooks) {
  const { h, S, notify } = api;
  const merging = mode === 'merge';
  const selected = new Set(S.ui.selection || []);
  const ids = [...new Set(sourcesOf(node))];
  const candidates = [...S.index.values()].map((v) => v.node).filter((n) => n.id !== node.id && n !== S.doc.root && !S.deepIds.has(n.id));
  const picked = new Set(candidates.filter((n) => selected.has(n.id)).map((n) => n.id));
  const labels = new Map(ids.filter((id) => S.index.has(id)).map((id) => [id, S.index.get(id).node.text]));
  let win, busy = false, dirty = false, preview, offset = 0, revision = 0;
  const status = h('div', { class: 'mem-preview', 'aria-live': 'polite' });
  const action = h('button', { onclick: reviewOrApply }, t('Check'));
  const change = () => {
    dirty = true;
    revision++;
    preview = null;
    setText(action, t('Check'));
    setText(status, merging ? tn('{count} branches to merge', picked.size) :
      tn('{count} originals, {left} not assigned', ids.length, { left: ids.filter((id) => !parts.some((p) => p.refs.has(id))).length }));
  };
  const btn = (name, onclick) => h('button', { class: 'mini', onclick }, name);
  const title = h('input', { class: 'grow', value: node.text, 'aria-label': t('Heading of the knowledge to keep'), oninput: change });
  const note = h('textarea', { rows: 3, value: node.note || '', 'aria-label': t('Note of the knowledge to keep'), oninput: change });
  const place = h('select', { 'aria-label': t('How to split'), onchange: () => { base.classList.toggle('hidden', place.value === 'siblings'); change(); } },
    h('option', { value: 'children' }, t('Into children (the earlier knowledge stays as the heading)')),
    h('option', { value: 'siblings', disabled: node === S.doc.root }, t('Into siblings (the earlier knowledge moves to the deep layer)')));
  const base = h('div', { class: 'field' }, h('span', { class: 'flabel' }, merging ? t('Knowledge to keep') : t('Heading and note of the parent')), title, note);
  const combine = h('input', { type: 'checkbox', checked: true, onchange: change });
  const parts = [];
  const destinations = h('div');
  function addPart() {
    parts.push({ title: h('input', { class: 'grow', placeholder: t('Heading of this part'), oninput: change }), note: h('textarea', { rows: 1, placeholder: t('Note (optional)'), oninput: change }), refs: new Set() });
  }
  function drawParts() {
    destinations.replaceChildren(...parts.map((p, i) => h('div', { class: 'field' },
      h('div', { class: 'list-row' }, t('Part {number}', { number: i + 1 }), p.title, parts.length > 2 ? btn(t('Remove'), () => { parts.splice(i, 1); drawParts(); draw(); change(); }) : null), p.note)));
  }
  const search = h('input', { class: 'grow', type: 'search', placeholder: t('Search knowledge and branch names'), oninput: () => { offset = 0; draw(); } });
  const list = h('div'), range = h('span', { class: 'muted small' });
  const size = 30;
  const prev = btn(t('Previous'), () => { offset -= size; draw(); });
  const next = btn(t('Next'), () => { offset += size; draw(); });
  let visible = [];
  function draw() {
    const q = search.value.trim().toLowerCase();
    const rows = merging ? candidates.filter((n) => q ? n.text.toLowerCase().includes(q) : isKnowledge(n) || picked.has(n.id)) : ids;
    visible = rows.slice(offset, offset + size);
    setText(range, rows.length ? (offset + 1) + '–' + (offset + visible.length) + ' / ' + rows.length : t('None'));
    prev.disabled = offset === 0;
    next.disabled = offset + size >= rows.length;
    const box = (set, id) => h('input', { type: 'checkbox', checked: set.has(id), onchange: (e) => { if (e.target.checked) set.add(id); else set.delete(id); change(); } });
    list.replaceChildren(...visible.map((x) => merging
      ? h('label', { class: 'list-row' }, box(picked, x.id), h('span', { class: 'grow' }, x.text), h('small', {}, tn('{count} originals', sourcesOf(x).length)))
      : h('div', { class: 'list-row' }, h('span', { class: 'grow' }, labels.get(x) || x),
        parts.map((p, i) => h('label', { title: p.title.value }, box(p.refs, x), ' ' + (i+1))))));
    if (!merging && visible.some((id) => !labels.has(id))) {
      const pending = visible;
      api.callTool('browse_originals', { ids: pending, linked: true, size }).then((r) => {
        for (const x of r.items) labels.set(x.id, x.text);
        for (const id of pending) if (!labels.has(id)) labels.set(id, String(t('Check reference {id}', { id })));
        if (visible === pending && win.w.isConnected) draw();
      }).catch((e) => notify(e.message, 'error'));
    }
  }
  function args() {
    if (!title.value.trim() && (merging || place.value === 'children')) throw localizedError(t('Enter a heading'));
    if (merging) {
      const notes = [note.value];
      if (combine.checked) for (const id of picked) {
        const n = S.index.get(id)?.node;
        if (n) notes.push([n.text, n.note].filter(Boolean).join('\n'));
      }
      return { mode, id: node.id, ids: [...picked], text: title.value, note: notes.filter(Boolean).join('\n\n') };
    }
    return { mode: place.value, id: node.id, text: title.value, note: note.value,
      parts: parts.map((p) => ({ text: p.title.value, note: p.note.value, ids: [...p.refs] })) };
  }
  async function reviewOrApply() {
    if (busy) return;
    busy = action.disabled = true;
    const seq = revision;
    try {
      if (!preview) {
        const a = args();
        if (S.index.get(node.id)?.node.meta.system.revision !== node.meta.system.revision) throw localizedError(t('The earlier knowledge was changed. Open this window again'));
        const plan = await api.callTool('plan_knowledge', a);
        if (seq !== revision || !win.w.isConnected) return;
        preview = { ...a, token: plan.token };
        const summary = merging ? tn('{count} originals after merging ({duplicate} duplicates removed)', plan.count, { duplicate: plan.duplicate }) :
          [...plan.parts.map((p) => p.text + ' (' + p.count + ')'), t('{count} shared', { count: plan.duplicate })].join(' / ');
        status.replaceChildren(h('div', {}, summary), h('div', {}, plan.nodes ? t('Moves to the deep layer: {branches} ({nodes})', { branches: tn('{count} branches', plan.retire.length), nodes: tn('{count} nodes', plan.nodes) }) : t('The earlier knowledge stays as the parent.')));
        setText(action, merging ? t('Merge now') : t('Split now'));
        return;
      }
      const r = await api.callTool('organize_knowledge', preview);
      win.close();
      hooks.focus(r.made[0] || r.id);
      notify(merging ? t('Merged (Ctrl+Z to undo)') : t('Split (Ctrl+Z to undo)'), 'success');
    } catch (e) { change(); status.textContent = e.message; }
    finally { busy = action.disabled = false; }
  }
  if (!merging) { addPart(); addPart(); drawParts(); }
  const content = h('div', { class: 'mem-retrieval-body' }, merging ? null : place, base,
    merging ? [h('label', { class: 'ds-check' }, combine, ' ', t('Add the headings and notes of the merged branches to the end')), h('div', { class: 'list-row' }, search)] :
      [destinations, btn(t('＋ Part'), () => { addPart(); drawParts(); draw(); change(); }),
        h('p', { class: 'muted small' }, t('Choose the numbers of the parts that take over each original. You can choose more than one.'))],
    h('div', { class: 'list-row' }, range, prev, next), list);
  const ai = btn(t('Ask AI for a proposal'), () => {
    const nodes = [node, ...(merging ? [...picked].map((id) => S.index.get(id)?.node).filter(Boolean) : [])];
    if (merging && nodes.length < 2) { notify(t('Choose branches to merge'), 'warn'); return; }
    const limit = Math.max(2, Math.min(100, api.settings().retrieval?.limit || 30));
    if (nodes.length > limit) { notify(t('Ask AI about at most {max} at a time', { max: limit }), 'warn'); return; }
    if (hooks.propose(nodes, merging, place.value)) win.close();
  });
  win = mount({ content: [content, status, h('div', { class: 'btns' }, ai, h('span', { class: 'grow' }), confirmAction(action))],
    note: merging ? t('The selected branches are archived in the deep layer, and their originals are taken over without duplicates. Search to choose ordinary branches as well.') : t('Check which part takes over each original before applying.'),
    hasDraft: () => dirty, isBusy: () => busy });
  draw(); change(); dirty = false;
}
