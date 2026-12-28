// Splitting the text of a node, and merging nodes into one.
// The windows (app/splitmerge.js) show the result with the same functions that the tools split_node and merge_nodes
// (server/core/ops.js) use, so what the user sees before pressing is what happens.
import { LONG_TEXT_TAG, MEMORY_TAG } from './reserved.js';
import { isFormulaValue } from './model.js';

const clean = (list) => list.map((s) => s.trim()).filter(Boolean);
// Writing systems without spaces between words, with their punctuation and full-width forms
const NO_SPACE = '[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}\\uFF00-\\uFFEF]';
const NO_SPACE_END = new RegExp(NO_SPACE + '$', 'u'), NO_SPACE_START = new RegExp('^' + NO_SPACE, 'u');
// No list of marks is kept here, so that this works in every language: Intl.Segmenter knows where sentences and words
// end, and the marks offered are those that the text contains.
const segments = (text, granularity) => Array.from(new Intl.Segmenter('und', { granularity }).segment(text), (s) => s.segment);
/** An opening bracket after the end of a sentence belongs to the next one */
function sentences(text) {
  let open = '';
  return segments(text, 'sentence').map((s) => {
    const own = s.replace(/[\p{Ps}\p{Pi}]+$/u, ''), out = open + own;
    open = s.slice(own.length);
    return out;
  }).concat(open);
}
/**
 * Cut at a mark that stands alone. A mark inside a word or between digits, as in 1,000 or 10:30 or 12/27, is part of
 * it, except those of writing systems without spaces, such as the ideographic comma
 */
function atMark(text, mark) {
  const out = [''];
  segments(text, 'word').forEach((s, i, all) => {
    const inNumber = /\p{Nd}$/u.test(all[i - 1] ?? '') && /^\p{Nd}/u.test(all[i + 1] ?? '') && !NO_SPACE_START.test(mark);
    if (s === mark && !inNumber) out.push(''); else out[out.length - 1] += s;
  });
  return out;
}
const SPLIT = {
  line: (text) => text.split(/\r\n?|\n/),
  sentence: sentences,
  mark: atMark,
  custom: (text, mark) => (mark ? text.split(mark) : [text]),
};
/**
 * Pieces of a text without empty ones and without the spaces around them.
 * by: line, sentence (the marks stay), mark (one of marksIn), or custom (any text). mark: what to split at, which is removed
 */
export const splitText = (text, by, mark = '') => clean(SPLIT[by](String(text ?? ''), mark));
/** Marks in the text that split it, in the order of appearance. Ends of sentences, brackets, quotation marks, and emoji are left out */
export function marksIn(text, max = 8) {
  const found = new Set(segments(String(text ?? ''), 'word').filter((s) => /^[\p{P}\p{S}]$/u.test(s) && !/[\p{Sentence_Terminal}\p{Ps}\p{Pe}\p{Quotation_Mark}\p{Extended_Pictographic}]/u.test(s)));
  return [...found].filter((mark) => splitText(text, 'mark', mark).length > 1).slice(0, max);
}

/** One text from several, leaving out empty ones */
export const joinTexts = (texts, separator = '\n') => texts.map((s) => String(s ?? '')).filter((s) => s.trim()).join(separator);
/** What to insert when a text continues another: a space, except in writing systems that do not use it */
export const glue = (head, tail) => (!head || !tail || /\s$/.test(head) || NO_SPACE_END.test(head) || NO_SPACE_START.test(tail) ? '' : ' ');

const idList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,、，]+/) : []).map(String).filter(Boolean);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Contents of the node that remains when nodes are merged into nodes[0]. Nothing is changed here.
 * What the first node lacks comes from the others in order, notes and comments are added, and where values differ, the
 * first node's value stays.
 * relations: relation lines of the map (those between the merged nodes disappear).
 * Returns the fields of the merged node (without text and children), and
 * moved: { children, tags: [names], notes, comments } = what comes from the other nodes,
 * lost: [{ kind: 'tag' | 'link' | 'style', key, keep, drop: [values] }] = values that disappear, linesLost = relation lines
 * that disappear.
 */
export function mergeContents(nodes, relations = []) {
  const [first, ...rest] = nodes, ids = new Set(nodes.map((n) => n.id));
  const attrs = { ...(first.meta?.attrs || {}) }, style = { ...(first.style || {}) };
  const lost = [], tags = [], originals = MEMORY_TAG.originals;
  const drop = (kind, key, keep, value) => {
    const e = lost.find((x) => x.kind === kind && x.key === key);
    if (!e) lost.push({ kind, key, keep, drop: [value] });
    else if (!e.drop.some((v) => same(v, value))) e.drop.push(value);
  };
  let link = first.link || '', linkPinned = !!first.linkPinned;
  for (const n of rest) {
    for (const [key, value] of Object.entries(n.meta?.attrs || {})) {
      if (key === LONG_TEXT_TAG) continue; // Follows from the new text (setLongTag)
      if (attrs[key] === undefined) { attrs[key] = value; tags.push(key); }
      else if (key === originals) attrs[key] = [...new Set([...idList(attrs[key]), ...idList(value)])].join(' ');
      else if (value === true || same(attrs[key], value)) continue; // The tag is there already
      else if (attrs[key] === true) attrs[key] = value; // A tag without a value takes the value
      else drop('tag', key, attrs[key], value);
    }
    for (const [key, value] of Object.entries(n.style || {})) {
      if (value === undefined || value === null || value === '') continue;
      if (style[key] === undefined || style[key] === '') style[key] = value;
      else if (!same(style[key], value)) drop('style', key, style[key], value);
    }
    if (n.link && !link) { link = n.link; linkPinned = !!n.linkPinned; }
    else if (n.link && n.link !== link) drop('link', 'link', link, n.link);
  }
  if (attrs[originals] !== undefined) { // A node is not its own original
    const left = idList(attrs[originals]).filter((id) => !ids.has(id));
    if (!left.length) delete attrs[originals];
    else if (left.length < idList(attrs[originals]).length) attrs[originals] = left.join(' ');
  }
  const notes = nodes.map((n) => n.note || '').filter((s) => s.trim());
  return {
    attrs, style, link, linkPinned, note: notes.join('\n\n'),
    comments: nodes.flatMap((n) => n.comments || []),
    notePinned: nodes.some((n) => n.notePinned && n.note), textPinned: nodes.some((n) => n.textPinned),
    moved: {
      children: rest.reduce((sum, n) => sum + (n.children || []).filter((c) => !ids.has(c.id)).length, 0),
      tags: tags.filter((key) => attrs[key] !== undefined),
      notes: rest.filter((n) => (n.note || '').trim()).length,
      comments: rest.reduce((sum, n) => sum + (n.comments || []).length, 0),
    },
    lost, linesLost: relations.filter((r) => ids.has(r.from) && ids.has(r.to)).length,
  };
}

/** The long text tag marks text with line breaks, as after editing on the screen */
export function setLongTag(attrs, text) {
  if (!text.includes('\n')) delete attrs[LONG_TEXT_TAG];
  else if (attrs[LONG_TEXT_TAG] === undefined) attrs[LONG_TEXT_TAG] = true;
}

/** Replace node IDs (map: old → new) in saved settings, such as filters of views and branches of display rules. */
export function replaceIds(value, map) {
  if (typeof value === 'string') return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map((x) => replaceIds(x, map));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, x]) => [map.get(k) ?? k, replaceIds(x, map)]));
}
/** Replace node IDs in tag values that point to nodes: originals of knowledge, and [tag@#ID] in formulas. Returns true if changed. */
export function replaceIdsInAttrs(attrs, map) {
  let changed = false;
  const put = (key, value) => { if (!same(attrs[key], value)) { attrs[key] = value; changed = true; } };
  const own = attrs[MEMORY_TAG.originals];
  if (own !== undefined && idList(own).some((id) => map.has(id))) put(MEMORY_TAG.originals, [...new Set(idList(own).map((id) => map.get(id) ?? id))].join(' '));
  for (const [key, value] of Object.entries(attrs)) {
    if (isFormulaValue(value)) put(key, value.replace(/@#([^\]\s]+)/g, (all, id) => (map.has(id) ? '@#' + map.get(id) : all)));
  }
  return changed;
}
