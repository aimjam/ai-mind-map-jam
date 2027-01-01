// Personal map, pure part (no files, no clock): which map it is, which part belongs to a map, text for the AI, findings,
// search, and copies.
// The personal map is an ordinary map (setting home of this plugin), changed with the ordinary tools by AIs and the user.
// The AI decides its contents and structure. The program only reads four tags on its nodes:
//   BASIS_TAG.source = originals, one per line: "<map>#<node ID>" (the end of an ID is enough) or "file:<path>"
//   BASIS_TAG.said   = words of the user
//   BASIS_TAG.seen   = on a main branch: until when the AI looked through a map for new topics, one per line: "<map>#<date>"
//   NOTICED_TAG      = an observation of an AI: small, not a fact. Any number may pile up, because the overview leaves them
//                      out. The program shows which are alike, the AI combines them into a statement (with them as its
//                      originals), and the ones close to the work at hand reach the AI (related)
// When a statement was last checked follows from the history of its node, so nothing else has to be stored.
import { BASIS_TAG, NOTICED_TAG } from '../../shared/reserved.js';

const SRC = BASIS_TAG.source, SAID = BASIS_TAG.said, SEEN = BASIS_TAG.seen;
export const isHome = (doc) => doc?.plugins?.personal?.settings?.home === true;
export const cut = (s, n) => { const c = [...String(s ?? '').replace(/\s+/g, ' ').trim()]; return c.length > n ? c.slice(0, n).join('') + '…' : c.join(''); };
export function walk(node, fn) { for (const c of node.children || []) { fn(c, node); walk(c, fn); } }
export const countNodes = (node) => { let n = 0; walk(node, () => { n++; }); return n; };
const attrsOf = (n) => n.meta?.attrs || {};
const textOf = (v) => (v === undefined || v === null || v === true ? '' : [].concat(v).join('\n'));
export const sourcesOf = (n) => textOf(attrsOf(n)[SRC]).split('\n').map((x) => x.trim()).filter(Boolean);
export const isNoticed = (n) => attrsOf(n)[NOTICED_TAG] !== undefined;
export const saidOf = (n) => textOf(attrsOf(n)[SAID]).trim();
/** IDs in the overview are short. At least six characters from the end identify a node */
export const shortId = (id) => id.slice(-6);
export const byId = (ids, id) => { if (ids.includes(id)) return id; const hits = id.length >= 6 ? ids.filter((x) => x.endsWith(id)) : []; return hits.length === 1 ? hits[0] : null; };

// ---------- Dates, from the history of a node (touch in shared/model.js) ----------
/** Date of the last entry in the history whose kind of change counts. Only the newest entries exist, so otherwise the oldest of them */
function dateWhere(n, counts) {
  const sys = n.meta?.system || {}, list = sys.history || [];
  for (let i = list.length - 1; i >= 0; i--) if (String(list[i].change).split('+').some(counts)) return list[i].at;
  return list[0]?.at || sys.updatedAt || '';
}
const LOOKS = new Set(['move', 'style', 'side', 'vector', 'linkPinned', 'notePinned', 'textPinned']);
/** When the contents of an original changed. Its place and its looks do not count */
export const changedAt = (n) => dateWhere(n, (c) => !LOOKS.has(c));
const setsSource = (c) => c.startsWith('attrs:') && c.replaceAll(SEEN, '').includes(SRC);
/** When a statement was last compared with its originals: written, reworded, or its originals entered again. Moving it does not count */
export const checkedAt = (n) => dateWhere(n, (c) => ['create', 'text', 'note', 'split', 'merge'].includes(c) || setsSource(c));
/** When the originals were entered again after writing: the AI looked at newer records too, and the statement is still right */
const confirmedAt = (n) => (n.meta?.system?.history || []).filter((x) => String(x.change).split('+').some(setsSource)).pop()?.at || '';

// ---------- Which part belongs to a map, and its text for the AI ----------
/** mapOf(source) → name of the map of an original, '' if it is unknown, or null for the personal map itself, which says nothing about the map */
export function mapsOf(node, mapOf) { const out = new Set(sourcesOf(node).map(mapOf)); walk(node, (n) => { for (const s of sourcesOf(n)) out.add(mapOf(s)); }); out.delete(null); return out; }
/** Main branches about this map first, then those about no map in particular. others = about other maps */
export function branchesFor(root, map, mapOf) {
  const own = [], general = [], others = [];
  for (const b of root.children || []) { const m = mapsOf(b, mapOf); (m.has(map) ? own : m.size ? others : general).push(b); }
  return { mine: [...own, ...general], others };
}

/**
 * The first levels, which every AI gets at the start of its work, within the budget (characters): all main branches, then
 * the level below, then the third level while there is room, one main branch after the other. In each step, every parent
 * in turn shows one more line, and (+n) says how many it does not show. Lines of the third level have no ID, because
 * reading their parent shows them. leftOut = lines of the first two levels that did not fit. Observations are not in it.
 */
export function overview(all, budget) {
  const branches = all.filter((n) => !isNoticed(n));
  const shown = new Map(), line = (n, d) => '  '.repeat(d) + '- ' + cut(n.text, 120) + (d < 2 ? ' {' + shortId(n.id) + '}' : ''), kids = (n) => (n.children || []).filter((c) => !isNoticed(c));
  let left = budget;
  const take = (n, d) => { const size = line(n, d).length + 1 + (kids(n).length ? 6 : 0); if (size > left) return false; left -= size; shown.set(n, 0); return true; };
  const fill = (parents, d) => { for (let more = true; more;) { more = false; for (const p of parents) { const c = kids(p)[shown.get(p)]; if (c && take(c, d)) { shown.set(p, shown.get(p) + 1); more = true; } } } };
  const main = branches.filter((b) => take(b, 0));
  fill(main, 1);
  for (const b of main) fill(kids(b).slice(0, shown.get(b)), 2);
  const write = (n, d) => { const k = shown.get(n), rest = kids(n).length - k; return [line(n, d) + (rest ? ` (+${rest})` : ''), ...kids(n).slice(0, k).flatMap((c) => write(c, d + 1))]; };
  return { parts: branches.filter((b) => shown.has(b)).map((b) => ({ id: b.id, lines: write(b, 0) })), leftOut: branches.reduce((n, b) => n + (shown.has(b) ? 0 : 1) + kids(b).length - (shown.get(b) || 0), 0) };
}
/** A whole branch with notes, tags, originals, and words of the user. IDs are complete, because changing a node needs them */
export function fullText(nodes, { marks = new Map() } = {}) {
  const out = [];
  (function list(nodes2, d) {
    for (const n of nodes2) {
      const pad = '  '.repeat(d), mark = marks.get(n.id), said = saidOf(n), src = sourcesOf(n);
      const tags = Object.entries(attrsOf(n)).filter(([k]) => k !== SRC && k !== SAID && k !== SEEN).map(([k, v]) => (v === true ? k : k + '=' + cut(v, 60)));
      const more = (s) => s.replace(/\n/g, '\n' + pad + '    ');
      out.push(pad + '- ' + more(n.text) + ' {' + n.id + '}' + (tags.length ? ' [' + tags.join(', ') + ']' : '') + (mark ? ' ⚠' + mark : ''));
      if (n.note) out.push(pad + '  : ' + more(n.note));
      if (said) out.push(pad + '  user said: ' + more(said));
      if (src.length) out.push(pad + '  < ' + src.join(' | '));
      list(n.children || [], d + 1);
    }
  })(nodes, 0);
  return out.join('\n');
}

// ---------- Facts about the statements ----------
/** Names made of letters and digits (PJ-76, RITM0012345) or of joined words (AutoApproval). They tell that two records are about the same thing */
const NAME = /[A-Za-z][A-Za-z_]*[-_ ]?\d+(?:[-_ ]\d+)*|[A-Z][a-z]+(?:[A-Z][a-z]+)+/g;
export const namesIn = (s) => new Set((String(s ?? '').normalize('NFKC').match(NAME) || []).map((x) => x.toLowerCase()));
const sameName = (a, b) => a === b || a.endsWith('_' + b) || b.endsWith('_' + a);
const COMMON = 15; // A name in more records than this does not point to anything in particular

/**
 * look(source) → { map, at (date of its last change), what(date) → what changed since [{id, text}], inside: Set of node
 * IDs }, null if it is gone, or undefined if its map must not be read. records(map) → [{ id, text, at, names: Set }].
 * Returns candidates only. Whether a statement is outdated is for the AI to judge. A deleted node below an original is not noticed.
 */
export function findings(branches, { look, records }) {
  const changed = [], missing = [], newer = [], noSource = [];
  const check = (n, covered) => {
    if (isNoticed(n)) { for (const c of n.children || []) check(c, true); return; } // What was seen on a day stays so
    const sources = sourcesOf(n), since = checkedAt(n), live = [];
    for (const s of sources) {
      const now = look(s);
      if (now === null) missing.push({ id: n.id, text: n.text, src: s });
      else if (now) { if (now.inside) live.push(now); if (now.at > since) changed.push({ id: n.id, text: n.text, src: s, what: now.what?.(since) || [] }); }
    }
    const sys = n.meta?.system || {};
    covered = covered || sources.length > 0 || !!saidOf(n) || sys.createdBy === 'user' || sys.updatedBy === 'user';
    if (!covered && !(n.children || []).length) noSource.push({ id: n.id, text: n.text });
    if (live.length) {
      const from = [confirmedAt(n), ...live.map((x) => x.at)].sort().pop(), inside = new Set(live.flatMap((x) => [...x.inside]));
      const hits = new Map(), list = [...new Set(live.map((x) => x.map))].flatMap(records);
      for (const name of namesIn(n.text + ' ' + (n.note || ''))) {
        const same = list.filter((r) => [...r.names].some((y) => sameName(y, name)));
        if (same.length <= COMMON) for (const r of same) if (r.at > from && !inside.has(r.id)) hits.set(r.id, { id: r.id, text: cut(r.text, 70), at: r.at, name });
      }
      if (hits.size) newer.push({ id: n.id, text: n.text, records: [...hits.values()].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 3) });
    }
    for (const c of n.children || []) check(c, covered);
  };
  branches.forEach((b) => check(b, false));
  return { changed, missing, newer, noSource };
}

// ---------- Topics of a map that the personal map does not have yet ----------
const linesOf = (v) => textOf(v).split('\n').map((x) => x.trim()).filter(Boolean);
const mapName = (line) => line.slice(0, Math.max(line.lastIndexOf('#'), 0));
/**
 * Nodes of a map that were added since an AI last looked through it and that no statement has as its original. Of a new
 * branch, only the top counts. own = main branches about this map, root = root of this map, cited = Set of the node IDs
 * that are originals, skip = Set of IDs already reported in another way.
 * Returns null without new topics, or { topics: [{ id, text, under }], mark: { id, value } }: the tag to set after looking.
 */
export function newTopics(map, own, root, cited, skip = new Set()) {
  const marks = own.flatMap((b) => linesOf(attrsOf(b)[SEEN]).filter((l) => mapName(l) === map).map((l) => l.slice(map.length + 1)));
  const since = marks.sort().pop() || own.map((b) => b.meta?.system?.createdAt || '').sort()[0]; // Without a mark: since the branch exists
  if (!since || cited.has(root.id)) return null;
  const topics = []; let until = '';
  const made = (n) => n.meta?.system?.createdAt || '', holds = (n) => cited.has(n.id) || (n.children || []).some(holds);
  (function visit(p) {
    for (const n of p.children || []) {
      if (cited.has(n.id)) continue; // Changes below an original are findings
      if (!(made(n) > since) || !String(n.text || '').trim()) { visit(n); continue; }
      if (holds(n) || skip.has(n.id)) continue;
      topics.push({ id: n.id, text: n.text, under: p.text || '' });
      (function last(x) { if (made(x) > until) until = made(x); (x.children || []).forEach(last); })(n);
    }
  })(root);
  if (!topics.length) return null;
  const at = own.find((b) => linesOf(attrsOf(b)[SEEN]).some((l) => mapName(l) === map)) || own[0];
  return { topics, mark: { id: at.id, value: [...linesOf(attrsOf(at)[SEEN]).filter((l) => mapName(l) !== map), map + '#' + until].join('\n') } };
}

// ---------- Search by several wordings ----------
// The AI that asks already knows other words for the same thing, so it passes them. That finds about as much as vectors
// of meaning, without a model to install.
export const plain = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s、。，．「」『』（）()[\]・_\-–—/\\.,:;!?！？'"“”]/g, '');
const pairs = (w) => { const c = [...w]; return c.length < 3 ? [w] : [...new Set(c.slice(1).map((x, i) => c[i] + x))]; };
/** items: [{ head, body }] (already plain). Returns indexes, best first */
export function rank(items, phrases) {
  const words = [...new Set(phrases.map(plain).filter(Boolean))].slice(0, 16), rare = new Map(), N = items.length;
  const weight = (g) => { if (!rare.has(g)) { let n = 0; for (const x of items) if (x.head.includes(g) || x.body.includes(g)) n++; rare.set(g, Math.log(1 + (N - n + 0.5) / (n + 0.5))); } return rare.get(g); };
  const asked = words.map((w) => { const g = pairs(w); return { w, g, sum: g.reduce((a, x) => a + weight(x), 0) || 1 }; });
  return items.map((x, i) => {
    let score = 0;
    for (const { w, g, sum } of asked) {
      score += (x.head.includes(w) ? 1 : x.body.includes(w) ? 0.5 : 0) * weight(w);
      const part = g.reduce((a, y) => a + (x.head.includes(y) ? 1 : x.body.includes(y) ? 0.5 : 0) * weight(y), 0) / sum;
      score += Math.max(0, part - 0.34) * 2.2; // A few shared characters mean nothing
    }
    return [score, i];
  }).filter(([score]) => score > 0.5).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
}

// ---------- Observations: which are alike, and which entries are close to the work at hand ----------
const HIRAGANA = /^[\u3040-\u309f]+$/, COMMON_WORD = new Set('about also and any are ask but can could did does for from had has have her him his how its just let like make may more most much new not now off one our out over please said say see should some than that the their them then there these they this those too use very want was were what when where which who why will with would you your'.split(' '));
/** What a text is about: the beginnings of its words, and pairs of characters where words are not separated (without grammar, which is in hiragana) */
function topicsIn(s) {
  const text = String(s ?? '').normalize('NFKC').toLowerCase(), out = new Set();
  for (const w of text.match(/[\p{L}\p{N}]+/gu) || []) {
    if (CJK.test(w)) { for (const p of pairs(w)) if (!HIRAGANA.test(p)) out.add(p); }
    else if (w.length > 2 && !COMMON_WORD.has(w)) out.add(w.slice(0, 5));
  }
  return out;
}
/** Compares texts by what they are about. Rare topics count more. entries: [{ text }]. Returns (a, b) → 0 to 1 for two texts */
function closeness(entries) {
  const grams = new Map(), rare = new Map(), N = entries.length + 1;
  const of = (s) => { if (!grams.has(s)) grams.set(s, topicsIn(s)); return grams.get(s); };
  for (const e of entries) for (const g of of(e.text)) rare.set(g, (rare.get(g) || 0) + 1);
  const weight = (g) => Math.log(1 + N / ((rare.get(g) || 0) + 1)) ** 2, size = new Map();
  const sizeOf = (s) => { if (!size.has(s)) { let n = 0; for (const g of of(s)) n += weight(g); size.set(s, n || 1); } return size.get(s); };
  return (a, b) => { let n = 0; const y = of(b); for (const g of of(a)) if (y.has(g)) n += weight(g); return n / Math.sqrt(sizeOf(a) * sizeOf(b)); };
}
const entryText = (n) => cut([n.text, n.note, saidOf(n)].filter(Boolean).join(' '), 400);
const ALIKE = 0.14, NEAR = 0.15; // Found by trying invented entries in Japanese and English (test/unit/personal.test.mjs)
const MANY = 300; // Only the newest observations are compared, so that it stays fast

/**
 * Observations that no statement has as its original yet: groups that are alike (at least one of them new), and the
 * other new ones. New = since an AI last looked at them together (SEEN with the name of the personal map itself).
 * isCited(id) → whether a statement already has it as its original. mark = the tag to set after looking, or null.
 */
export function observations(root, home, isCited) {
  const list = [], mains = root.children || [], madeAt = (n) => n.meta?.system?.createdAt || '';
  walk(root, (n, parent) => { if (isNoticed(n) && !isCited(n.id)) list.push({ id: n.id, text: n.text, under: parent === root ? '' : parent.text, at: madeAt(n), full: entryText(n) }); });
  const marks = mains.flatMap((b) => linesOf(attrsOf(b)[SEEN]).filter((l) => mapName(l) === home).map((l) => l.slice(home.length + 1))), since = marks.sort().pop() || '';
  list.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).splice(MANY);
  const fresh = list.filter((x) => x.at > since);
  if (!fresh.length) return { fresh: 0, alike: [], others: [], mark: null };
  const close = closeness(list.map((x) => ({ text: x.full }))), left = new Set(list), alike = [];
  for (const x of fresh) {
    if (!left.has(x)) continue;
    const group = [x]; left.delete(x);
    for (let i = 0; i < group.length; i++) for (const y of [...left]) if (close(group[i].full, y.full) >= ALIKE) { group.push(y); left.delete(y); }
    if (group.length > 1) alike.push(group); else left.add(x);
  }
  const at = mains.find((b) => linesOf(attrsOf(b)[SEEN]).some((l) => mapName(l) === home)) || mains.find((b) => !isNoticed(b)) || mains[0];
  return {
    fresh: fresh.length, alike: alike.sort((a, b) => b.length - a.length), others: fresh.filter((x) => left.has(x)),
    mark: { id: at.id, value: [...linesOf(attrsOf(at)[SEEN]).filter((l) => mapName(l) !== home), home + '#' + fresh[0].at].join('\n') },
  };
}

/** Entries of the personal map that are close to a text (the message of the user, the selected nodes), best first. shown = text the AI already gets */
export function related(root, about, shown, max = 3) {
  const text = String(about || '').replace(/<[^>]*>/g, ' ');
  if ([...plain(text)].length < 4) return [];
  const list = [], names = [...namesIn(text)];
  walk(root, (n) => { if (!shown.includes(cut(n.text, 120))) list.push({ n, text: entryText(n) }); });
  const parts = text.split(/[。\n！？!?]|\. /).map((x) => cut(x, 200)).filter((x) => [...plain(x)].length >= 4).slice(0, 12), close = closeness(list);
  return list.map(({ n, text: full }) => {
    const head = cut(n.text, 120), own = [...namesIn(full)], same = names.some((a) => own.some((b) => sameName(a, b)));
    return { n, score: Math.max(0, ...parts.map((p) => Math.max(close(p, head), close(p, full)))) + (same ? NEAR : 0) };
  }).filter((x) => x.score >= NEAR).sort((a, b) => b.score - a.score).slice(0, max).map((x) => x.n);
}

// ---------- Copies of the personal map in other maps ----------
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
/** The first sentence of the personal map in the new text that the map does not already contain itself, or null. Short sentences are common text */
export function copiedSentence(root, added, existing) {
  const text = plain(added), hits = new Map();
  walk(root, (n) => { for (const s of [n.text, n.note, saidOf(n)]) for (const part of String(s || '').split(/[。\n！？!?]/)) { const p = plain(part); if ([...p].length >= (CJK.test(p) ? 20 : 40) && text.includes(p)) hits.set(p, part.trim()); } });
  if (!hits.size) return null;
  const has = plain(existing);
  return [...hits].find(([p]) => !has.includes(p))?.[1] || null;
}
/** All strings in the arguments of a tool */
export function stringsIn(v, out = []) { if (typeof v === 'string') out.push(v); else if (v && typeof v === 'object') for (const x of Object.values(v)) stringsIn(x, out); return out; }
