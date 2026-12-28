// Window for choosing one node from the map tree (for example, where to add a file as a node).
// Usage: const id = await openNodePicker({ title, note, info, label, value, ok, hint: (node) => 'description of the
// chosen node' })
// info: element shown at the top that explains the action. value: ID of the node selected at first (none if omitted)
// Returns the ID of the chosen node, or null on Cancel, on closing, or if the map is switched. Deep nodes cannot be
// chosen
import { S, h, on } from '/app/core.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { markWords } from '/app/filelist.js';
import { oneLine } from '/shared/model.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);

const MAX = 300; // Number of rows shown at once
const nameOf = (n, max = 80) => oneLine(n.text, max) || t('(no text)');

export function openNodePicker({ title = t('Choose a node'), note = '', info = null, label = t('Node'), value = null, ok = t('Choose'), hint = () => '' } = {}) {
  return new Promise((resolve) => {
    const map = S.ui.map, open = new Set([S.base.root.id]);
    let cur = null, result = null, rows = [];
    const find = (id) => (S.deepIds.has(id) ? null : S.index.get(id));
    /** From the root to that node */
    const pathOf = (id) => { const out = []; for (let x = find(id); x; x = x.parent && find(x.parent.id)) out.unshift(x.node); return out; };
    function pick(id) {
      if (!find(id)) return;
      cur = id;
      pathOf(id).slice(0, -1).forEach((n) => open.add(n.id)); // Keep the chosen node visible after the search is cleared
      draw();
      list.querySelector('.fd-row.on')?.scrollIntoView({ block: 'nearest' });
    }
    const wordsOf = () => search.value.toLowerCase().split(/\s+/).filter(Boolean);
    function draw() {
      const words = wordsOf(), keep = words.length ? new Set() : null;
      if (keep) (function rec(n) { let hit = words.every((w) => n.text.toLowerCase().includes(w)); for (const c of n.children) if (rec(c)) hit = true; if (hit) keep.add(n.id); return hit; })(S.base.root);
      rows = [];
      (function rec(n, depth) { if (keep && !keep.has(n.id)) return; rows.push({ n, depth }); if (keep || open.has(n.id)) n.children.forEach((c) => rec(c, depth + 1)); })(S.base.root, 0);
      list.replaceChildren(...rows.slice(0, MAX).map(({ n, depth }) => h('div', { class: 'fd-row np-row' + (n.id === cur ? ' on' : ''), 'data-id': n.id, title: n.text, style: { paddingLeft: 6 + depth * 18 + 'px' } },
        h('span', {}, h('span', { class: 'np-fold' }, !n.children.length ? '' : keep || open.has(n.id) ? '▾' : '▸'), markWords(nameOf(n), words), n.children.length ? h('small', { class: 'muted' }, tn(' {count} children', n.children.length)) : null))),
      ...(rows.length > MAX ? [h('p', { class: 'muted' }, tn('{count} more (search by text to find them)', rows.length - MAX))] : rows.length ? [] : [h('p', { class: 'muted' }, t('No matching nodes'))]));
      const node = cur && find(cur)?.node;
      chosen.replaceChildren(h('b', {}, label), ' ', node ? h('span', {}, pathOf(cur).map((n) => nameOf(n, 30)).join(' › '), h('span', { class: 'muted' }, ' ' + hint(node))) : h('span', { class: 'muted' }, t('Choose from the list below')));
      okBtn.disabled = !node;
    }
    const search = h('input', { type: 'search', 'aria-label': t('Find a node'), placeholder: t('Search by text (separate words with spaces to find nodes that contain all of them)'), oninput: () => draw() });
    const chosen = h('div', { class: 'np-chosen', role: 'status' });
    const list = h('div', { class: 'fd-list', onclick: (e) => {
      const id = e.target.closest('[data-id]')?.dataset.id;
      if (!id) return;
      if (e.target.closest('.np-fold')?.textContent && !wordsOf().length) { if (!open.delete(id)) open.add(id); draw(); } else pick(id);
    } });
    const okBtn = h('button', { onclick: () => { result = cur; d.close(); } }, ok);
    const offs = [on('doc', () => { if (S.ui.map !== map) d?.close(); else { if (!find(cur)) cur = null; draw(); } })];
    const d = openDialog({ id: 'node-pick', cls: 'fd-dialog np-dialog', title, note,
      onClose: () => { offs.forEach((off) => off()); resolve(result); },
      onKey: (e) => { // Choose with ↑ and ↓
        if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.isComposing) return false;
        const i = rows.findIndex((r) => r.n.id === cur), next = rows[i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)];
        e.preventDefault();
        if (next) pick(next.n.id);
        return true;
      },
      content: [info, chosen, search, list, h('div', { class: 'list-row nm-foot' }, h('span', { class: 'grow' }), h('button', { onclick: () => d.close() }, t('Cancel')), confirmAction(okBtn))] });
    if (!d) { offs.forEach((off) => off()); resolve(null); return; }
    draw();
    if (value) pick(value);
    search.focus();
  });
}
