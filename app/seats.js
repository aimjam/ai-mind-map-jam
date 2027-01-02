// The AIs at work (server/seats.js): list in the AI panel, adding and ending AIs, the map of each AI, and notices
import { S, on, send, act, h, notify } from '/app/core.js';
import { openPopover, closePicker } from '/app/pickers.js';
import { askConfirm } from '/app/dialog.js';
import { openLockList, locksOf } from '/app/locks.js';
import { aiAway, openAIWindow, bringAIBack } from '/app/windows.js';
import { SHELL_LABEL } from '/shared/reserved.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);

export const isShell = (kind) => kind === 'shell';
export function kindLabel(kind) {
  const label = S.config.agents?.[kind]?.label;
  return isShell(kind) && ['Shell', SHELL_LABEL].includes(label) ? t('Shell') : label || kind;
}
/** The AI with this ID, or the first one of this kind (plugins may pass a kind such as "claude"). */
export const seatOf = (id) => S.seats.find((s) => s.id === id) || S.seats.find((s) => !s.external && s.kind === id) || null;
/** AIs in built-in terminals, which can receive requests from the screen. */
export const ownSeats = () => S.seats.filter((s) => !s.external);
export const seatName = (id) => { const s = seatOf(id); return s ? (isShell(s.kind) && s.id === 'shell' ? kindLabel('shell') : s.name) : id; };

/** Start another AI of this kind. The server then shows it in the AI panel. */
export const openSeat = (kind, map) => send({ type: 'seat', op: 'open', kind, map });
/** Buttons that start an AI, one for each kind in config.json. */
export function kindButtons(map = () => null, done = () => {}) {
  return h('div', { class: 'btns' }, Object.keys(S.config.agents || {}).map((kind) => h('button', { 'data-key': 'ai-kind-' + kind, onclick: () => { openSeat(kind, map()); done(); } }, kindLabel(kind))));
}
/** Map of an AI: '' = the map on the screen when it is asked. */
function mapSelect(value, pick, now = '') {
  const follow = !value && now && now !== S.ui.map ? t('Working on: {map}', { map: now }) : t('Map on the screen');
  return h('select', { class: 'seat-map', title: t('Map on which this AI works. “Map on the screen” means the one that is open when you send a request. It stays on that map until your next request, even if you open another one. Choose a map to keep the AI there.'), onclick: (e) => e.stopPropagation(), onchange: (e) => pick(e.target.value || null) },
    h('option', { value: '', selected: !value }, follow), S.maps.map((m) => h('option', { value: m, selected: m === value }, '📌 ' + m)));
}
/** Main panel and detached window both change the assignment of this exact seat. */
export function seatMapSelect(s) {
  return mapSelect(s.map, (map) => send({ type: 'seat', op: 'map', id: s.id, map }), s.work);
}
export function openAddAI(anchor) {
  let map = null;
  openPopover(anchor, t('Add an AI'), (body) => {
    const draw = () => body.replaceChildren(
      h('p', { class: 'muted' }, t('Choose a kind to start another AI. You can add any number, also of the same kind. The others keep working. Each AI uses your plan or tokens only when you ask it something.')),
      h('label', { class: 'check' }, t('Map'), mapSelect(map, (m) => { map = m; })),
      kindButtons(() => map, closePicker));
    draw();
    return () => {};
  }, { free: true, cls: 'seat-pop' });
}
/** End an AI after asking. */
export async function endSeat(s) {
  const n = locksOf('ai:' + s.id).length;
  if (!s.ended && !(await askConfirm(t('End {name}', { name: seatName(s.id) }), [
    t('What happens: the conversation with this AI ends, also if it is working now.') + (n ? ' ' + tn('Its {count} locks are removed.', n) : ''),
    t('What does not happen: maps, and changes already made, stay as they are. Other AIs keep working.'),
    t('Undo: with Claude, /resume reopens the conversation in a new terminal.')].join('\n\n'), t('End this AI')))) return;
  bringAIBack(s.id);
  send({ type: 'seat', op: 'close', id: s.id });
}

const stateText = (s) => (s.ended ? t('Ended') : s.busy ? t('Working') : t('Waiting'));
/** Rows of the list. pick(id): show the terminal of this AI */
export function seatRows(current, pick) {
  return S.seats.map((s) => {
    const locks = locksOf('ai:' + s.id).length, away = !s.external && aiAway(s.id);
    return h('div', { class: 'seat' + (s.id === current ? ' on' : '') + (s.external ? ' outside' : ''), 'data-seat': s.id, title: s.external ? t('This AI runs outside the app, for example in an editor. Talk to it there.') : '', onclick: () => { if (!s.external) pick(s.id); } },
      h('i', { class: 'seat-dot' + (s.ended ? ' ended' : s.busy ? ' busy' : ''), title: stateText(s) }),
      h('button', { class: 'seat-name', disabled: s.external }, seatName(s.id)),
      h('span', { class: 'seat-state' }, s.external ? t('outside the app') : stateText(s)),
      seatMapSelect(s),
      locks ? h('button', { class: 'mini', 'data-key': 'seat-locks-' + s.id, title: tn('{count} nodes locked by this AI. Click to see them.', locks), onclick: (e) => { e.stopPropagation(); openLockList(e.currentTarget, 'ai:' + s.id); } }, '🔒', String(locks)) : null,
      s.external ? null : away
        ? h('button', { class: 'mini', title: t('Return this AI to the main window. It keeps running.'), onclick: (e) => { e.stopPropagation(); bringAIBack(s.id); } }, '↩')
        : h('button', { class: 'mini', title: t('Move this AI to its own window. It keeps running.'), onclick: (e) => { e.stopPropagation(); openAIWindow(s.id); } }, '⧉'),
      s.external ? null : h('button', { class: 'mini', title: t('End this AI and remove it from the list'), onclick: (e) => { e.stopPropagation(); endSeat(s); } }, '✕'));
  });
}

/** An AI works on a map that is not on the screen. The screen stays, and a notice offers to go there. */
on('ai-elsewhere', ({ seat, map, ids }) => notify(t('{name} is working on the map “{map}”', { name: seatName(seat), map }), 'info', {
  key: 'elsewhere-' + seat, label: t('Show'),
  run: async () => { if (await act('open_map', { name: map }) && ids?.length) act('ui_select', { ids }); },
}));
