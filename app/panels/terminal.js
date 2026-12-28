// AI panel: runs the CLI of an AI agent in a real terminal (xterm.js)
import { S, on, send, setUI, h, notify, VIEW_NOTE } from '/app/core.js';
import { sendSelectionToAI } from '/app/actions.js';
import { barItems, barItemsFor } from '/app/core.js';
import { stripControls } from '/shared/model.js';
import { IS_AI, IS_VIEW } from '/app/subwindow.js';
import { aiAway, openAIWindow, bringAIBack } from '/app/windows.js';
import { SHELL_LABEL } from '/shared/reserved.js';
import { textFor, unpackText } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

const terms = new Map(); // agent -> { term, fit, el, started, exited }
let host, stack, tabsEl;
function agentLabel(id) {
  const label = S.config.agents?.[id]?.label;
  return id === 'shell' && ['Shell', SHELL_LABEL].includes(label) ? localized('Shell') : label || id;
}
// The window that shows the AI terminal decides its size (nothing is sent while it is hidden or in another window, so
// that two windows do not compete for the width)
const shown = () => !aiAway() && host.clientWidth > 50;
let pasting = false; // Pasting from this window (such as sending comments) works even while the terminal is in another window
function fitNow(agent) {
  const t = terms.get(agent);
  if (!t || !shown()) return;
  try { t.fit.fit(); } catch { return; }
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
  const t = { term, fit, el, started: false, exited: false };
  term.onData((data) => {
    if (t.exited) { if (data === '\r') start(agent, true); return; }
    if (aiAway() && !pasting) return; // Prevents automatic replies to terminal queries from arriving once per window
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
  if (restart) { t.term.reset(); t.exited = false; t.started = false; }
  if (t.started) return;
  t.started = true;
  const see = shown();
  if (see) { try { t.fit.fit(); } catch { /* Hidden */ } t.size = t.term.cols + 'x' + t.term.rows; }
  send({ type: 'pty', op: 'start', agent, locale: S.locale, ...(see ? { cols: t.term.cols, rows: t.term.rows } : {}) });
}

function show(agent) {
  if (!S.config.agents?.[agent]) {
    // If the saved AI is no longer in config.json, use the first one. Update the state too, so that the restart
    // button refers to the right AI.
    agent = Object.keys(S.config.agents || {})[0];
    if (agent) setUI({ agent });
  }
  if (!agent) return;
  const t = terms.get(agent) || create(agent);
  for (const [a, x] of terms) x.el.classList.toggle('on', a === agent);
  tabsEl.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.agent === agent));
  requestAnimationFrame(() => { fitNow(agent); start(agent); t.term.focus(); });
}

/** Whether the terminal of the AI has been started in this window. */
export const agentReady = (agent) => { const t = terms.get(agent); return !!t && t.started && !t.exited; };

/**
 * Paste text with several lines into the AI input. submit: true also sends Enter.
 * Plain line breaks would submit each line, so use bracketed paste, which the CLI recognizes as a paste.
 * If the CLI does not support it, send the text as one line.
 */
/** AI that receives requests sent without a dialog (current AI tab, except the shell) */
export function defaultAgent() {
  const agents = Object.entries(S.config.agents || {}), isShell = (id) => id === 'shell';
  return !isShell(S.ui.agent) && S.config.agents?.[S.ui.agent] ? S.ui.agent : (agents.find(([id]) => !isShell(id)) || agents[0])?.[0];
}
export function pasteToAgent(agent, text, { submit = false } = {}) {
  // Text leaves for the AI here, so always remove control characters such as ESC. An end-of-paste sequence (ESC[201~)
  // in the data
  // would end the paste, and the rest would arrive as typed keys and be submitted at each line break (stripControls
  // in shared/model.js).
  if (IS_VIEW) return { ok: false, reason: VIEW_NOTE };
  text = stripControls(text);
  const t = terms.get(agent);
  if (!agentReady(agent)) return { ok: false, reason: localized('Open the {agent} tab to start it before sending.', { agent: agentLabel(agent) }) };
  if (agent !== S.ui.agent) { setUI({ agent }, { type: 'agent', agent }); show(agent); }
  const windowsCodex = S.platform === 'win32' && agent === 'codex';
  const input = (data) => send({ type: 'pty', op: 'input', agent, data });
  if (t.term.modes.bracketedPasteMode) {
    // In Codex on Windows, xterm's paste turns line breaks into CR, like Enter, which can submit the text midway.
    // Keep LF, and replace tabs, which look like the Tab key, with spaces.
    if (windowsCodex) input(`\x1b[200~${text.replace(/\t/g, '  ')}\x1b[201~`);
    else { pasting = true; try { t.term.paste(text); } finally { pasting = false; } }
  } else input(text.replace(/\s*\n+\s*/g, ' / ').replace(/\t/g, '  '));
  if (submit) setTimeout(() => {
    if (t.exited) return;
    // In Codex on Windows, send → to finish processing the paste, then Enter.
    // Enter alone can be taken as another line break of the paste.
    const right = t.term.modes.applicationCursorKeysMode ? '\x1bOC' : '\x1b[C';
    input(windowsCodex ? right + '\r' : '\r');
  }, 400);
  // Sending also works while the terminal is hidden, because the AI keeps running. The AI button in the toolbar shows
  // its reply.
  // When only filling in the input, show the terminal, because the user continues typing.
  if (aiAway()) notify(submit ? localized('Sent to AI (it is in another window)') : localized('Inserted in the AI prompt in the other window. Continue there.'), 'success');
  else if (S.ui.aiOpen === false && submit) notify(localized('Sent to {agent}. Open AI in the toolbar to view the reply.', { agent: agentLabel(agent) }), 'success');
  else { if (S.ui.aiOpen === false) setUI({ aiOpen: true }); setTimeout(() => { fitNow(agent); t.term.focus(); }, 50); }
  return { ok: true };
}

export function mountTerminal(el) {
  host = el;
  if (!window.Terminal) {
    host.append(h('p', { class: 'muted pad' }, localized('The terminal component could not load. Run npm ci in the app folder.')));
    return;
  }
  tabsEl = h('div', { class: 'tabs' });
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
  const restart = h('button', { class: 'mini', title: localized('End this AI session and start a new one'), onclick: () => {
    const agent = S.ui.agent;
    send({ type: 'pty', op: 'kill', agent });
    setTimeout(() => start(agent, true), 300);
  } }, localized('Restart'));
  const move = IS_AI ? h('button', { class: 'mini', title: localized('Return AI to the main window and close this window. The AI keeps running.'), onclick: bringAIBack }, '↩', h('span', { class: 'lbl2' }, localized(' Return to main')))
    : h('button', { class: 'mini', title: localized('Move AI to its own window, which leaves more room for the map here. The AI keeps running.'), onclick: openAIWindow }, '⧉', h('span', { class: 'lbl2' }, localized(' New window')));
  host.append(h('div', { class: 'ai-head' }, tabsEl, h('div', { class: 'ai-tools' }, badge, slot, selection, restart, move)), stack);
  on('hello', async () => {
    Unicode11 = await unicodeReady;
    tabsEl.replaceChildren(...Object.entries(S.config.agents || {}).map(([id]) => h('button', { class: 'tab', 'data-agent': id, onclick: () => { setUI({ agent: id }, { type: 'agent', agent: id }); show(id); } }, agentLabel(id))));
    show(S.ui.agent);
  });
  on('pty', (m) => {
    const t = terms.get(m.agent);
    if (!t) return;
    if (m.op === 'data') t.term.write(m.data);
    else if (m.op === 'replay') { t.term.reset(); t.term.write(m.data); }
    else if (m.op === 'exit') {
      t.exited = true;
      const hint = m.text ? unpackText(m.text) : m.hint;
      t.term.write(`\r\n\x1b[33m[${localized('Session ended{hint}', { hint: hint ? ': ' + hint : '' })}]\x1b[0m\r\n\x1b[90m${localized('Press Enter to restart.')}\x1b[0m\r\n`);
    }
  });
  // After returning from another window, draw again at the width of this window (meanwhile the output was wrapped at
  // the width of the other window)
  on('ai-window', (away) => { if (!away) requestAnimationFrame(() => { for (const [a, t] of terms) if (t.started && !t.exited) { t.term.reset(); t.started = false; if (a === S.ui.agent) start(a); } }); });
  if (IS_AI) on('ui', (p) => { if (p && 'agent' in p) show(S.ui.agent); }); // Follow changes of the receiving AI in the main window
  // Show the terminal even if hidden when the user continues typing there, for example after inserting the selection
  on('focus-terminal', () => {
    if (aiAway()) { notify(localized('Inserted in the AI prompt in the other window. Continue there.'), 'success'); return; }
    if (S.ui.aiOpen === false) setUI({ aiOpen: true });
    requestAnimationFrame(() => { fitNow(S.ui.agent); terms.get(S.ui.agent)?.term.focus(); });
  });
  new ResizeObserver(() => fitNow(S.ui.agent)).observe(stack);
}
