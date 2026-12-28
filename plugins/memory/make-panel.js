// Window for combining into knowledge: makes new knowledge from the selected nodes (surface or deep), or adds them to
// an existing node. Writing it yourself and making it with AI are chosen in the same window
import { openWindow, confirmAction } from '/app/window.js';
import { recallFrom } from '/app/recall.js';
import { showAdded, visibleTree } from '/app/core.js';
import { setText } from '/app/textplace.js';
import { textFor } from '/shared/t.js';
import { isKnowledge, sourcesOf } from './logic.js';

const { t, tn } = textFor(import.meta.url);

const AI_MAX = 100; // Number of source nodes AI can be asked about at once (so that the request does not become too long)
let win = null, seq = 0;

/** hooks: { textOf(node, max), focus(id), ask(from, nodes, text) } */
export function openMake(api, nodes, { ai = false } = {}, hooks) {
  const { S, h, notify } = api, { textOf } = hooks;
  // Nodes below another selected node are combined with that branch (deep nodes are inserted into surface branches only
  // for display, so compare deep nodes only with each other)
  const ids = new Set(nodes.map((n) => n.id)), deep = (id) => S.deepIds.has(id);
  const covered = (id) => { for (let p = S.index.get(id)?.parent; p; p = S.index.get(p.id)?.parent) if (ids.has(p.id) && deep(p.id) === deep(id)) return true; return false; };
  const list = nodes.filter((n) => n.id !== S.doc.root.id && !covered(n.id));
  if (!list.length) { notify(t('Choose nodes to combine (other than the root node)'), 'warn'); return; }
  win?.close();

  const origin = S.ui.filter?.near?.id, near = origin && S.index.has(origin) && !deep(origin) && S.index.get(origin).parent ? S.index.get(origin).node : null;
  const st = { ai, into: false, target: null, sink: false, place: near ? 'origin' : 'next', off: new Set() };
  const picked = () => list.filter((n) => !st.off.has(n.id));
  const radios = (opts, cur, set, row = false) => { const name = 'mem-make-' + ++seq; return h('div', { class: 'mem-hows' + (row ? ' row' : '') }, opts.filter(Boolean).map(([v, label, help]) =>
    h('label', { class: 'ds-check mem-how', title: help || '' }, h('input', { type: 'radio', name, checked: cur === v, onchange: () => { set(v); draw(); } }), ' ', h('b', {}, label), help && !row ? h('span', { class: 'muted small' }, help) : null))); };
  const block = (label, ...body) => { const l = h('div', { class: 'flabel' }, label), el = h('div', { class: 'field' }, l, body); el.setLabel = (name) => { setText(l, name); }; return el; };

  // Sources
  const matHead = h('span', { class: 'grow' });
  const materials = h('div', { class: 'mem-gather-list' }, list.map((n) => h('label', { class: 'ds-check list-row', title: textOf(n, 300) },
    h('input', { type: 'checkbox', checked: true, onchange: (e) => { if (e.target.checked) st.off.delete(n.id); else st.off.add(n.id); draw(); } }),
    h('span', { class: 'grow mem-make-text' }, textOf(n, 70)), deep(n.id) ? h('span', { class: 'muted small' }, t('Deep')) : null)));
  // Text and note
  const text = h('input', { type: 'text', 'aria-label': t('Text of the knowledge'), placeholder: t('The knowledge in short (key points, decisions, lessons)'), style: { width: '100%' }, oninput: () => draw() });
  const note = h('textarea', { rows: 5, 'aria-label': t('Note of the knowledge'), placeholder: t('Details (may be empty)'), style: { width: '100%' } });
  const extra = h('textarea', { rows: 2, 'aria-label': t('Additional instructions for AI'), placeholder: t('Example: keep only decisions, keep the numbers (may be empty)'), style: { width: '100%' } });
  const draft = h('button', { class: 'mini', title: t('Adds the text and the start of the note of each source to the end of the note as a list. Edit it into the final text'),
    onclick: () => { note.value = [note.value.trimEnd(), picked().map((n) => '- ' + textOf(n, 200) + (n.note ? '\n  ' + textOf({ text: n.note }, 120) : '')).join('\n')].filter(Boolean).join('\n\n'); note.focus(); } }, t('↓ List sources in the note'));
  // Node to add to
  const search = h('input', { type: 'search', 'aria-label': t('Find the node to add to'), placeholder: t('Search by text (any node can be chosen)'), style: { width: '100%' }, oninput: () => drawTargets() });
  const chosen = h('div', { class: 'list-row' }), targets = h('div', { class: 'mem-gather-list' });
  let base = { text: '', note: '' }; // Original text and note of the chosen node (to see whether they were edited)
  function setTarget(n) {
    const changed = text.value !== base.text || note.value !== base.note;
    st.target = n;
    if (!changed || (!text.value.trim() && !note.value.trim())) { text.value = n ? n.text : ''; note.value = n ? n.note || '' : ''; }
    else if (n) { text.value = text.value.trim() ? text.value : n.text; note.value = [n.note, note.value].filter((x) => x?.trim()).join('\n\n'); } // Keep what was written before
    base = { text: n ? n.text : '', note: n ? n.note || '' : '' };
    draw();
  }
  function drawTargets() {
    const q = search.value.trim().toLowerCase(), used = new Set(picked().map((n) => n.id)), all = [];
    (function walk(n) { if (n !== S.base.root && !used.has(n.id)) all.push(n); n.children.forEach(walk); })(S.base.root);
    const hit = q ? all.filter((n) => (n.text + '\n' + (n.note || '')).toLowerCase().includes(q)) : all.filter((n) => n.id === near?.id || isKnowledge(n));
    const at = (n) => n.meta.system.updatedAt || '';
    hit.sort((a, b) => (b.id === near?.id) - (a.id === near?.id) || isKnowledge(b) - isKnowledge(a) || at(b).localeCompare(at(a)));
    targets.replaceChildren(...hit.slice(0, 30).map((n) => h('div', { class: 'list-row' },
      h('button', { class: 'mini add' + (st.target?.id === n.id ? ' on' : ''), onclick: () => setTarget(n) }, t('Choose')),
      h('span', { class: 'grow mem-make-text', title: textOf(n, 300) }, textOf(n, 70)),
      h('span', { class: 'muted small' }, n.id === near?.id ? t('Origin') : isKnowledge(n) ? tn('Knowledge · {count} originals', sourcesOf(n).length) : ''))),
    ...[hit.length > 30 ? h('div', { class: 'muted small' }, tn('{count} more (search by text to find them)', hit.length - 30)) : hit.length ? null : h('div', { class: 'muted small' }, q ? t('No matching nodes') : t('There is no knowledge yet. Search by text to choose any node'))].filter(Boolean));
  }
  const follow = h('input', { type: 'checkbox', checked: !!origin });
  const whoBox = radios([['self', t('Write it myself')], ['ai', t('Make it with AI'), t('You can provide a draft. The knowledge is made after you check AI’s proposal')]], st.ai ? 'ai' : 'self', (v) => { st.ai = v === 'ai'; }, true);
  const kindBox = radios([['new', t('Make new knowledge')], ['into', t('Add to an existing node'), t('Links the sources to it and revises its text and note')]], st.into ? 'into' : 'new', (v) => { st.into = v === 'into'; if (st.into) drawTargets(); else if (st.target) setTarget(null); }, true);
  const placeBox = radios([near ? ['origin', t('Under the origin “{name}”', { name: textOf(near, 24) })] : null, ['next', t('Near the first source')], ['root', t('Under the root')]], st.place, (v) => { st.place = v; });
  const howBox = radios([['keep', t('Leave them as they are'), t('Linked to the knowledge with the tag Memory/Originals')], ['sink', t('Archive the surface originals'), t('Can be undone with Ctrl+Z or by returning them to the surface')]], st.sink ? 'sink' : 'keep', (v) => { st.sink = v === 'sink'; });
  const bText = block('', text), bNote = block('', note, h('div', { class: 'btns' }, draft)), bExtra = block(t('Additional instructions for AI (optional)'), extra);
  const bPlace = block(t('Place'), placeBox), bInto = block(t('Node to add to'), chosen, search, targets), bHow = block(t('Originals afterwards'), howBox);
  const bFollow = h('label', { class: 'ds-check' }, follow, ' ', t('Continue recalling with the new knowledge as the origin'));
  const ok = h('button', { onclick: () => run() });
  let busy = false;

  function draw() {
    const ps = picked(), n = ps.length, surface = ps.some((x) => !deep(x.id)), d = ps.filter((x) => deep(x.id)).length;
    setText(matHead, d ? tn('Sources ({count} nodes, {deep} of them deep)', n, { deep: d }) : tn('Sources ({count} nodes)', n));
    chosen.replaceChildren(h('span', { class: 'grow' }, st.target ? `→ ${textOf(st.target, 60)}` : h('span', { class: 'muted' }, t('Choose from the list below'))));
    bText.setLabel(st.ai ? t('Draft of the text (optional)') : t('Text of the knowledge')); bNote.setLabel(st.ai ? t('Draft of the note (optional)') : t('Note (optional)'));
    bPlace.hidden = st.into; bInto.hidden = !st.into; bHow.hidden = !surface; bExtra.hidden = !st.ai; bFollow.hidden = st.ai;
    setText(ok, st.ai ? tn('Ask AI ({count} nodes)', n) : st.into ? t('Add to node') : t('Combine'));
    ok.disabled = busy || !n || (st.into && !st.target) || (!st.ai && !text.value.trim());
  }
  const placeId = () => (st.place === 'origin' && near ? near.id : st.place === 'root' ? S.doc.root.id : null);
  async function run() {
    const ps = picked(), sink = st.sink && ps.some((x) => !deep(x.id));
    if (st.target && S.index.get(st.target.id)?.node.meta.system.revision !== st.target.meta.system.revision) { notify(t('The node to add to changed while this window was open. Choose it again'), 'warn'); st.target = null; drawTargets(); draw(); return; }
    if (st.ai) {
      if (ps.length > AI_MAX) { notify(t('Ask AI about at most {max} nodes (clear some check boxes, or filter before selecting)', { max: AI_MAX }), 'warn'); return; }
      const dp = ps.filter((x) => deep(x.id)).map((x) => x.id), place = placeId();
      const body = [
        t('Read the source nodes and branches, propose a short text (and a note if needed) with the key points, decisions, and lessons, and apply it only after the user has chosen to accept, revise, or drop it.'),
        dp.length ? t('Read the deep nodes with deep_read: {ids}', { ids: dp.join(' ') }) : '',
        t('Apply it with memory_gather (ids = IDs of the sources used, text, note{options}).', { options: [st.into ? `into=${st.target.id}` : place ? `parentId=${place}` : '', sink ? 'sink=true' : ''].filter(Boolean).map((x) => ', ' + x).join('') }),
        st.into ? t('The node to add to is “{name}”. Read its current text and note, and show in the proposal what to keep, change, and add.', { name: textOf(st.target, 60) }) : t('If there is related knowledge nearby (nodes with Memory/Originals), also propose adding to it (into).'),
        text.value.trim() && text.value !== base.text ? t('Draft of the text: {text}', { text: text.value.trim() }) : '',
        note.value.trim() && note.value !== base.note ? t('Draft of the note:\n{text}', { text: note.value.trim() }) : '',
        extra.value.trim() ? t('Additional instructions: {text}', { text: extra.value.trim() }) : '',
      ].filter(Boolean).join('\n');
      if (hooks.ask(st.into ? t('Add to knowledge') : t('Combine into knowledge'), ps, body)) win?.close();
      return;
    }
    busy = true; draw();
    try {
      const newText = text.value.trim(), nt = note.value.trimEnd();
      const r = await api.callTool('memory_gather', { ids: ps.map((x) => x.id), ...(sink ? { sink: true } : {}),
        ...(st.into ? { into: st.target.id, ...(newText !== base.text ? { text: newText } : {}), ...(note.value !== base.note ? { note: nt } : {}) } : { text: newText, ...(nt ? { note: nt } : {}), ...(placeId() ? { parentId: placeId() } : {}) }) });
      const again = follow.checked;
      win?.close();
      notify([st.into ? t('Added to the node') : t('Knowledge made'), tn('linked to {count} originals', r.originals.length), r.sunk ? tn('{count} branches archived', r.sunk) : '', t('Ctrl+Z to undo')].filter(Boolean).join(' · '), 'success');
      if (again) recallFrom(r.id);
      else if (visibleTree()?.stats.active) showAdded(r.id);
      hooks.focus(r.id);
    } catch (err) { notify(err.message, 'error'); }
    finally { busy = false; if (win) draw(); }
  }
  draw();
  win = openWindow({
    id: 'mem-gather', kind: 'dialog', title: t('Combine into knowledge'),
    note: t('Makes new knowledge from the selected nodes or adds them to an existing node. The sources are linked with the tag Memory/Originals'),
    hasDraft: () => text.value !== base.text || note.value !== base.note || !!extra.value.trim(), isBusy: () => busy,
    content: h('div', { class: 'mem-make' }, h('div', { class: 'mem-retrieval-body' },
      whoBox, h('div', { class: 'flabel list-row' }, matHead), materials, kindBox, bInto, bPlace, bText, bNote, bExtra, bHow, bFollow),
      h('div', { class: 'btns' }, h('button', { onclick: () => win?.close() }, t('Cancel')), confirmAction(ok))),
    onClose: () => { win = null; },
  });
  requestAnimationFrame(() => text.focus());
}
