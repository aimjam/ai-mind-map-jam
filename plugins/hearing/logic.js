// Decisions of AI Hearing without a screen or files, shared by server.js and window.js: what the AI receives about the
// map and the conversation (always within a fixed size), checks of a question from the AI, and the transcript.
import { findNode, isSystemKey, oneLine } from '../../shared/model.js';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export const SCOPES = ['branch', 'children', 'node'];
/** Size of the list of nodes and of the conversation that the AI receives, in characters, whatever the map. */
export const OUTLINE_CHARS = 8000, HISTORY_CHARS = 6000;
const TARGET_CHARS = 1500, MAX_ANCESTORS = 10, MAX_TAGS = 20;
const FULL = { text: 80, note: 60, tags: 80 }, BRIEF = { text: 40, note: 0, tags: 0 };

const clip = (s, max) => { const text = String(s ?? '').trim(); return text.length > max ? text.slice(0, max) + '…' : text; };
const tagList = (node, max) => {
  const tags = [];
  for (const [k, v] of Object.entries(node.meta?.attrs || {})) {
    if (isSystemKey(k)) continue;
    tags.push(v === true ? k : `${k}: ${oneLine(Array.isArray(v) ? v.join(', ') : v && typeof v === 'object' ? JSON.stringify(v) : v, max)}`);
    if (tags.length === MAX_TAGS) break;
  }
  return tags;
};
const lineOf = (node, size) => {
  const tags = size.tags ? oneLine(tagList(node, 30).join(', '), size.tags) : '', note = size.note ? oneLine(node.note, size.note) : '';
  return `${oneLine(node.text, size.text)} {${node.id}}${tags ? ` [${tags}]` : ''}${note ? ` : ${note}` : ''}`;
};
/** First children of all parents, then all second children, and so on, so that no branch uses up the space of others. */
function roundRobin(parents) {
  const out = [], most = parents.reduce((n, p) => Math.max(n, p.node.children?.length || 0), 0);
  for (let i = 0; i < most; i++) for (const p of parents) if (p.node.children?.[i]) out.push({ node: p.node.children[i], parent: p });
  return out;
}
function countNodes(root) {
  let n = 0;
  for (const rest = [root]; rest.length;) { n++; for (const c of rest.pop().children || []) rest.push(c); }
  return n;
}

/**
 * What the AI receives about the map: the target, its ancestors, and its descendants level by level from the top, until
 * OUTLINE_CHARS is used up. So all main branches appear before any details. A level that does not fit gets short
 * lines, and the number of children left out is shown, which the AI reads when needed. null if the node is gone.
 */
export function collectContext(doc, nodeId, scope = 'branch') {
  const hit = doc?.root && nodeId ? findNode(doc, nodeId) : null;
  if (!hit) return null;
  const { node: target, path } = hit;
  const top = { node: target, shown: [], depth: 0 };
  let left = OUTLINE_CHARS, listed = 1;
  for (let parents = scope === 'node' ? [] : [top], depth = 1; parents.length && left > 0 && (scope === 'branch' || depth === 1); depth++) {
    const level = roundRobin(parents), cost = (line) => line.length + depth * 2 + 3, next = [];
    const fits = level.length * 30 < left && level.reduce((n, x) => n + cost(lineOf(x.node, FULL)), 0) <= left;
    for (const x of level) {
      const line = lineOf(x.node, fits ? FULL : BRIEF);
      left -= cost(line);
      if (left < 0) break;
      const entry = { node: x.node, line, shown: [], depth };
      x.parent.shown.push(entry); next.push(entry); listed++;
    }
    parents = next;
  }
  const lines = [];
  (function write(entry) {
    for (const x of entry.shown) {
      const more = (x.node.children?.length || 0) - x.shown.length;
      lines.push('  '.repeat(x.depth - 1) + '- ' + x.line + (more ? ` (+${more})` : ''));
      write(x);
    }
  })(top);
  const children = target.children?.length || 0, more = scope === 'node' ? 0 : children - top.shown.length;
  const total = scope === 'node' ? 1 : scope === 'children' ? 1 + children : countNodes(target);
  return {
    scope: SCOPES.includes(scope) ? scope : 'branch',
    ancestors: path.slice(-MAX_ANCESTORS).map((n) => `${oneLine(n.text, 60)} {${n.id}}`),
    target: { id: target.id, text: clip(target.text, TARGET_CHARS), note: clip(target.note, TARGET_CHARS), tags: tagList(target, 80), children },
    outline: lines.join('\n') + (more > 0 ? `\n(+${more})` : ''),
    listed, total,
  };
}

const answerOf = (h, max) => ({ ...(h.turn?.stage === 'result' ? { result: clip(h.turn.summary, max) } : {}), ...(h.decision ? { decision: h.decision } : {}), selected: (h.selectedLabels || []).map((x) => oneLine(x, 80)), ...(h.freeText ? { freeText: clip(h.freeText, max) } : {}) });
/** The conversation for the AI, oldest first. The latest turns have the long answers; the oldest are left out if there are too many. */
export function historyForAI(history = []) {
  const turns = [];
  let left = HISTORY_CHARS;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i], rest = { turn: i + 1, ...(h.turn?.stage === 'decide' ? { stage: 'decide' } : {}), question: oneLine(h.turn?.question, 200) };
    let entry = { ...rest, ...answerOf(h, 1500) };
    if (JSON.stringify(entry).length > left / 2) entry = { ...rest, ...answerOf(h, 120) };
    left -= JSON.stringify(entry).length;
    if (left < 0) return { turns, omitted: i + 1 };
    turns.unshift(entry);
  }
  return { turns, omitted: 0 };
}

/** Option of the window in the final check, beside the ways of the AI to use the result */
export const KEEP_ON = 'continue';
export const answerCount = (history) => history.filter((h) => h.turn.stage !== 'result').length;
/**
 * Check a question from the AI, and bring it into the form that the window shows. Stage decide is the final check: its
 * options are ways to use the result, and the window itself adds its question and the option to go on.
 */
export function normalizeTurn(raw = {}) {
  const options = (Array.isArray(raw.options) ? raw.options : []).map((o) => ({ label: clip(o?.label, 200), detail: clip(o?.detail, 500) })).filter((o) => o.label);
  const stage = raw.stage === 'decide' ? 'decide' : 'interview', decide = stage === 'decide';
  if (options.length < (decide ? 1 : 2) || options.length > 6) throw localizedError(decide ? t('Provide 1 to 6 ways to use the result as options when the stage is decide.') : t('Provide 2 to 6 options in present.'));
  const question = clip(raw.question, 500), summary = clip(raw.summary, 6000);
  if (!question && !decide) throw localizedError(t('Provide a question in present.'));
  if (decide && !summary) throw localizedError(t('Provide a summary in present when the stage is decide.'));
  return {
    stage, question, summary,
    theme: clip(raw.theme, 200),
    explanation: clip(raw.explanation, 6000),
    selectionMode: raw.selectionMode === 'multiple' && !decide ? 'multiple' : 'single',
    options: options.map((o, i) => ({ id: String(i + 1), ...o })), // Numbered here, since IDs from an AI can be missing or equal
    freeInputHint: clip(raw.freeInputHint, 200),
  };
}

/** The conversation as Markdown, for copying. */
export function formatTranscript({ mapName = '', nodeText = '', theme = '', history = [], summary = '', locale = 'ja' }) {
  const say = (text) => text.in(locale), head = (name, value) => (value ? [`- ${say(name)}: ${oneLine(value, 200)}`] : []);
  const turns = history.flatMap((h, i) => {
    const turn = h.turn || {}, result = turn.stage === 'result';
    return ['', `## ${result ? say(t('Result')) : say(t('Turn {n}', { n: i + 1 })) + (h.decision ? say(t(' (Final check)')) : '')}`,
      ...(result ? [turn.summary] : turn.summary ? [`**${say(t('Summary'))}**: ${turn.summary}`] : []),
      ...(turn.explanation ? [turn.explanation] : []),
      ...(turn.question ? [`**${say(t('Question'))}**: ${turn.question}`] : []),
      ...(h.selectedLabels?.length ? [`- ${say(t('Selected'))}: ${h.selectedLabels.join(' / ')}`] : []),
      ...(h.decision === 'continue' ? [`- ${say(t('Continue the hearing'))}`] : []),
      ...(h.freeText ? [`- ${say(t('Free input'))}: ${h.freeText}`] : [])];
  });
  return [`# ${say(t('AI Hearing Transcript'))}`, ...head(t('Map'), mapName), ...head(t('Node'), nodeText), ...head(t('Theme'), theme),
    ...turns, ...(summary ? ['', `## ${say(t('Final Summary'))}`, summary] : [])].join('\n') + '\n';
}
