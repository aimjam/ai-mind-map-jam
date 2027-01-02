// AI panel: runs the CLI of an AI agent in a real terminal (xterm.js)
import { S, on, send, setUI, h, notify, VIEW_NOTE } from '/app/core.js';
import { sendSelectionToAI } from '/app/actions.js';
import { barItems, barItemsFor } from '/app/core.js';
import { stripControls } from '/shared/model.js';
import { IS_AI, IS_VIEW, SEAT } from '/app/subwindow.js';
import { aiAway, openAIWindow, bringAIBack } from '/app/windows.js';
import { isShell, kindButtons, openAddAI, openSeat, ownSeats, seatMapSelect, seatName, seatOf, seatRows } from '/app/seats.js';
import { lockCountButton } from '/app/locks.js';
import { textFor, unpackText } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);

const terms = new Map(); // Seat ID (server/seats.js) -> { term, fit, el, started, exited }
let host, stack, listEl, countEl;
/** AI on display: the one chosen in the list, or the one of this AI-only window */
const current = () => (IS_AI ? SEAT : S.ui.agent);
// The window that shows the terminal of an AI decides its size (nothing is sent while it is hidden or in another
// window, so that two windows do not compete for the width)
const shown = (agent) => agent === current() && !aiAway(agent) && host.clientWidth > 50;
let pasting = false; // Pasting from this window (such as sending comments) works even while the terminal is in another window
let lastSize = null; // Size of the terminal shown last, also used for those that start while hidden
function fitNow(agent) {
  const t = terms.get(agent);
  if (!t || !shown(agent)) return;
  try { t.fit.fit(); } catch { return; }
  lastSize = { cols: t.term.cols, rows: t.term.rows };
  const size = t.term.cols + 'x' + t.term.rows;
  if (t.started && t.size !== size) { t.size = size; send({ type: 'pty', op: 'resize', agent, cols: t.term.cols, rows: t.term.rows }); }
}

// Counts the width of emoji and others by current Unicode rules. By default (Unicode 6), xterm.js counts ✅ and 💡 as
// width 1,
// but CLIs such as Claude Code draw them with width 2, which shifts the cursor and breaks the display.
// If it cannot be loaded, for example before npm install, keep the default. Loaded with fetch, because a failed
// <script> tag would count as a fatal error.
const unicodeReady = fetch('/vendor/xterm-unicode11/lib/addon-unicode11.js')
  .then((r) => (r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))))
  .then((code) => { new Function(code).call(window); return window.Unicode11Addon?.Unicode11Addon || null; })
  .catch((err) => { console.warn(localized('Could not load the Unicode 11 terminal add-on. Run npm ci:'), err.message); return null; });
let Unicode11 = null;

// Rebuild the screen without answering old terminal queries at the current prompt. Install the
// handlers in xterm's write queue so live output on either side still gets its replies. Keyboard
// input and paste stay connected even if parsing the history takes more than one frame.
function replay(term, data) {
  const handlers = [];
  term.write('', () => {
    term.reset();
    const parser = term.parser;
    const ignore = () => true;
    for (const id of [
      { final: 'c' }, { prefix: '>', final: 'c' }, // Device attributes
      { final: 'n' }, { prefix: '?', final: 'n' }, // Status and cursor position
      { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' }, // Mode reports
    ]) handlers.push(parser.registerCsiHandler(id, ignore));
    handlers.push(parser.registerCsiHandler({ final: 't' }, ([op]) => [14, 16, 18].includes(op)));
    handlers.push(parser.registerDcsHandler({ intermediates: '$', final: 'q' }, ignore));
    // Keep color changes, suppress color queries.
    for (const id of [4, 10, 11, 12]) handlers.push(parser.registerOscHandler(id, (s) => s.split(';').includes('?')));
  });
  term.write(data, () => { for (const handler of handlers) handler.dispose(); });
}

function create(agent) {
  const el = h('div', { class: 'term' });
  stack.append(el);
  const term = new window.Terminal({
    fontFamily: "'Cascadia Mono', 'BIZ UDGothic', 'MS Gothic', Consolas, monospace", fontSize: 13, cursorBlink: true, scrollback: 5000,
    theme: { background: '#16181d', foreground: '#e5e7eb' }, allowProposedApi: true,
    // The Windows pseudo terminal (ConPTY) redraws the screen itself when the width changes. Without telling
    // xterm.js,
    // both would rewrap the text and leave duplicate borders and status lines
    ...(S.platform === 'win32' ? { windowsPty: { backend: 'conpty', buildNumber: S.osBuild || undefined } } : {}),
  });
  if (Unicode11) { term.loadAddon(new Unicode11()); term.unicode.activeVersion = '11'; }
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(el);
  const t = { term, fit, el, started: false, exited: false, startedAt: 0, lastDataAt: 0, outputCount: 0, bracketedAt: 0 };
  term.onData((data) => {
    if (t.exited) { if (data === '\r') start(agent, true); return; }
    if (aiAway(agent) && !pasting) return; // Prevents automatic replies to terminal queries from arriving once per window
    send({ type: 'pty', op: 'input', agent, data });
  });
  // Ctrl+C copies if text is selected, and Ctrl+V pastes, as usual on Windows
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey) return true;
    if (e.key.toLowerCase() === 'c' && term.hasSelection()) { navigator.clipboard?.writeText(term.getSelection()); term.clearSelection(); return false; }
    if (e.key.toLowerCase() === 'v') return false; // Leave it to the browser's paste event
    return true;
  });
  terms.set(agent, t);
  return t;
}

function start(agent, restart = false) {
  const t = terms.get(agent) || create(agent);
  if (restart) { t.term.reset(); t.exited = false; t.started = false; t.startedAt = 0; t.lastDataAt = 0; t.outputCount = 0; t.bracketedAt = 0; }
  if (t.started) return;
  t.started = true;
  t.startedAt = Date.now();
  const see = shown(agent);
  if (see) { try { t.fit.fit(); lastSize = { cols: t.term.cols, rows: t.term.rows }; } catch { /* Hidden */ } }
  else if (lastSize && !aiAway(agent)) t.term.resize(lastSize.cols, lastSize.rows);
  const sized = see || (lastSize && !aiAway(agent));
  if (sized) t.size = t.term.cols + 'x' + t.term.rows;
  send({ type: 'pty', op: 'start', agent, locale: S.locale, ...(sized ? { cols: t.term.cols, rows: t.term.rows } : {}) });
}

/** Get the whole text of the terminal from the server again. The AI keeps running. */
function fetchAgain(agent) {
  const t = terms.get(agent);
  if (!t) return;
  if (t.exited) { t.term.refresh(0, t.term.rows - 1); return; } // Starting it would begin a new session
  t.started = false;
  start(agent);
}

/** The AI ended: say so in its terminal, where Enter starts it again */
function showEnd(t, hint) {
  t.exited = true;
  t.term.write(`\r\n\x1b[33m[${localized('Session ended{hint}', { hint: hint ? ': ' + hint : '' })}]\x1b[0m\r\n\x1b[90m${localized('Press Enter to restart.')}\x1b[0m\r\n`);
}

/** focus: move the keys to the terminal. While keepFocus is set, they stay where the user is */
let keepFocus = false;
function show(agent) {
  const focus = !keepFocus;
  const seat = ownSeats().find((s) => s.id === agent);
  if (!seat && !IS_AI) {
    // The saved AI is gone. Use the first one, and update the state too, so that the buttons refer to the right AI
    agent = ownSeats()[0]?.id || null;
    if (agent !== S.ui.agent) setUI({ agent });
  }
  for (const [a, x] of terms) x.el.classList.toggle('on', a === agent && !aiAway(a));
  drawList();
  if (!agent || (IS_AI && !seat) || aiAway(agent)) return;
  const t = terms.get(agent) || create(agent);
  t.el.classList.add('on');
  requestAnimationFrame(() => { fitNow(agent); if (!t.exited) start(agent); if (focus) t.term.focus(); });
}
const pick = (id) => { if (id !== S.ui.agent) setUI({ agent: id }, { type: 'agent', agent: id }); show(id); };

/** List of the AIs above the terminal, and the text shown instead of a terminal */
function drawList() {
  const id = current(), own = ownSeats();
  if (!IS_AI) {
    const working = S.seats.filter((s) => s.busy).length;
    listEl.replaceChildren(...seatRows(id, pick));
    countEl.replaceChildren(h('b', {}, tn('{count} AIs', S.seats.length)), ' ', h('span', { class: 'muted' }, working ? localized('({count} working)', { count: working }) : ''), lockCountButton() || '');
  } else {
    const seat = own.find((s) => s.id === id);
    countEl.replaceChildren(h('b', {}, seatName(id)));
    if (seat) countEl.append(h('label', { class: 'ai-work-map' }, localized('Work map'), seatMapSelect(seat)));
  }
  stack.querySelector('.term-empty')?.remove();
  const empty = (...c) => stack.append(h('div', { class: 'term-empty pad' }, c));
  if (IS_AI && !own.some((s) => s.id === id)) empty(h('p', {}, localized('This AI has ended. You can close this window.')));
  else if (!own.length) empty(h('p', {}, localized('No AI is running here. Choose one to start.')), kindButtons());
  else if (!IS_AI && aiAway(id)) empty(h('p', {}, localized('This conversation is in another window.')), h('button', { onclick: () => bringAIBack(id) }, localized('↩ Return it here')));
}
/** The list of AIs changed: remove terminals of AIs that ended, and keep the others running in the background */
function syncSeats() {
  const own = new Set(ownSeats().map((s) => s.id));
  for (const [id, x] of terms) if (!own.has(id)) { x.term.dispose(); x.el.remove(); terms.delete(id); }
  if (own.has(current())) drawList(); else show(current());
}

/** Open the AI panel with an AI of this kind (config.json): one that is already in the list, or a new one. */
export function chooseAgent(kind) {
  const own = ownSeats().filter((s) => s.kind === kind), seat = own.find((s) => s.id === S.ui.agent) || own[0];
  setUI({ aiOpen: true });
  if (seat) pick(seat.id); else openSeat(kind);
}

/** Whether the terminal of the AI has been started in this window. */
export const agentReady = (agent) => { const t = terms.get(seatOf(agent)?.id); return !!t && t.started && !t.exited; };

/**
 * Whether the AI shows a question with choices, such as whether to trust a folder or allow a command (the last lines name
 * the keys, such as "Enter to confirm · Esc to cancel" or "enter continue · esc back"), or a list of other tasks
 * ("enter open"). Enter would answer or open it in place of the user, so nothing may be sent meanwhile.
 */
function asksUser(t) {
  const buffer = t.term.buffer.active, lines = [];
  for (let i = t.term.rows - 1; i >= 0 && lines.length < 6; i--) {
    const line = buffer.getLine(buffer.baseY + i)?.translateToString(true).trim();
    if (line) lines.unshift(line);
  }
  return /\b(enter|esc)( to)? (confirm|select|continue|submit|open|cancel|exit|quit|back|go back)\b/i.test(lines.join(' ').replace(/\s+/g, ' '));
}
export const agentAsks = (agent) => agentReady(agent) && asksUser(terms.get(seatOf(agent).id));

/**
 * Wait until an AI terminal is actually ready to accept bracketed paste and Enter.
 * For newly spawned CLIs (fresh: true), waits for bracketed paste mode (?2004h) followed by brief output quietness,
 * falling back for CLIs that do not enable bracketed paste mode.
 * While the AI asks the user something, wait for the answer without a time limit. onAsk(true) is called when that begins, and onAsk(false) after the answer.
 */
export async function waitForAgentReady(agent, { fresh = false, timeoutMs = 25000, quietMs = 1500, isAborted = () => false, onAsk = () => {} } = {}) {
  let deadline = Date.now() + timeoutMs, asked = 0, asking = false;
  while (true) {
    if (isAborted()) return { ok: false, aborted: true };
    const seat = seatOf(agent);
    if (!seat) return { ok: false, exited: true };
    const t = terms.get(seat.id);
    if (t?.exited) return { ok: false, exited: true };
    const now = Date.now();
    const asks = !!t?.started && asksUser(t);
    if (asks !== asking) onAsk(asking = asks);
    if (asks) {
      asked = now; deadline = now + timeoutMs; t.bracketedAt = 0;
    } else if (t && t.started && now - asked >= 5000) { // After an answer, the AI first goes on starting, and may be silent meanwhile
      if (t.term.modes.bracketedPasteMode && !t.bracketedAt) t.bracketedAt = now;
      if (fresh) {
        if (t.term.modes.bracketedPasteMode && (now - t.lastDataAt >= quietMs || now - t.bracketedAt >= 4000)) {
          return { ok: true };
        }
        if (now - t.startedAt >= 8000 && t.outputCount > 0 && now - t.lastDataAt >= 2500) {
          return { ok: true };
        }
      } else if (t.term.modes.bracketedPasteMode || now - t.startedAt >= 1500) {
        return { ok: true };
      }
    }
    if (now >= deadline) return { ok: false, timeout: true };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * Paste text with several lines into the AI input. submit: true also sends Enter.
 * Plain line breaks would submit each line, so use bracketed paste, which the CLI recognizes as a paste.
 * If the CLI does not support it, send the text as one line.
 * focus: false leaves the keys in the window that sends, and shows no notice, because that window tells the state.
 */
/** AI that receives requests sent without a dialog (the one chosen in the list, except a shell), or undefined */
export function defaultAgent() {
  const own = ownSeats().filter((s) => !isShell(s.kind));
  return (own.find((s) => s.id === S.ui.agent) || own[0])?.id;
}
export function pasteToAgent(agent, text, { submit = false, focus = true } = {}) {
  // Text leaves for the AI here, so always remove control characters such as ESC. An end-of-paste sequence (ESC[201~)
  // in the data
  // would end the paste, and the rest would arrive as typed keys and be submitted at each line break (stripControls
  // in shared/model.js).
  if (IS_VIEW) return { ok: false, reason: VIEW_NOTE };
  text = stripControls(text);
  const seat = seatOf(agent);
  if (!seat) return { ok: false, reason: localized('Start an AI in the AI panel before sending.') };
  agent = seat.id;
  const t = terms.get(agent);
  if (!agentReady(agent)) return { ok: false, reason: localized('Choose {agent} in the list of AIs to start it before sending.', { agent: seatName(agent) }) };
  if (asksUser(t)) return { ok: false, reason: localized('{agent} is waiting for your answer in the AI panel. Answer it there, and then send again.', { agent: seatName(agent) }) };
  if (agent !== S.ui.agent) { keepFocus = !focus; try { setUI({ agent }, { type: 'agent', agent }); show(agent); } finally { keepFocus = false; } }
  const windowsCodex = S.platform === 'win32' && seat.kind === 'codex';
  const input = (data) => send({ type: 'pty', op: 'input', agent, data });
  if (t.term.modes.bracketedPasteMode) {
    // In Codex on Windows, xterm's paste turns line breaks into CR, like Enter, which can submit the text midway.
    // Keep LF, and replace tabs, which look like the Tab key, with spaces.
    if (windowsCodex) input(`\x1b[200~${text.replace(/\t/g, '  ')}\x1b[201~`);
    else { pasting = true; try { t.term.paste(text); } finally { pasting = false; } }
  } else input(text.replace(/\s*\n+\s*/g, ' / ').replace(/\t/g, '  '));
  if (submit) setTimeout(() => {
    if (t.exited || asksUser(t)) return;
    // In Codex on Windows, send → to finish processing the paste, then Enter.
    // Enter alone can be taken as another line break of the paste.
    const right = t.term.modes.applicationCursorKeysMode ? '\x1bOC' : '\x1b[C';
    input(windowsCodex ? right + '\r' : '\r');
  }, 600);
  // Sending also works while the terminal is hidden, because the AI keeps running. The AI button in the toolbar shows
  // its reply.
  // When only filling in the input, show the terminal, because the user continues typing.
  if (!focus) return { ok: true };
  if (aiAway(agent)) notify(submit ? localized('Sent to AI (it is in another window)') : localized('Inserted in the AI prompt in the other window. Continue there.'), 'success');
  else if (S.ui.aiOpen === false && submit) notify(localized('Sent to {agent}. Open AI in the toolbar to view the reply.', { agent: seatName(agent) }), 'success');
  else { if (S.ui.aiOpen === false) setUI({ aiOpen: true }); setTimeout(() => { fitNow(agent); t.term.focus(); }, 50); }
  return { ok: true };
}

export function mountTerminal(el) {
  host = el;
  if (!window.Terminal) {
    host.append(h('p', { class: 'muted pad' }, localized('The terminal component could not load. Run npm ci in the app folder.')));
    return;
  }
  countEl = h('span', { class: 'ai-count' });
  listEl = h('div', { class: 'seats' });
  stack = h('div', { class: 'term-stack' });
  // Plugin buttons, such as the one that sends the comments to AI with their number (barItems in app/core.js with
  // where: 'terminal').
  // Rebuilt when plugins change.
  const slot = h('span', { class: 'term-slot' });
  const drawSlot = () => slot.replaceChildren(...barItemsFor('terminal'));
  on('registry', drawSlot); on('plugins', drawSlot); drawSlot();
  // Label shown only while keys go to this AI panel. lbl and lbl2 are hidden when the panel is narrow (.ai-tools in
  // app/style.css), and the buttons move below the tabs together.
  const badge = h('span', { class: 'kb-badge', title: localized('Keyboard input goes to the AI terminal. Click the map to edit it.') }, '⌨', h('span', { class: 'lbl' }, localized(' Input active')));
  const selection = h('button', { class: 'mini', title: localized('Write references to selected nodes in the AI prompt. You write the rest. To ask AI to check them, press Ctrl+Shift+K.'), onclick: sendSelectionToAI }, localized('📎 Reference'), h('span', { class: 'lbl' }, localized(' selection')));
  const redraw = h('button', { class: 'mini', 'data-key': 'ai-redraw', title: localized('Redraw the text of the AI panel if it looks outdated or broken. The AI keeps running.'), onclick: () => { fetchAgain(current()); terms.get(current())?.term.focus(); } }, localized('Redraw'));
  const restart = h('button', { class: 'mini', title: localized('End this AI session and start a new one'), onclick: () => {
    const agent = current();
    if (!terms.has(agent)) return;
    send({ type: 'pty', op: 'kill', agent });
    setTimeout(() => start(agent, true), 300);
  } }, localized('Restart'));
  const move = IS_AI ? h('button', { class: 'mini', title: localized('Return AI to the main window and close this window. The AI keeps running.'), onclick: () => bringAIBack() }, '↩', h('span', { class: 'lbl2' }, localized(' Return to main'))) : null;
  const add = IS_AI ? null : h('button', { class: 'mini', 'data-key': 'ai-add', title: localized('Start another AI. They work at the same time.'), onclick: (e) => openAddAI(e.currentTarget) }, localized('＋ AI'));
  host.append(...[h('div', { class: 'ai-head' }, countEl, add, h('div', { class: 'ai-tools' }, badge, slot, IS_AI ? null : selection, redraw, restart, move)), IS_AI ? null : listEl, stack].filter(Boolean));
  on('hello', async () => {
    Unicode11 = await unicodeReady;
    // After reconnecting, the output sent in the meantime is missing here. Get the whole terminal again. An AI that
    // ended in the meantime must not start again by itself.
    for (const [id, x] of terms) {
      if (!x.started || x.exited) continue;
      if (S.runningAgents?.includes(id)) fetchAgain(id); else showEnd(x);
    }
    show(current());
    if (!IS_AI) requestAnimationFrame(() => { for (const id of S.runningAgents || []) if (seatOf(id)?.id === id && id !== current() && !terms.has(id)) { create(id); start(id); } }); // They keep running, so requests can go to them without opening them first
  });
  on('seats', syncSeats);
  on('locks', drawList); on('maps', drawList);
  on('pty', (m) => {
    const t = terms.get(m.agent);
    if (!t) return;
    if (m.op === 'data') { t.lastDataAt = Date.now(); t.outputCount += 1; t.term.write(m.data); }
    else if (m.op === 'replay') { t.lastDataAt = Date.now(); t.outputCount += 1; replay(t.term, m.data); }
    else if (m.op === 'exit') showEnd(t, m.text ? unpackText(m.text) : m.hint);
  });
  // After an AI returned from another window, draw it again at the width of this window (meanwhile the output was
  // wrapped at the width of the other window)
  on('ai-window', ({ seat, away }) => {
    const t = terms.get(seat);
    if (!away && t?.started && !t.exited) { t.started = false; if (seat !== current()) start(seat); }
    if (!IS_AI) show(current());
  });
  on('ui', (p) => {
    if (!p) return;
    if (!IS_AI && 'agent' in p) show(S.ui.agent);
    else if ('map' in p) drawList();
  });
  // Show the terminal even if hidden when the user continues typing there, for example after inserting the selection
  on('focus-terminal', () => {
    const id = current();
    if (aiAway(id)) { notify(localized('Inserted in the AI prompt in the other window. Continue there.'), 'success'); return; }
    if (S.ui.aiOpen === false) setUI({ aiOpen: true });
    requestAnimationFrame(() => { fitNow(id); terms.get(id)?.term.focus(); });
  });
  new ResizeObserver(() => fitNow(current())).observe(stack);
}
