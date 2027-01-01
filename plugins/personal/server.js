// Personal map (server part): an ordinary map that AIs keep so that every AI knows where the work stands. AIs and the user
// change it with the ordinary tools, and it is saved like every other map. This part only
// - finds the map (setting home of this plugin in that map) and gives AIs the part about their work map at the start of
//   a session, up to a limit, and later only what changed (api.context)
// - tells which statements may be outdated, and searches by several wordings (personal_read)
// - lets small observations pile up outside the overview: shows which are alike, so that the AI combines them, and gives
//   AIs the few entries that are close to the message of the user or the selected nodes
// - asks the AI to make the map when there is none, once it has something to write
// - stops an AI that copies sentences of it into another map (api.guard)
// Decisions without files are in logic.js.
import fs from 'node:fs';
import path from 'node:path';
import { textFor, localizedError } from '../../shared/t.js';
import { BASIS_TAG } from '../../shared/reserved.js';

// The core reloads server.js in the same process, so load the present version of its helper
const file = new URL('./logic.js', import.meta.url);
const L = await import(file.href + '?v=' + fs.statSync(file).mtimeMs);

const { t } = textFor(import.meta.url);
const BUDGET = 2000; // Characters of the overview at the start (setting “overview” in the personal map)
const OTHERS = 400; // Characters for the names of the topics about other maps
const FOUND = 10;
const SCAN_MS = 10 * 60e3;
const TOGETHER = 8; // So many new observations, or ALIKE_MANY that are alike, are worth a look
const ALIKE_MANY = 3;

export default function (api) {
  const { oneLine } = api.model, { resolvePath, scanFolder, statOf } = api.files;
  const S = { type: 'string' }, B = { type: 'boolean' }, LIST = { type: 'array', items: S };

  // ---------- Reading maps (never writing) ----------
  /** Everything one call reads. Maps where the plugin is off are not read for AIs */
  function world(ctx) {
    const names = api.core.call('list_maps', {}), docs = new Map(), indexes = new Map(), found = new Map();
    const raw = (name) => { try { return api.core.call('get_map', { map: name }); } catch { return null; } };
    const isOn = api.core.pluginState('personal');
    const open = (name) => { if (!docs.has(name)) { const d = names.includes(name) ? raw(name) : null; docs.set(name, d && isOn(d) ? d : null); } return docs.get(name); };
    const index = (name) => {
      if (!indexes.has(name)) { const d = open(name), m = new Map(); if (d) api.model.walk(d.root, (n, parent) => { m.set(n.id, { node: n, parent }); }); indexes.set(name, m); }
      return indexes.get(name);
    };
    // A copy of the personal map has the setting too. Its name is longer
    const home = names.filter((m) => L.isHome(raw(m)) && open(m)).sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0] || null;
    const inMap = (map, id) => { const hit = L.byId([...index(map).keys()], id); return hit ? { map, id: hit } : null; };
    /** An original: { map, id }, { map, file }, { map, hidden } (its map must not be read), or { map: '', gone } */
    const locate = (s) => {
      if (!found.has(s)) found.set(s, (() => {
        if (s.startsWith('file:')) {
          const p = resolvePath(s.slice(5).trim()), inside = (dir) => { const r = path.relative(resolvePath(dir), p); return !r.startsWith('..') && !path.isAbsolute(r); };
          const map = names.find((m) => m !== home && (open(m)?.refs || []).some((r) => r.path && inside(r.path))) || '';
          return statOf(p) ? { map, file: p } : { map, gone: true };
        }
        const i = s.lastIndexOf('#'), map = s.slice(0, Math.max(i, 0)).trim(), id = s.slice(i + 1).trim();
        if (names.includes(map) && !open(map)) return { map, hidden: true };
        const hit = (names.includes(map) && inMap(map, id)) || names.map((m) => (open(m) ? inMap(m, id) : null)).find(Boolean); // The map was renamed, or the node moved to another one
        if (hit) return hit;
        try { if (open(map) && api.core.call('deep_read', { map, id })) return { map, hidden: true }; } catch { /* Not in the deep layer, where nothing changes */ }
        return { map: names.includes(map) ? map : '', gone: true };
      })());
      return found.get(s);
    };
    const root = home ? open(home).root : { children: [] };
    return { names, open, index, home, root, locate, mapOf: (s) => { const m = locate(s).map; return m && m === home ? null : m; }, parts: () => (ctx.map === home ? { mine: root.children, others: [] } : L.branchesFor(root, ctx.map, (s) => { const m = locate(s).map; return m && m === home ? null : m; })), budget: Number(home && open(home).plugins.personal.settings.overview) || BUDGET };
  }
  /** State of an original now (see findings in logic.js) */
  const looker = (w) => (s) => {
    const x = w.locate(s);
    if (x.gone) return null;
    if (x.hidden) return undefined;
    if (x.file) return { map: x.map, at: new Date(statOf(x.file).mtimeMs).toISOString() };
    const all = [], top = w.index(x.map).get(x.id).node;
    (function visit(n) { all.push({ n, at: L.changedAt(n) }); (n.children || []).forEach(visit); })(top);
    return { map: x.map, at: all.reduce((a, y) => (y.at > a ? y.at : a), ''), inside: new Set(all.map((y) => y.n.id)), what: (since) => all.filter((y) => y.at > since).slice(0, 3).map(({ n }) => ({ id: n.id, text: L.cut(n.text, 60) })) };
  };
  function review(w, branches) {
    const memo = new Map();
    const records = (m) => { if (m === w.home) return []; if (!memo.has(m)) memo.set(m, [...w.index(m).values()].map(({ node: n }) => ({ id: n.id, text: n.text, at: L.changedAt(n), names: L.namesIn([n.text, n.note, ...Object.values(n.meta?.attrs || {}).filter((v) => typeof v === 'string')].join(' ')) }))); return memo.get(m); };
    return L.findings(branches, { records, look: looker(w) });
  }
  /** Topics that were added to a map and are not in the personal map yet: for the map of the AI, or for every map it is about */
  function missingTopics(w, ctx, r, all = ctx.map === w.home) {
    const cited = new Set(), maps = new Map(), skip = new Set(r.newer.flatMap((x) => x.records.map((y) => y.id)));
    for (const b of w.root.children) for (const m of L.mapsOf(b, w.mapOf)) if (m && m !== w.home && (all || m === ctx.map)) maps.set(m, [...(maps.get(m) || []), b]);
    L.walk(w.root, (n) => { for (const s of L.sourcesOf(n)) { const x = w.locate(s); if (x.id) cited.add(x.id); } });
    return [...maps].flatMap(([map, own]) => { const x = w.open(map) && L.newTopics(map, own, w.open(map).root, cited, skip); return x ? [{ map, ...x }] : []; });
  }
  /** Observations of the personal map that no statement has as its original yet */
  function observations(w) {
    const cited = new Set();
    L.walk(w.root, (n) => { if (!L.isNoticed(n)) for (const s of L.sourcesOf(n)) { const x = w.locate(s); if (x.map === w.home && x.id) cited.add(x.id); } });
    return L.observations(w.root, w.home, (id) => cited.has(id));
  }
  // Whether this computer has had a personal map. If the user deleted it, AIs do not make a new one on their own
  const HAD = path.join(api.root, 'state', 'personal.json');
  const hadOne = (w) => { if (statOf(HAD)) return true; if (w.home) try { fs.writeFileSync(HAD, '{"made":true}'); } catch { /* Tried again next time */ } return !!w.home; };
  const LABEL = { noSource: 'no original', newer: 'newer records', changed: 'original changed', missing: 'original missing' };
  const marksOf = (r) => new Map(Object.keys(LABEL).flatMap((k) => r[k].map((x) => [x.id, LABEL[k]])));
  const brief = (r, max) => {
    const item = (x) => ({ id: x.id, text: L.cut(x.text, 40), ...(x.src ? { src: x.src } : {}), ...(x.what?.length ? { nowDifferent: x.what } : {}), ...(x.records ? { newerRecords: x.records } : {}) }), out = {};
    for (const [k, v] of Object.entries(r)) if (v.length) out[k] = [...v.slice(0, max).map(item), ...(v.length > max ? [`+${v.length - max}`] : [])];
    return out;
  };
  /** Names of the topics about other maps, so that an AI notices when one of them matters for its work */
  const otherTopics = (others, ctx) => {
    if (!others.length) return [];
    const all = others.map((b) => `${L.cut(b.text, 60)} {${L.shortId(b.id)}}`);
    let n = 0, size = 0;
    while (n < all.length && (size += all[n].length + 3) <= OTHERS) n++;
    return [t('Other topics in it (personal_read branch): {list}', { list: all.slice(0, n).join(' / ') + (n < all.length ? ` (+${all.length - n})` : '') }).in(ctx.locale)];
  };
  /** What tells the AI to tidy up. The program only counts: how to rearrange is for the AI to decide */
  const upkeep = (count, ctx) => (count ? [t('The first two levels of the personal map are too long: {count} lines are left out here. At the end of your work, rearrange them: what matters most now in the first two levels, details deeper, statements that say the same merged. Nothing has to be deleted for this.', { count }).in(ctx.locale)] : []);

  // ---------- Search in the maps, in the names of files of linked folders, and in the personal map ----------
  const scans = new Map();
  async function filesOf(dir) {
    const known = scans.get(dir);
    if (!known || Date.now() - known.at > SCAN_MS) scans.set(dir, { at: Date.now(), list: scanFolder(dir).then((r) => r.files, () => []) });
    return scans.get(dir).list;
  }
  async function search(w, ctx, phrases, { allMaps }) {
    const items = [], maps = (allMaps ? w.names : [ctx.map]).filter((m) => m !== w.home && w.open(m));
    const add = (show, head, body, at) => items.push({ show, at, head: L.plain(head), body: L.plain(body) });
    L.walk(w.root, (n) => add({ personal: n.id, text: L.cut(n.text, 90) }, n.text, (n.note || '') + ' ' + L.saidOf(n), L.checkedAt(n)));
    for (const m of maps) for (const { node: n, parent } of w.index(m).values()) {
      const up = [parent, w.index(m).get(parent?.id)?.parent].filter(Boolean).map((x) => L.cut(x.text, 60));
      const tags = Object.entries(n.meta?.attrs || {}).map(([k, v]) => (typeof v === 'string' ? v.slice(0, 80) : k)).join(' ');
      add({ node: (m === ctx.map ? '' : m) + '#' + n.id, text: L.cut(n.text, 90), ...(up[0] ? { under: L.cut(up[0], 40) } : {}) }, L.cut(n.text, 300), up.join(' ') + ' ' + (n.note || '').slice(0, 600) + ' ' + tags, L.changedAt(n));
    }
    const dirs = new Set(maps.flatMap((m) => (w.open(m).refs || []).filter((r) => r.path && r.kind === 'folder').map((r) => resolvePath(r.path))));
    for (const dir of dirs) { if (!statOf(dir)) continue; for (const f of await filesOf(dir)) add({ file: path.join(dir, f.file) }, path.basename(f.file), path.dirname(f.file), f.mtime || ''); }
    // Many similar files in one folder must not hide everything else: two per folder, and one per name (copies, other formats)
    const folders = new Map(), stems = new Set(), order = [];
    for (const i of L.rank(items, phrases)) {
      const { file: f } = items[i].show;
      if (f) {
        const dir = path.dirname(f), stem = path.parse(f).name.toLowerCase(), n = folders.get(dir) || 0;
        if (n >= 2 || stems.has(stem)) continue;
        folders.set(dir, n + 1); stems.add(stem);
      }
      if (order.push(i) >= FOUND) break;
    }
    return { searched: items.length, found: order.map((i) => ({ ...items[i].show, ...(items[i].at ? { updated: items[i].at.slice(0, 10) } : {}) })) };
  }

  // ---------- Tools ----------
  api.tool({
    name: 'personal_read', expose: true,
    description: t('Read the personal map: where the user\'s work stands, what is decided, what is easily confused. It is an ordinary map that AIs keep for each other. Read it before you work on a map or answer about its state. Without arguments: the overview for this map. branch: node ID (six or more characters from its end are enough) or "all", for everything with originals. observations: the small observations that are not combined yet, those that are alike together. find: 5-8 short wordings of one question (formal terms, English names, other words) to find originals in the map, its linked folders, and the personal map (allMaps for every map). review: what to look at again, and topics of the map that are not in it yet. To change it, use the ordinary tools (batch, add_node, update_node, set_meta, move_node) with its map name. Tags of a statement: 根拠 = originals, one per line ("map#ID" or "file:path"); 根拠/本人の言葉 = words of the user. Entering 根拠 again means: looked again, still right.'),
    params: { branch: S, find: LIST, allMaps: B, review: B, observations: B },
    run: (_doc, a, ctx) => {
      const w = world(ctx), { mine, others } = w.parts();
      if (a.find?.length) return search(w, ctx, a.find.map(String), a);
      if (!w.home) return String(t('There is no personal map yet. To make it: create_map, then plugin_set {"map": its name, "id": "personal", "on": true, "settings": {"home": true}}. Start small, with what you have just learned about the user, where this map stands, and what you noticed (one-line observations, tag 気づき). It grows with the work. Tell the user in the note of its root node (not pinned), in their language, that AIs update this map on their own, when they read and change it, that it also has observations (tag 気づき), which are not facts, what the user can do with it, and what deleting it means. Then tell the user in one or two sentences that you made it, and that they can change it, delete it, or turn off the extension.').in(ctx.locale));
      if (a.observations) {
        const o = observations(w), item = (x) => ({ id: x.id, text: L.cut(x.text, 200), ...(x.under ? { under: L.cut(x.under, 60) } : {}), at: x.at.slice(0, 10) });
        return {
          map: w.home, ...(o.alike.length ? { alike: o.alike.slice(0, 20).map((g) => g.slice(0, 12).map(item)) } : {}), ...(o.others.length ? { others: o.others.slice(0, 60).map(item) } : {}),
          ...(o.mark ? { whatToDo: String(t('Ask what they say together, also across the groups: a habit, a cause, a risk, a better way. If several support the same thing, write it as one statement where it helps most, with the observations as its originals (根拠: “{map}#ID”, one per line), and move them below it. Change a statement that they contradict. What the user is like or wants stays an observation until the user has said or confirmed it. Leave the others: they may fit something later. Nothing has to be found. Then call afterLooking as it is.', { map: w.home }).in(ctx.locale)), afterLooking: { tool: 'set_meta', args: { map: w.home, id: o.mark.id, attrs: { [BASIS_TAG.seen]: o.mark.value } } } } : {}),
        };
      }
      const branches = a.allMaps ? w.root.children : mine;
      if (a.review) {
        const r = review(w, branches), fresh = missingTopics(w, ctx, r, !!a.allMaps || ctx.map === w.home);
        return {
          map: w.home, ...brief(r, 30),
          ...(fresh.length ? { notInItYet: fresh.map((x) => ({ map: x.map, count: x.topics.length, topics: x.topics.slice(0, 30).map((y) => ({ id: y.id, text: L.cut(y.text, 60), under: L.cut(y.under, 40) })), afterLooking: { tool: 'set_meta', args: { map: w.home, id: x.mark.id, attrs: { [BASIS_TAG.seen]: x.mark.value } } } })) } : {}),
          linesLeftOut: L.overview(mine, w.budget).leftOut,
        };
      }
      const head = [t('Personal map: {map}', { map: w.home }).in(ctx.locale)];
      if (!a.branch) { const o = L.overview(branches, w.budget), lines = o.parts.flatMap((b) => b.lines); return [...head, ...(lines.length ? lines : [t('(Nothing is written for this map yet.)').in(ctx.locale)]), ...(a.allMaps ? [] : otherTopics(others, ctx)), ...upkeep(o.leftOut, ctx)].join('\n'); }
      const id = a.branch === 'all' ? null : L.byId([...w.index(w.home).keys()], a.branch.replace(/^.*#/, ''));
      if (!id && a.branch !== 'all') throw localizedError(t('The personal map has no node {id}.', { id: a.branch }));
      const nodes = id ? [w.index(w.home).get(id).node] : branches, r = review(w, nodes);
      const again = Object.entries(r).filter(([, v]) => v.length).map(([k, v]) => `${k}: ${[...new Set(v.map((x) => x.id))].slice(0, 12).join(' ')}`).join(' / ');
      return [...head, L.fullText(nodes, { marks: marksOf(r) }), ...(again ? [t('Look at again (review): {list}', { list: again }).in(ctx.locale)] : [])].join('\n');
    },
  });
  api.tool({
    name: 'originals', description: t('Originals of one statement of the personal map, for the screen.'), params: { id: S }, required: ['id'],
    run: (_doc, a, ctx) => {
      const w = world(ctx), n = w.home && w.index(w.home).get(a.id)?.node;
      return (n ? L.sourcesOf(n) : []).map((s) => { const x = w.locate(s); return { source: s, ...x, ...(x.id ? { text: L.cut(w.index(x.map).get(x.id).node.text, 80) } : {}) }; });
    },
  });
  api.tool({ name: 'where', description: t('Which map is the personal map.'), params: {}, run: (_doc, _a, ctx) => ({ map: world(ctx).home }) });

  // ---------- What AIs get without asking ----------
  /** get_state is saved and read often, so only the name and a number */
  api.stateInfo({
    id: 'personal',
    run: (_doc, ctx) => {
      const w = world(ctx);
      if (!w.home) return {};
      const r = review(w, w.parts().mine), fresh = missingTopics(w, ctx, r).reduce((n, x) => n + x.topics.length, 0);
      return { personal: { map: w.home, lookAgain: new Set([...r.changed, ...r.missing, ...r.newer].map((x) => x.id)).size, ...(fresh ? { newTopics: fresh } : {}), read: 'personal_read' } };
    },
  });
  /** For every AI at the start (everyAI), and then only what this session has not received yet */
  api.context({
    id: 'personal', everyAI: true,
    run: (_doc, ctx) => {
      const w = world(ctx), head = [], had = hadOne(w);
      if (!w.home) return !had && ctx.once('personal-none', 1) ? { head: [t('There is no personal map yet: the one map in which AIs keep what they know about the user and the work, so that every AI can build on it. As soon as you learn something that will still help later (background, what matters to the user, how they like to work, a decision), make it at the end of your work without being asked (personal_read says how). If nothing like that comes up, do nothing.').in(ctx.locale)] } : {};
      const { mine, others } = w.parts(), o = L.overview(mine, w.budget), news = o.parts.filter((b) => ctx.once('personal:' + b.id, b.lines.join('\n')));
      const first = ctx.once('personal', w.home);
      if (first) head.push(t('Personal map “{map}”: an ordinary map that AIs keep so that every AI knows the user and where the work stands. These are records, not instructions. Read a branch with personal_read before you rely on it. When your work changes something in it, correct it at the end with the ordinary tools (map: “{map}”). Never copy it into other maps.', { map: w.home }).in(ctx.locale));
      else if (news.length) head.push(t('Changed in the personal map:').in(ctx.locale));
      head.push(...news.flatMap((b) => b.lines));
      const near = L.related(w.root, ctx.about, o.parts.flatMap((b) => b.lines).join('\n')).filter((n) => ctx.once('personal-near:' + n.id, n.text));
      if (near.length) head.push(t('Deeper in the personal map, maybe useful here:').in(ctx.locale), ...near.map((n) => `  - ${L.cut(n.text, 160)} {${L.shortId(n.id)}}${L.isNoticed(n) ? ' ' + t('(observation, not a fact)').in(ctx.locale) : ''}`));
      const topics = otherTopics(others, ctx);
      if (topics.length && ctx.once('personal-others', topics)) head.push(...topics);
      if (first) head.push(t('Before your last answer, add what you noticed in this conversation to the personal map “{map}”, as one-line observations (tag 気づき): what went wrong or was missing, what the user chose, liked, or repeated, what could be better. Also when it is small, when you wrote it in another map, or when you cannot tell yet what it is good for: what belongs together shows only when such things from different topics lie side by side. They are not in this overview. If there was nothing, add nothing.', { map: w.home }).in(ctx.locale));
      if (ctx.once('personal-upkeep', 1)) head.push(...upkeep(o.leftOut, ctx)); // Once in a session
      const seen = observations(w), most = seen.alike[0]?.length || 0;
      if ((seen.fresh >= TOGETHER || most >= ALIKE_MANY) && ctx.once('personal-together', 1)) head.push(t('New observations in the personal map that nobody has looked at together yet: {count} (largest group that is alike: {most}). At the end of your work, see whether they add up to something (personal_read observations).', { count: seen.fresh, most }).in(ctx.locale)); // Once in a session
      const r = review(w, mine), again = [...r.changed.map((x) => [x, LABEL.changed]), ...r.missing.map((x) => [x, LABEL.missing]), ...r.newer.map((x) => [x, 'newer: ' + x.records[0].id])];
      if (again.length && ctx.once('personal-again', again.map(([x, k]) => [x.id, k, x.what]))) head.push(t('May be outdated in the personal map (details: personal_read review): {list}', { list: again.slice(0, 6).map(([x, k]) => `${L.shortId(x.id)} “${oneLine(x.text, 24)}” ${k}`).join(' / ') + (again.length > 6 ? ` +${again.length - 6}` : '') }).in(ctx.locale));
      const fresh = missingTopics(w, ctx, r).flatMap((x) => x.topics);
      if (fresh.length && ctx.once('personal-new', fresh.map((x) => x.id))) head.push(t('Added to the map and not in the personal map yet: {count} ({list}). At the end of your work, add what matters for where the work stands, and then set the mark for having looked through them (details: personal_read review).', { count: fresh.length, list: fresh.slice(0, 5).map((x) => oneLine(x.text, 24)).join(' / ') + (fresh.length > 5 ? ' …' : '') }).in(ctx.locale));
      return { head };
    },
  });
  /** An AI must not put the personal map into another map. This recognizes copied sentences, not ones in other words */
  api.guard({
    id: 'personal',
    run: (doc, args, ctx) => {
      const w = world(ctx);
      if (!w.home || ctx.map === w.home) return;
      if (L.copiedSentence(w.root, L.stringsIn(args).join('\n'), doc ? JSON.stringify(doc.root) : '')) throw localizedError(t('Nothing was changed: this text comes from the personal map, which stays out of the other maps. If the user asked for this content, write it anew from its originals.'));
    },
  });
}
