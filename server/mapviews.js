// Screen state remembered for each map: filters, arrangement, branch filters, analysis, selected files, and others.
// When the map changes, the state of the map that closes is stored and that of the map that opens is restored. A map
// opened for the first time starts without a filter. Used by server/kernel.js.
export const PER_MAP = ['filter', 'sort', 'branchFilters', 'branchFocus', 'selFilter', 'analysis', 'structClosed', 'fileView'];
const pick = (o, keys) => { const out = {}; for (const k of keys) if (o?.[k] !== undefined && o[k] !== null) out[k] = o[k]; return Object.keys(out).length ? out : null; };

/**
 * State of a map opened for the first time: no conditions, but the current way of showing them (display, highlight,
 * combination, form of lists)
 */
export const freshView = (ui) => ({
  filter: pick(ui.filter, ['mode', 'condMode', 'hl', 'hlColor']),
  sort: null, branchFilters: {}, branchFocus: null, selFilter: null,
  analysis: pick(ui.analysis, ['all', 'none']),
  structClosed: [],
  fileView: pick(ui.fileView, ['flat', 'per', 'depth', 'sort']),
});
const viewOf = (ui) => Object.fromEntries(PER_MAP.map((k) => [k, ui[k] ?? null]));

/**
 * Values to apply to the screen state when opening map to. The state of the map that closes goes to views. Opening the
 * same map again changes nothing.
 */
export function switchView(views, ui, to, maps = []) {
  if (ui.map === to) return {};
  if (ui.map) views[ui.map] = viewOf(ui);
  const next = views[to] ? { ...freshView({}), ...views[to] } : freshView(ui);
  for (const name of Object.keys(views)) if (name !== to && !maps.includes(name)) delete views[name]; // Do not keep the state of deleted maps
  return structuredClone(next);
}
/** A map was renamed: move its state to the new name, or for the open map, take the current state */
export function renameView(views, ui, from, to) {
  if (ui.map === from) views[to] = viewOf(ui); else if (views[from]) views[to] = views[from];
  delete views[from];
}
/**
 * Changes from the browser for a map that is no longer open go to the state of that map, not to the current one.
 * Returns the changes for the current screen.
 */
export function routePatch(views, ui, patch, map) {
  if (!map || map === ui.map) return patch;
  const rest = {};
  for (const [k, v] of Object.entries(patch)) {
    if (PER_MAP.includes(k)) { if (views[map]) views[map][k] = v; } else if (k !== 'selection' && k !== 'editing') rest[k] = v;
  }
  return rest;
}
