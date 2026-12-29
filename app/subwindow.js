// Kind of this window: main (the ordinary screen), view-only (?window=view), or AI-only (?window=ai).
// A view-only window keeps its screen state (map, selection, filter, position, collapsing) to itself and does not send
// it
// to the server.
// sessionStorage keeps it across reloads and drops it when the window closes. For opening and returning, see
// app/windows.js
import { firstViewUI } from '/shared/viewonly.js';

const q = new URLSearchParams(location.search), kind = q.get('window');
/** AI shown by an AI-only window (seat ID), or null in other windows */
export const SEAT = kind === 'ai' ? q.get('seat') : null;
export const IS_VIEW = kind === 'view', IS_AI = kind === 'ai', IS_MAIN = !IS_VIEW && !IS_AI;
document.documentElement.classList.toggle('win-view', IS_VIEW);
document.documentElement.classList.toggle('win-ai', IS_AI);

const KEY = 'mindmap.viewwin', id = q.get('id') || '';
let kept = null, timer = 0;
if (IS_VIEW) { try { const k = JSON.parse(sessionStorage.getItem(KEY)); if (k?.id === id) kept = k; } catch { /*  Start fresh if nothing is kept */ } }
const folds = kept?.folds || {}; // Map name → { node ID: collapsed } (only what was opened or closed in this window)
let ui = kept?.ui || null;
const save = () => { clearTimeout(timer); timer = 0; try { sessionStorage.setItem(KEY, JSON.stringify({ id, ui, folds })); } catch { /*  Works without it */ } };
const saveSoon = () => { if (!timer) timer = setTimeout(save, 400); };
addEventListener('pagehide', () => { if (IS_VIEW && ui) save(); });

/** Screen state of the view-only window (used again after reconnecting). focus: node to show on first opening */
export function viewUI(mainUi) {
  const first = !ui, node = first ? q.get('node') : null;
  if (first) { ui = firstViewUI(mainUi, { map: q.get('map'), node }); saveSoon(); }
  return { ui, focus: node };
}
export const keepViewUI = saveSoon;
/** Apply the collapsing of this window to a map that arrived */
export function applyFolds(map, root) {
  const f = folds[map];
  if (!f) return;
  const visit = (n) => { if (n.id in f) n.collapsed = f[n.id]; (n.children || []).forEach(visit); };
  visit(root);
}
export function setFolds(map, list) { const f = (folds[map] ||= {}); for (const [nid, v] of list) f[nid] = v; saveSoon(); }
