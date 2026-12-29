// Rules for view-only windows, shared by the browser (app/subwindow.js, app/core.js) and the tests.
// A view-only window can ask the server only for the read tools listed here. A new tool does not pass until it is
// listed, which is the safe default.
export const READ_TOOLS = new Set([
  // Read the map
  'get_map', 'get_outline', 'get_node', 'query_nodes', 'map_summary', 'node_changes', 'list_maps', 'get_show_rules', 'export_data', 'list_locks',
  // Read plugins, settings, and history
  'plugin_list', 'plugin_tools', 'get_launch_settings', 'get_state', 'list_agents', 'get_events', 'get_perf', 'git_status', 'git_history', 'git_diff',
  // Read files, show where they are, and open them. The map does not change, and opening files follows the same
  // permissions as the main window
  'read_image', 'resolve_path', 'shortcut_target', 'open_path', 'launch_path',
  // Read-only tools of plugins
  'deep_entries', 'deep_read', 'deep_search', 'memory_status', 'memory_history', 'browse_originals',
  'list_refs', 'read_ref', 'list_files', 'read_file', 'read_html', 'html_mtime', 'read_link', 'classify_links', 'scan_files', 'similar_nodes', 'list_programs',
]);
/**
 * Reports that the browser sends by itself. A view-only window does not send them and treats them as done, without an
 * error.
 */
export const SILENT_TOOLS = new Set(['plugin_report', 'report_perf', 'touch_folder']);

export const isReadCall = (tool, args) => READ_TOOLS.has(tool === 'plugin_call' ? args?.tool : tool);

/**
 * Name the map of a call where the server would choose the wrong one. Without a name, the server uses the map of the main
 * window, so a view-only window always names the map that it shows. The main window names it only right after switching,
 * while the previous map is still displayed (a duplicated map has the same IDs).
 */
export function withMap(args, { view, shown, open }) {
  const map = shown || open;
  if (!map || (args?.map !== undefined && args.map !== null && args.map !== '')) return args;
  return view || map !== open ? { ...args, map } : args;
}

const each = (n, fn, depth = 0, parents = []) => { fn(n, depth, parents); for (const c of n.children || []) each(c, fn, depth + 1, [...parents, n.id]); };

/**
 * If an operation only folds or unfolds, return the changes [[node ID, folded], …], which a view-only window applies
 * only to itself. Otherwise return null.
 */
export function foldChanges(root, tool, args = {}) {
  if (tool === 'batch') {
    const parts = (args.ops || []).map((o) => foldChanges(root, o.tool, o.args));
    return parts.length && parts.every(Boolean) ? parts.flat() : null;
  }
  if (tool === 'update_node') return Object.keys(args).every((k) => ['id', 'map', 'collapsed'].includes(k)) && 'collapsed' in args ? [[args.id, !!args.collapsed]] : null;
  const out = [];
  if (tool === 'reveal_node') { each(root, (n, _d, parents) => { if (n.id === args.id) for (const id of parents) out.push([id, false]); }); return out; }
  if (tool !== 'set_collapsed') return null;
  if (args.depth !== undefined) each(root, (n, d) => out.push([n.id, d >= args.depth && n.children.length > 0]));
  else if (args.ids?.length) for (const id of args.ids) out.push([id, !!args.collapsed]);
  else each(root, (n, d) => { if (d || !args.collapsed) out.push([n.id, !!args.collapsed && n.children.length > 0]); });
  return out;
}

/**
 * First screen state of a new view-only window: a copy of the main window with the side panels and the AI panel closed.
 * For another map, it starts without conditions.
 */
export function firstViewUI(mainUi, { map, node } = {}) {
  const ui = { ...structuredClone(mainUi || {}), editing: null, wide: null, leftOpen: false, inspectorOpen: false, aiOpen: false };
  if (map && map !== ui.map) Object.assign(ui, otherMapUI(ui, map));
  if (node) ui.selection = [node];
  return ui;
}
/**
 * Values to apply when a view-only window opens another map. Conditions and the selection stay behind, and only the way
 * of showing matches is kept.
 */
export function otherMapUI(ui, map) {
  const f = {};
  for (const k of ['mode', 'condMode', 'hl', 'hlColor']) if (ui.filter?.[k] !== undefined && ui.filter[k] !== null) f[k] = ui.filter[k];
  return { map, selection: [], editing: null, filter: Object.keys(f).length ? f : null, sort: null, branchFilters: {}, branchFocus: null, selFilter: null, analysis: null, structClosed: [], fileView: null };
}
