// Locks on nodes and branches (server/core/locks.js): mark on the node, menu items, settings, and list
import { S, on, act, call, h, notify, registerDecorator, select, lockOn, lockOver, fmtDate, actorLabel } from '/app/core.js';
import { openPopover } from '/app/pickers.js';
import { choices, pickRow } from '/app/choices.js';
import { blockEdit } from '/app/windows.js';
import { oneLine } from '/shared/model.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);

/** Name of an author as in the list of AIs. */
export function whoLabel(by, name) {
  if (by === 'user') return t('You');
  return S.seats.find((s) => 'ai:' + s.id === by)?.name || name || String(actorLabel(by));
}
/** All locks of an author, in all maps [{ map, … }] */
export const locksOf = (by) => S.locks.filter((l) => l.by === by);
const nodeText = (id) => oneLine(S.index.get(id)?.node.text || id, 40);

const lockTitle = (l) => [l.by === 'user' ? t('You locked this. AIs can read it, but not change it.') : t('{name} locked this. Only this AI can change it. You can remove the lock at any time.', { name: whoLabel(l.by, l.name) }),
  l.branch ? t('The lock covers the whole branch.') : '', l.reason ? t('Reason: {reason}', { reason: l.reason }) : '', t('Click for details')].filter(Boolean).join('\n');
registerDecorator({
  id: 'lock', plugin: 'app', where: 'marks',
  match: (n) => !!lockOn(n.id),
  key: (n) => { const l = lockOn(n.id); return (l ? JSON.stringify([l.by, l.branch, l.reason, whoLabel(l.by, l.name), S.locale]) : '') + (lockOver(n.id) ? '#' : ''); },
  render: (n) => { const l = lockOn(n.id); return h('span', { class: 'lockmark' + (l.by === 'user' ? ' mine' : ''), title: lockTitle(l), onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); select([n.id]); openLock(e.currentTarget, n.id); } }, '🔒 ', whoLabel(l.by, l.name), l.branch ? t(' (branch)') : ''); },
});

async function lock(ids, branch, more = {}) {
  const r = await act('lock_nodes', { ids, branch, ...more });
  if (r && !more.quiet) notify(branch ? t('Locked the branch. Only you can change it, and AIs can still read it.') : t('Locked. Only you can change it, and AIs can still read it.'), 'success');
  return r;
}
async function unlock(ids, map) { const r = await act('unlock_nodes', { ids, ...(map ? { map } : {}) }); if (r) notify(t('Removed the lock. Everyone can change it again.'), 'success'); return r; }

/** True if someone else holds a lock on the node. Tells the user why it cannot be edited (call it before editing). */
export function blockLocked(id) {
  const l = lockOver(id);
  if (!l || l.by === 'user') return false;
  notify(t('{name} has locked this node. To change it, click 🔒 and remove the lock.', { name: whoLabel(l.by, l.name) }), 'warn');
  return true;
}

/** Items of the context menu (nodeMenuItems in app/actions.js) */
export function lockMenuItem(id) {
  const ids = (S.ui.selection || []).includes(id) ? S.ui.selection : [id], own = lockOn(id), over = lockOver(id);
  return { label: t('🔒 Lock'), sub: () => (own || over ? [
    { label: t('Lock details…'), run: () => openLock(null, (own || over).id) },
    { label: own ? t('Remove the lock') : t('Remove the lock of the branch “{node}”', { node: nodeText(over.id) }), run: () => unlock([(own || over).id]) },
  ] : [
    { label: t('Lock this node'), run: () => lock(ids, false) },
    { label: t('Lock the whole branch'), run: () => lock(ids, true) },
    '-',
    { label: t('All locks…'), run: () => openLockList(null) },
  ]) };
}

/** Details and settings of one lock */
export function openLock(anchor, id) {
  if (blockEdit()) return;
  openPopover(anchor, t('🔒 Lock'), (body) => {
    const draw = () => {
      const l = lockOn(id);
      if (!l) { body.replaceChildren(h('p', { class: 'muted' }, t('This lock has been removed.'))); return; }
      const mine = l.by === 'user', change = (more) => lock([id], more.branch ?? l.branch, { reason: l.reason, allow: l.allow || [], ...more, quiet: true });
      const reason = h('input', { type: 'text', value: l.reason || '', placeholder: t('Reason (optional, AIs see it)'), onchange: (e) => change({ reason: e.target.value }) });
      const ais = S.seats.filter((s) => s.kind !== 'shell');
      body.replaceChildren(...[
        h('p', {}, h('b', {}, nodeText(id)), ' ', h('span', { class: 'muted' }, lockTitle(l).split('\n')[0])),
        mine ? pickRow(t('Range'), choices('lock-range', [[false, t('This node'), t('Protects its text, tags, position, and existence. Others can still add nodes below it.')], [true, t('Whole branch'), t('Also protects everything below it, and nothing can be added there.')]], !!l.branch, (branch) => change({ branch })))
          : h('p', {}, l.branch ? t('The lock covers the whole branch.') : t('The lock covers this node.'), l.reason ? h('span', {}, ' ', t('Reason: {reason}', { reason: l.reason })) : null),
        mine ? reason : null,
        mine ? h('div', { class: 'lock-allow' }, h('span', { class: 'muted' }, t('AIs that may change it anyway:')), ais.length ? ais.map((s) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: (l.allow || []).includes('ai:' + s.id), onchange: (e) => change({ allow: e.target.checked ? [...(l.allow || []), 'ai:' + s.id] : (l.allow || []).filter((x) => x !== 'ai:' + s.id) }) }), s.name)) : h('span', { class: 'muted' }, t('No AI is at work.'))) : null,
        h('p', { class: 'muted' }, mine ? t('Your lock stays until you remove it.') : t('This lock ends when the AI removes it or ends, or after the time below without a change by it.')),
        mine ? null : minutesRow(draw),
        h('div', { class: 'btns' }, h('button', { title: mine ? t('Everyone can change it again. Nothing else changes.') : t('Everyone can change it again. If this AI is still working here, changes can get mixed. Nothing else changes.'), onclick: () => unlock([id]) }, t('Remove the lock'))),
      ].filter(Boolean));
    };
    draw();
    const off = on('locks', () => { if (!body.contains(document.activeElement) || document.activeElement.type !== 'text') draw(); });
    return { refresh: () => {}, onClose: off };
  }, { free: true, cls: 'lock-pop' });
}
const minutesRow = (done) => pickRow(t('Ends after'), choices('lock-min', [[10, t('10 min')], [30, t('30 min')], [60, t('60 min')], [180, t('3 hours')], [0, t('No limit')]], S.lockMinutes, async (minutes) => { if (await act('set_lock_minutes', { minutes })) done(); }), t('Applies to the locks of all AIs. Your own locks have no time limit.'));

/** List of the locks in all maps. by: only those of one author */
export function openLockList(anchor, by = null) {
  openPopover(anchor, by ? t('Locks of {name}', { name: whoLabel(by) }) : t('All locks'), (body) => {
    const draw = async () => {
      const mine = by ? locksOf(by) : S.locks, texts = new Map();
      await Promise.all([...new Set(mine.map((l) => l.map))].map(async (map) => { try { for (const l of (await call('list_locks', { map })).locks) texts.set(map + '/' + l.id, l.text); } catch { /* The map was removed */ } }));
      if (!body.isConnected && body.children.length) return;
      body.replaceChildren(...[
        mine.length ? null : h('p', { class: 'muted' }, t('Nothing is locked. Right-click a node to lock it.')),
        ...mine.map((l) => h('div', { class: 'list-row' }, h('button', { class: 'linklike grow', title: t('Show this node') + (l.reason ? '\n' + t('Reason: {reason}', { reason: l.reason }) : ''), onclick: async () => { if (l.map === S.ui.map || await act('open_map', { name: l.map })) act('ui_select', { ids: [l.id] }); } }, texts.get(l.map + '/' + l.id) || l.id),
          h('span', { class: 'muted' }, l.map === S.ui.map ? '' : l.map + ' ', whoLabel(l.by, l.name), l.branch ? t(' (branch)') : '', ' ', fmtDate(l.since)),
          h('button', { class: 'mini', title: t('Remove the lock'), onclick: () => unlock([l.id], l.map) }, '🔓'))),
        h('div', { class: 'lock-min' }, minutesRow(draw)),
      ].filter(Boolean));
    };
    draw();
    const off = on('locks', draw);
    return { refresh: () => {}, onClose: off };
  }, { free: true, cls: 'lock-pop' });
}
/** Button with the number of locks in all maps, or null */
export const lockCountButton = () => (S.locks.length ? h('button', { class: 'mini', 'data-key': 'all-locks', title: tn('{count} locked nodes in all maps. Click to see them.', S.locks.length), onclick: (e) => openLockList(e.currentTarget) }, '🔒', String(S.locks.length)) : null);

on('events', (e) => { if (e?.type === 'lock_bypassed') notify(t('A map file was changed directly, including a node locked by {name}. The app cannot stop such changes. Ctrl+Z undoes it.', { name: whoLabel(e.detail.by, e.detail.name) }), 'warn'); });
