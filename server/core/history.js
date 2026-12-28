// Undo and redo history that keeps only the previous form of changed nodes.
// Keeping a full copy of the map for each of up to 200 changes could take hundreds of MB for a large map.
// Snapshot: the map divided into the text of each node and the text of the map itself without the node tree.
// nodes: Map(node ID → JSON of the node, with children as a list of IDs), top: JSON of the map itself (root is the ID
// of the root node)
// Patch: the previous form of what changed since the last snapshot. { nodes: [[ID, previous JSON, or null if it did
// not exist]…], top?: previous JSON }
// Applying a patch to the current snapshot returns to the state before the change. The forms replaced by it make up
// the inverse patch, used for redo.
// Because it restores node by node, changes by others or plugins to other nodes stay (a node changed by both returns
// to its previous form).

/** Take a snapshot of the map */
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export function snapshot(doc) {
  const nodes = new Map();
  (function rec(n) {
    nodes.set(n.id, JSON.stringify({ ...n, children: n.children.map((c) => c.id) }));
    for (const c of n.children) rec(c);
  })(doc.root);
  return { nodes, top: JSON.stringify({ ...doc, root: doc.root.id }) };
}

/** Patch from the previous to the next snapshot (previous forms), or null if nothing changed */
export function diffSnap(prev, next) {
  const nodes = [];
  for (const [id, json] of next.nodes) { const p = prev.nodes.get(id); if (p !== json) nodes.push([id, p ?? null]); }
  for (const [id, json] of prev.nodes) if (!next.nodes.has(id)) nodes.push([id, json]);
  const topChanged = prev.top !== next.top;
  if (!nodes.length && !topChanged) return null;
  return { nodes, ...(topChanged ? { top: prev.top } : {}) };
}

/** Apply a patch to a snapshot. Returns { snap (after applying), inverse (the forms before, as the inverse patch) } */
export function applyPatch(snap, patch) {
  const nodes = new Map(snap.nodes);
  const inv = [];
  for (const [id, json] of patch.nodes) {
    inv.push([id, nodes.get(id) ?? null]);
    if (json === null) nodes.delete(id); else nodes.set(id, json);
  }
  const inverse = { nodes: inv, ...(patch.top !== undefined ? { top: snap.top } : {}) };
  return { snap: { nodes, top: patch.top !== undefined ? patch.top : snap.top }, inverse };
}

/** Build the map (JSON data) from a snapshot, keeping the order of the properties so that the file contents stay the same */
export function buildDoc(snap) {
  const doc = JSON.parse(snap.top);
  const build = (id) => {
    const json = snap.nodes.get(id);
    if (json === undefined) return null; // Skip missing children, so that a damaged history does not stop the app
    const n = JSON.parse(json);
    n.children = n.children.map(build).filter(Boolean);
    return n;
  };
  doc.root = build(doc.root);
  if (!doc.root) throw localizedError(t('Could not reconstruct the root node from undo history'));
  return doc;
}

/** Whether a plugin (automation) made the change. Such changes are not undone by the user (actor is "plugin:name") */
export const isPluginActor = (actor) => typeof actor === 'string' && actor.startsWith('plugin:');
