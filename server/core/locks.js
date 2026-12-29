// Locks on nodes and branches: only the owner of a lock (and the AIs that the user allowed) can change them.
// - Reading is always free, and nodes without a lock can be changed by everyone.
// - The user can remove every lock. A lock of the user stays until then. A lock of an AI ends when the AI removes it,
//   when the AI ends, or after some time without a change by this AI.
// - Locks are no part of the map. They are kept in state/locks.json, not in Git and not in the undo history.
// Every change of a map passes through check() before it is saved, so no tool can go around a lock.
import fs from 'node:fs';
import { actorName, oneLine } from '../../shared/model.js';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export const DEFAULT_MINUTES = 30;
export const isAI = (actor) => /^ai(:|$)/.test(String(actor || ''));

/** What a lock protects in a node. Collapsing, comments to AI, results of formulas, and automatic records are free. */
export function contentOf(json, { children = false } = {}) {
  const { children: kids, collapsed, comments, meta, ...rest } = JSON.parse(json);
  const { calc, calcErrors, system, ...m } = meta || {};
  return JSON.stringify([rest, m, children ? kids : null]);
}
/** Parent of each node in a snapshot (server/core/history.js). */
function parentsOf(snap) {
  const up = new Map();
  for (const [id, json] of snap.nodes) for (const c of JSON.parse(json).children) up.set(c, id);
  return up;
}
const within = (up, id, top) => { for (let x = id, i = 0; x && i < 10000; x = up.get(x), i++) if (x === top) return true; return false; };
const textOf = (snap, id) => { try { return oneLine(JSON.parse(snap.nodes.get(id)).text, 40); } catch { return id; } };

/**
 * First lock that a change breaks, or null.
 * locks: locks that the author of the change must respect. prev, next: snapshots. patch: their difference (diffSnap)
 */
export function brokenLock(locks, prev, next, patch) {
  locks = locks.filter((l) => prev.nodes.has(l.id));
  if (!locks.length || !patch?.nodes.length) return null;
  const before = parentsOf(prev), after = parentsOf(next);
  for (const l of locks) {
    if (!next.nodes.has(l.id) || before.get(l.id) !== after.get(l.id)) return { lock: l, id: l.id };
    for (const [id, was] of patch.nodes) {
      const now = next.nodes.get(id) ?? null, own = id === l.id;
      if (!own && !(l.branch && ((was !== null && within(before, id, l.id)) || (now !== null && within(after, id, l.id))))) continue;
      const opts = { children: l.branch };
      if (was === null || now === null || contentOf(was, opts) !== contentOf(now, opts)) return { lock: l, id };
    }
  }
  return null;
}

export function createLocks({ file, changed = () => {}, now = Date.now }) {
  let state = { minutes: DEFAULT_MINUTES, maps: {} };
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); state = { minutes: Number.isFinite(s.minutes) ? s.minutes : DEFAULT_MINUTES, maps: s.maps || {} }; } catch { /* No locks yet */ }
  let savedAt = 0;
  const of = (map) => state.maps[map] || [];
  const all = () => Object.entries(state.maps).flatMap(([map, list]) => list.map((l) => ({ map, ...l })));
  function save(tell = true) {
    for (const m of Object.keys(state.maps)) if (!state.maps[m].length) delete state.maps[m];
    savedAt = now();
    try { fs.writeFileSync(file + '.tmp', JSON.stringify(state)); fs.renameSync(file + '.tmp', file); } catch (err) { console.error('locks:', err.message); }
    if (tell) changed(info());
  }
  const info = () => ({ locks: all(), minutes: state.minutes });
  const mayWrite = (l, actor) => l.by === actor || (l.allow || []).includes(actor);
  const who = (l) => l.name || String(actorName(l.by));
  function refusal(broken, snap) {
    const { lock: l, id } = broken, own = l.id === id;
    const vars = { node: textOf(snap, own || !snap.nodes.has(id) ? l.id : id), who: l.by === 'user' ? t('the user') : who(l), reason: l.reason ? t(' (reason: {reason})', { reason: l.reason }) : '' };
    return localizedError(l.branch && !own ? t('This change was canceled, because it concerns a branch locked by {who}: “{node}”{reason}. Reading is free.', vars) : t('This change was canceled, because “{node}” is locked by {who}{reason}. Reading is free.', vars));
  }
  const removeWhere = (fn) => {
    const gone = [];
    for (const [map, list] of Object.entries(state.maps)) state.maps[map] = list.filter((l) => { const x = fn(l, map); if (x) gone.push({ map, ...l }); return !x; });
    if (gone.length) save();
    return gone;
  };

  return {
    info,
    get minutes() { return state.minutes; },
    list: (map) => of(map).map((l) => ({ ...l })),
    /** Locks that concern this author: those of others, without permission for the author. */
    others: (map, actor) => of(map).filter((l) => !mayWrite(l, actor)),
    /** Throws if the change breaks a lock of someone else. Call it before saving. */
    check(map, prev, next, patch, actor) {
      const broken = brokenLock(this.others(map, actor), prev, next, patch);
      if (broken) throw refusal(broken, prev);
    },
    /** An AI changed a map, so its locks are in use. */
    used(actor) {
      if (!isAI(actor)) return;
      let any = false;
      for (const l of Object.values(state.maps).flat()) if (l.by === actor) { l.at = now(); any = true; }
      if (any && now() - savedAt > 60e3) save(false);
    },
    /** snap: current snapshot of the map. entries: [{ id }] */
    lock(map, snap, { ids, branch = false, reason = '', allow }, actor, name) {
      if (!ids?.length) throw localizedError(t('Specify the nodes to lock'));
      const up = parentsOf(snap);
      for (const id of ids) {
        if (!snap.nodes.has(id)) throw localizedError(t('Node not found: {id}', { id }));
        // Two owners in one branch would block each other
        const clash = of(map).find((l) => l.by !== actor && snap.nodes.has(l.id) && (l.id === id || (l.branch && within(up, id, l.id)) || (branch && within(up, l.id, id))));
        if (clash) throw localizedError(t('“{node}” is already locked by {who}', { node: textOf(snap, clash.id), who: clash.by === 'user' ? t('the user') : who(clash) }));
      }
      const list = of(map).filter((l) => !ids.includes(l.id));
      for (const id of ids) {
        const old = of(map).find((l) => l.id === id);
        const may = actor === 'user' ? (allow ?? old?.allow ?? []).filter(isAI) : [];
        list.push({ id, by: actor, ...(name && actor !== 'user' ? { name } : {}), branch: !!branch, reason: String(reason || '').slice(0, 200), ...(may.length ? { allow: may } : {}), since: old?.since || now(), at: now() });
      }
      state.maps[map] = list;
      save();
      return this.list(map).filter((l) => ids.includes(l.id));
    },
    /** The user removes any lock, an AI only its own. ids omitted: all own locks (for the user: all locks) */
    unlock(map, ids, actor) {
      const hit = of(map).filter((l) => !ids || ids.includes(l.id));
      const foreign = actor === 'user' ? null : hit.find((l) => l.by !== actor);
      if (ids && foreign) throw localizedError(t('Only {who} or the user can remove this lock', { who: foreign.by === 'user' ? t('the user') : who(foreign) }));
      return removeWhere((l, m) => m === map && hit.includes(l) && (actor === 'user' || l.by === actor)).map((l) => l.id);
    },
    setMinutes(n) {
      n = Math.round(Number(n));
      if (!(n >= 0 && n <= 1440)) throw localizedError(t('Enter 0 to 1440 minutes (0 = no time limit)'));
      state.minutes = n; save();
      return n;
    },
    /** AIs that ended. keep: seats that still exist, by: actors whose locks go. */
    release({ by, keep }) {
      const gone = (a) => isAI(a) && (by ? by.includes(a) : !keep.includes(a.replace(/^ai:/, '')));
      // A later AI can get the same name, but not the permission given to this one
      let any = false;
      for (const l of Object.values(state.maps).flat()) if (l.allow?.some(gone)) { l.allow = l.allow.filter((a) => !gone(a)); any = true; }
      const out = removeWhere((l) => gone(l.by));
      if (any && !out.length) save();
      return out;
    },
    /** Locks of AIs that made no change for the set time. */
    expire() { return state.minutes ? removeWhere((l) => isAI(l.by) && now() - l.at > state.minutes * 60e3) : []; },
    /** Remove locks on nodes that no longer exist, for example after a restoration. */
    prune(map, snap) { removeWhere((l, m) => m === map && !snap.nodes.has(l.id)); },
    renameMap(from, to) { if (state.maps[from]) { state.maps[to] = state.maps[from]; if (from !== to) delete state.maps[from]; save(); } },
    dropMap(map) { if (state.maps[map]) { delete state.maps[map]; save(); } },
  };
}
