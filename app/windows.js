// Opens other windows and exchanges messages with the main window.
// - View-only window: shows another map, place, or view side by side. Editing and requests to AI go to the main window
// through "Open in main".
// - AI-only window: shows the conversation with one AI large on another screen, one window for each AI. The main window
// does not show the terminal of that AI meanwhile (a terminal has only one width, so it appears in only one place).
// Windows open with noopener to run separately, so a slow view-only window does not hold up the main window. They
// communicate through BroadcastChannel (within the same browser)
import { S, emit, notify, callMain, VIEW_NOTE } from '/app/core.js';
import { IS_VIEW, IS_AI, IS_MAIN, SEAT } from '/app/subwindow.js';
import { textFor } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);

const ch = new BroadcastChannel('mindmap.windows');
const post = (type, seat) => ch.postMessage({ type, seat });
const open = (params, w, height) => window.open('/?' + new URLSearchParams(params), '_blank', `popup,noopener,width=${w},height=${height}`);

// ---------- View-only window ----------
/** Open a view-only window. map: the current map if omitted. node: the node to show first */
export function openViewWindow({ map = S.ui.map, node } = {}) {
  open({ window: 'view', id: Math.random().toString(36).slice(2, 10), map, ...(node ? { node } : {}) }, Math.min(1200, Math.round(screen.availWidth * 0.6)), Math.min(900, Math.round(screen.availHeight * 0.85)));
}
let toldAt = 0;
/** In a view-only window, show a hint and return true (call it first wherever editing starts). Leaves time between hints */
export function blockEdit() {
  if (!IS_VIEW) return false;
  if (Date.now() - toldAt > 4000) { toldAt = Date.now(); notify(VIEW_NOTE, 'info'); }
  return true;
}
let mainHere = null;
/** Open the nodes selected in the view-only window in the main window (or a new window if there is no main window) */
export async function openInMain() {
  const map = S.ui.map, ids = (S.ui.selection || []).filter((id) => S.index.has(id) && !S.deepIds.has(id));
  const alive = new Promise((r) => { mainHere = () => r(true); setTimeout(() => r(false), 500); });
  post('main?');
  try {
    if (S.mainUi?.map !== map) await callMain('open_map', { name: map });
    if (ids.length) await callMain('ui_select', { ids });
  } catch (err) { notify(err.message, 'error'); return; }
  if (await alive) notify(ids.length ? tn('Selected {count} nodes in the main window', ids.length) : localized('Opened this map in the main window'), 'success');
  else window.open('/', '_blank', 'noopener');
}

// ---------- AI-only windows, one for each AI ----------
const away = new Map(); // Seat ID of an AI in another window -> timer that returns it if its window is gone
let gaveBack = false;
/** Whether the terminal of this AI is shown in another window */
export const aiAway = (seat) => (IS_AI ? gaveBack || seat !== SEAT : away.has(seat));
function setAway(seat, on) {
  clearTimeout(away.get(seat));
  if (away.has(seat) === on) return;
  if (on) away.set(seat, 0); else away.delete(seat);
  emit('ai-window', { seat, away: on });
}
export function openAIWindow(seat) {
  if (!seat || away.has(seat)) return;
  open({ window: 'ai', seat }, 900, Math.min(1000, Math.round(screen.availHeight * 0.9)));
}
/** Return the terminal of an AI to the main window (from either window) */
export function bringAIBack(seat) {
  if (IS_AI) { giveBack(); return; }
  if (!away.has(seat)) return;
  post('ai-close', seat);
  setAway(seat, false);
}

/** Close the AI-only window. If the browser does not allow that, ask the user to close it */
function giveBack() {
  gaveBack = true; post('ai-back', SEAT); window.close();
  setTimeout(() => notify(localized('AI returned to the main window. You can close this window.'), 'info'), 500);
}
ch.onmessage = ({ data: { type, seat } }) => {
  if (IS_MAIN) {
    if (type === 'main?') post('main!');
    else if (type === 'ai-here') setAway(seat, true);
    else if (type === 'ai-back') setAway(seat, false);
    else if (type === 'ai-gone' && away.has(seat)) { clearTimeout(away.get(seat)); away.set(seat, setTimeout(() => setAway(seat, false), 3000)); } // After a reload, ai-here arrives right away
  } else if (IS_AI) {
    if (type === 'ai?' && !gaveBack) post('ai-here', SEAT);
    else if (type === 'ai-close' && seat === SEAT) giveBack();
  } else if (type === 'main!') mainHere?.();
};
if (IS_MAIN) post('ai?');
if (IS_AI) { post('ai-here', SEAT); addEventListener('pagehide', () => post('ai-gone', SEAT)); }
