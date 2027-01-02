// Window of AI Hearing: start (or continue an earlier one), wait for the AI, answer, and see the result.
// server.js keeps every step in the data folder of the map, so closing this window or reloading the page only
// interrupts a hearing. A field being edited is never built again while the user types: each part is drawn only when
// its own contents change.
import { S, h, act, call, emit, keyHints, notify, select, setUI, copyText } from '/app/core.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { choices, pickRow } from '/app/choices.js';
import { handleLineEditKey, lineEditHints } from '/app/editkeys.js';
import { composeRequest, pathOf } from '/app/aimessage.js';
import { agentAsks, defaultAgent, pasteToAgent, waitForAgentReady } from '/app/panels/terminal.js';
import { ownSeats, isShell, kindLabel, openSeat, seatName, endSeat } from '/app/seats.js';
import { IS_MAIN } from '/app/subwindow.js';
import { setAttr, setText } from '/app/textplace.js';
import { oneLine } from '/shared/model.js';
import { textFor } from '/shared/t.js';
import { renderMarkdown } from '/plugins/markdown/render.js';
import { KEEP_ON, answerCount, collectContext, formatTranscript } from './logic.js';

const { t, tn } = textFor(import.meta.url);
const KEEP = 'hearing-window'; // sessionStorage: the open hearing and the answer being written, for a reload of the page
const STALL_MS = 10000; // An AI that is quiet for this long without asking has probably stopped or waits in the terminal

const readKept = () => { try { return JSON.parse(sessionStorage.getItem(KEEP)); } catch { return null; } };
const aiSeat = (id) => ownSeats().find((s) => s.id === id && !s.ended) || null;

/** Opens the windows of the plugin, one at a time. */
export function createHearing(api) {
  let open = null; // { id(): the hearing shown, raise(), close() }

  async function start(nodeId) {
    if (busyWindow()) return;
    if (!S.index.has(nodeId)) { notify(t('Select a node before starting AI Hearing.'), 'warn'); return; }
    if (S.deepIds.has(nodeId)) { notify(t('This node is in the deep layer. Return it to the surface before starting AI Hearing.'), 'warn'); return; }
    show({ map: S.ui.map, nodeId });
  }
  async function resume(map, id, kept = null) {
    if (open?.id() === id) { open.raise(); return; }
    if (busyWindow()) return;
    let rec;
    try { rec = await call('plugin_call', { map, plugin: 'hearing', tool: 'state', args: { id } }); }
    catch (err) { sessionStorage.removeItem(KEEP); if (!kept) notify(err.message, 'error'); return; }
    if (!open) show({ map, nodeId: rec.nodeId, rec, kept });
  }
  function busyWindow() {
    if (!open) return false;
    open.raise();
    notify(t('AI Hearing is already open. Close it first. Its conversation is kept.'), 'info');
    return true;
  }
  /** An AI asked or finished. If its window is closed, say so and offer to open it. */
  function onEvent(ev) {
    const d = IS_MAIN && ev?.type === 'plugin_hearing' ? ev.detail : null;
    if (!d) return;
    if (open?.id() === d.id) open.refresh();
    else if (['present', 'decide', 'finish'].includes(d.what)) notify({ present: t('AI Hearing has a new question.'), decide: t('AI Hearing is ready for your final decision.'), finish: t('AI Hearing has a result.') }[d.what], 'info', { key: 'hearing-' + d.id, label: t('Open'), run: () => resume(d.map, d.id) });
  }

  function show({ map, nodeId, rec = null, kept = null }) {
    const tool = (name, args = {}) => call('plugin_call', { map, plugin: 'hearing', tool: name, args });
    const meta = h('div', { class: 'hr-meta' }), past = h('div', { class: 'nm-sec' }), main = h('div', { class: 'nm-body' }), foot = h('div', { class: 'list-row nm-foot' });
    let dlg = null, closed = false, offs = [], timer = null, view = '', tick = () => {};
    let seat = rec?.seatId || '', added = '', briefed = kept?.briefed || '', busy = false, sentAt = kept ? Date.now() : 0, note = '', error = '';
    let hasDraft = () => false;

    // ---------- Sending to the AI ----------
    const keep = (draft) => { if (rec) sessionStorage.setItem(KEEP, JSON.stringify({ map, id: rec.id, briefed, draft: draft === undefined ? readKept()?.draft : draft })); };
    const request = (rule, lines) => composeRequest({ from: t('AI Hearing'), map, rules: [rule], overall: lines.filter(Boolean).map(String).join('\n') });
    /** First message to an AI, also when it takes over a hearing: it then reads everything with state */
    const briefing = () => request(`This is the AI Hearing "${rec.id}" on the map "${map}". First call plugin_call { map: "${map}", plugin: "hearing", tool: "state", args: { id: "${rec.id}", full: true } }, and follow its rules and next. Pass this id and this map in every call, also with other tools.`,
      [rec.history.length ? t('Continue this AI Hearing with me.') : t('Hold an AI Hearing with me about this node.'), rec.theme ? t('Theme: {theme}', { theme: rec.theme }) : t('The theme is open. Propose some first.')]);
    function answerText() {
      const last = rec.history.at(-1);
      return request(`AI Hearing "${rec.id}" on the map "${map}": go on with plugin_call { map, plugin: "hearing", tool: "present" or "finish", args: { id, … } }. If you no longer know the conversation, read state with full: true.`, [
        rec.finishRequested ? t('Wrap up now: show me a summary and options for the result.') 
          : last.decision === 'apply' ? t('My final decision: end the hearing and use the result this way.')
          : last.turn.stage === 'result' ? t('The result is there, but I want to continue this hearing.')
          : last.decision ? t('Do not use the result yet. Continue the hearing.') : t('My answer to question {n}:', { n: rec.history.length }),
        last.selectedLabels.length ? t('Selected: {items}', { items: last.selectedLabels.join(' / ') }) : '',
        last.freeText ? t('Free input: {text}', { text: limited(last.freeText) }) : '']);
    }
    const limited = (text) => (text.length > 4000 ? text.slice(0, 4000) + t('… (the rest is in state, turn {n})', { n: rec.history.length }) : text);
    /** Send to the AI in charge. An AI that does not know this hearing yet gets the briefing. */
    async function deliver({ again = false, fresh = false } = {}) {
      const text = again || briefed !== seat || !rec.history.length ? briefing() : answerText();
      error = ''; note = fresh ? t('Waiting for {name} to start…', { name: seatName(seat) }) : ''; sentAt = Date.now(); tick();
      const ready = await waitForAgentReady(seat, { fresh, timeoutMs: fresh ? 25000 : 3000, isAborted: () => closed,
        onAsk: (asking) => {
          note = asking ? t('{name} is asking something in the AI panel. Answer it there. The hearing then goes on by itself.', { name: seatName(seat) }) : t('Waiting for {name} to start…', { name: seatName(seat) });
          if (asking) setUI({ aiOpen: true, agent: seat });
          tick();
        } });
      if (closed) return;
      const sent = ready.ok ? pasteToAgent(seat, text, { submit: true, focus: false }) : { ok: false, reason: aiSeat(seat) ? t('{name} is not ready yet. When its prompt appears in the AI panel, press Send again.', { name: seatName(seat) }) : '' };
      note = ''; sentAt = Date.now();
      if (sent.ok) { briefed = seat; keep(); } else error = sent.reason;
      tick();
    }
    /** ID of the chosen AI. Starts it first if the choice is a new one. */
    async function seatFor(choice) {
      const [how, id] = [choice.slice(0, choice.indexOf(':')), choice.slice(choice.indexOf(':') + 1)];
      if (how === 'seat') return { id, fresh: false };
      const before = new Set(S.seats.map((s) => s.id));
      const found = await new Promise((resolve, reject) => {
        const check = () => { const s = ownSeats().find((x) => !before.has(x.id) && x.kind === id); if (s) { clearTimeout(wait); off(); resolve(s.id); } };
        const off = api.on('seats', check), wait = setTimeout(() => { off(); reject(new Error(t('The AI could not be started. Try again, or choose another one.'))); }, 10000);
        openSeat(id, map);
      });
      added = found;
      return { id: found, fresh: true };
    }
    /** Run one step at a time: a second click or key press while it runs does nothing. */
    async function once(run) {
      if (busy) return;
      busy = true;
      for (const b of dlg.w.querySelectorAll('.nm-foot button')) b.disabled = true;
      try { await run(); }
      catch (err) { error = err.message; }
      finally { busy = false; if (!closed) { draw(); tick(); } }
    }

    // ---------- Shared parts of the views ----------
    /** Choice of the AI: those that run now, or a new one. Drawn again only when this list changes. */
    function seatChoice() {
      let value = '', sign = '';
      const el = h('div');
      const redraw = () => {
        const run = ownSeats().filter((s) => !isShell(s.kind) && !s.ended);
        const list = [...run.map((s) => ['seat:' + s.id, t('{name} ({state})', { name: seatName(s.id), state: s.busy ? t('Working') : t('Waiting') }), t('Use this running AI in the AI panel')]),
          ...Object.keys(S.config.agents || {}).filter((k) => !isShell(k)).map((k) => ['new:' + k, t('+ Add {name}', { name: kindLabel(k) }), t('Start a new AI in the AI panel for this hearing')])];
        if (!list.some(([v]) => v === value)) value = [`seat:${seat}`, `seat:${defaultAgent()}`, list[0]?.[0]].find((v) => list.some(([x]) => x === v)) || '';
        const now = value + list.map(([v, text]) => v + text).join();
        if (now === sign) return;
        sign = now;
        el.replaceChildren(list.length ? pickRow(t('AI to use'), choices('hr-agent', list, value, (v) => { value = v; redraw(); })) : h('div', { class: 'hr-warn' }, t('No AI agent is configured in the AI panel.')));
      };
      redraw();
      return { el, redraw, get value() { return value; } };
    }
    /** Text field with the keys of the node editor: Enter confirms one line, and after a line break Ctrl+Enter does. */
    function lineField({ label, value = '', placeholder, help = '', confirmText, onInput, onConfirm }) {
      let long = value.includes('\n');
      const hints = h('div'), drawHints = (switched) => hints.replaceChildren(
        ...(switched ? [h('div', { class: 'mh-switched', role: 'status' }, t('The text now has a line break. Confirm with '), h('kbd', {}, 'Ctrl+Enter'))] : []),
        keyHints(lineEditHints(long, { confirmKey: false, confirmAction: confirmText, cancelLabel: false })));
      const setLong = (on) => { if (long !== on) { long = on; drawHints(on); } };
      const field = h('textarea', { rows: 3, value, placeholder, 'aria-label': label,
        oninput: () => { setLong(field.value.includes('\n')); onInput(field.value); },
        onkeydown: (e) => handleLineEditKey(e, { longMode: long, setLong, stop: false, onConfirm }) });
      drawHints(false);
      return { field, el: h('div', { class: 'nm-sec hr-field' }, h('div', { class: 'flabel' }, label), field, help ? h('span', { class: 'muted nm-help' }, help) : null, hints) };
    }
    /** Text from the AI, drawn as Markdown in a frame of its own */
    const card = (label, text) => h('div', { class: 'hr-card' }, h('div', { class: 'hr-label' }, label), renderMarkdown(h, text));
    const panelButton = () => h('button', { title: t('Opens the AI panel and shows the AI of this hearing at work. Nothing is sent, and this window stays open.'), onclick: () => setUI({ aiOpen: true, agent: seat }) }, t('View in AI panel'));
    const keptNote = () => h('span', { class: 'muted nm-help grow' }, t('You can close this window and continue later. The conversation is kept with the map.'));

    function drawMeta() {
      const here = S.ui.map === map && S.docMapName === map, node = here ? S.index.get(nodeId)?.node : null, theme = rec?.theme || rec?.currentTurn?.theme;
      meta.replaceChildren(...[
        here && node && pathOf(nodeId) ? h('span', { class: 'muted hr-crumb' }, pathOf(nodeId) + ' >') : null,
        h('b', {}, oneLine(node?.text ?? rec?.nodeText, 60)),
        theme ? h('span', { class: 'hr-badge' }, t('Theme: {theme}', { theme: oneLine(theme, 40) })) : null,
        rec && seat ? h('span', { class: 'hr-badge' }, seatName(seat)) : null,
        here ? (node ? null : h('span', { class: 'hr-warn' }, t('This node is no longer in the map.')))
          : [h('span', { class: 'hr-warn' }, t('This hearing is about the map “{map}”.', { map })), h('button', { class: 'mini', title: t('Shows the map of this hearing on the screen. This window stays open.'), onclick: () => act('open_map', { name: map }) }, t('Open this map'))],
      ].flat().filter(Boolean));
    }
    function drawPast() {
      if (!rec?.history.length) { past.replaceChildren(); return; }
      const wasOpen = past.querySelector('details')?.open;
      past.replaceChildren(h('details', { open: wasOpen || false },
        h('summary', { title: t('Shows or hides the earlier questions and your answers') }, tn('Conversation so far ({count} answers)', answerCount(rec.history)),
          h('button', { class: 'mini hr-copy', title: t('Copies all questions and your answers so far to the clipboard as text. Nothing is sent to the AI.'), onclick: (e) => { e.preventDefault(); copyText(formatTranscript({ mapName: map, nodeText: rec.nodeText, theme: rec.theme, history: rec.history, summary: rec.result?.summary || rec.currentTurn?.summary || '', locale: S.locale }), t('Hearing transcript')); } }, t('⧉ Copy transcript'))),
        h('div', { class: 'hr-past' }, rec.history.map((x, i) => h('div', { class: 'nm-cpanel' },
          h('b', {}, x.turn.stage === 'result' ? t('Result') : [t('Turn {n}: {q}', { n: i + 1, q: x.turn.question }), x.decision ? t(' (Final check)') : '']),
          x.turn.stage === 'result' ? h('div', {}, x.turn.summary) : null,
          x.decision === 'continue' ? h('div', {}, t('Continue the hearing')) : null,
          x.selectedLabels.length ? h('div', {}, t('Selected: {items}', { items: x.selectedLabels.join(' / ') })) : null,
          x.freeText ? h('div', {}, t('Free input: {text}', { text: x.freeText })) : null)))));
    }

    // ---------- Start ----------
    function startView() {
      const ai = seatChoice(), amount = h('div', { class: 'muted nm-help' }), records = h('div', { class: 'nm-sec' }), scopeBox = h('div');
      const node = S.index.get(nodeId)?.node, kids = node?.children.length || 0;
      let scope = kids ? 'branch' : 'node', theme = '';
      hasDraft = () => !!theme.trim();
      const drawScope = () => {
        const c = collectContext({ root: node || { id: nodeId, children: [] } }, nodeId, scope), all = scope === 'branch' ? c.total : collectContext({ root: node || { id: nodeId, children: [] } }, nodeId, 'branch').total;
        scopeBox.replaceChildren(pickRow(t('Scope'), choices('hr-scope', [
          ['branch', t('Node and all descendants ({count})', { count: all }), t('Include this node and every descendant below it')],
          ['children', t('Node and direct children ({count})', { count: 1 + kids }), t('Include only this node and its immediate children')],
          ['node', t('This node only'), t('Focus only on this node itself')],
        ], scope, (v) => { scope = v; drawScope(); })));
        amount.replaceChildren(c.listed < c.total ? t('AI first gets {listed} of {total} nodes, from the top level down. It reads the others when it needs them.', { listed: c.listed, total: c.total }) : tn('AI gets all {count} nodes in this scope.', c.total));
      };
      drawScope();
      const begin = () => once(async () => {
        if (!ai.value) return;
        error = ''; warn.hidden = true;
        const chosen = await seatFor(ai.value);
        if (closed) return;
        rec = await tool('start', { nodeId, scope, theme: theme.trim(), seatId: chosen.id });
        seat = chosen.id; briefed = '';
        if (closed) return;
        keep(null); draw();
        await deliver({ fresh: chosen.fresh });
        if (!closed) dlg.w.focus({ preventScroll: true });
      });
      const warn = h('div', { class: 'hr-warn', hidden: !error }, error);
      const { field, el } = lineField({ label: t('Theme (optional)'), placeholder: t('Example: clarify goals and risks (leave blank to get suggestions)'), help: t('Leave blank and AI will propose hearing themes as choices in the first turn.'), confirmText: t('Start hearing'), onInput: (v) => { theme = v; }, onConfirm: begin });
      tool('list').then((list) => {
        if (!list.length || closed || rec) return;
        const mine = list.filter((x) => x.nodeId === nodeId), others = list.filter((x) => x.nodeId !== nodeId);
        const row = (x) => h('div', { class: 'nm-file' }, h('span', { class: 'nm-fname' }, h('b', {}, x.theme || t('(No theme yet)')),
          h('span', { class: 'muted nm-path' }, t('{node} · {date} · {count} answers', { node: oneLine(x.nodeText, 30), date: new Date(x.updatedAt).toLocaleString(S.locale, { dateStyle: 'short', timeStyle: 'short' }), count: x.turns }))),
        h('button', { class: 'mini', title: x.phase === 'done' ? t('Opens this finished hearing. You can read its result, and continue it from there.') : t('Opens this hearing where you left off.'), onclick: () => { dlg.close(); resume(map, x.id); } }, x.phase === 'done' ? t('View or continue') : t('Continue')));
        const box = (title, rows) => (rows.length ? h('details', { open: rows.some((x) => x.phase !== 'done') && rows === mine }, h('summary', {}, title), h('div', { class: 'hr-past' }, rows.map(row))) : null);
        records.replaceChildren(...[box(tn('Earlier hearings about this node ({count})', mine.length), mine), box(tn('Other hearings in this map ({count})', others.length), others)].filter(Boolean));
      }).catch((err) => notify(err.message, 'error'));
      main.replaceChildren(records, warn, h('div', { class: 'nm-sec' }, scopeBox, amount), ai.el, el);
      foot.replaceChildren(h('span', { class: 'muted nm-help grow' }, t('The conversation is saved in the data folder of this map.')), h('button', { title: t('Closes this window without starting. Nothing is sent to the AI.'), onclick: () => dlg.requestClose() }, t('Cancel')), confirmAction(h('button', { title: t('Sends the scope and the theme to the chosen AI, and its first question appears here. The map does not change until you decide on a result.'), onclick: begin }, t('Start hearing'))));
      tick = () => { ai.redraw(); warn.hidden = !error; warn.replaceChildren(error); for (const b of foot.querySelectorAll('button')) b.disabled = busy; };
      field.focus();
    }

    // ---------- Waiting for the AI ----------
    function waitView() {
      hasDraft = () => false;
      const head = h('b', { class: 'grow', role: 'status' }), time = h('span', { class: 'muted nm-help' }), text = h('div', { class: 'nm-help' }), ai = seatChoice();
      const other = h('div', { class: 'nm-sec', hidden: true }, ai.el, h('div', { class: 'list-row' }, h('button', { title: t('Hands this hearing over to the AI chosen above. It reads the conversation so far and goes on from here.'), onclick: () => once(async () => {
        error = '';
        const chosen = await seatFor(ai.value);
        if (closed) return;
        rec = await tool('hand', { id: rec.id, seatId: chosen.id });
        seat = chosen.id; drawMeta();
        await deliver({ again: true, fresh: chosen.fresh });
      }) }, t('Continue with this AI'))));
      const again = h('button', { title: t('Sends the request to the same AI once more, for when it does not react. Your answers so far are kept. Not needed while the AI is thinking.'), onclick: () => once(() => deliver({ again: true })) }, t('Send again'));
      const applying = rec.history.at(-1)?.decision === 'apply';
      let quietSince = Math.max(sentAt, 0), shownState = '';
      main.replaceChildren(h('div', { class: 'nm-cpanel' }, h('div', { class: 'list-row' }, head, time), text, other));
      foot.replaceChildren(panelButton(), again, keptNote());
      tick = () => {
        const s = aiSeat(seat), name = seatName(seat), now = Date.now();
        if (s?.busy || busy) quietSince = now;
        const state = busy ? 'send' : !s ? 'gone' : error ? 'error' : agentAsks(seat) ? 'asks' : now - Math.max(quietSince, sentAt) > STALL_MS ? 'quiet' : 'work';
        time.replaceChildren(sentAt && state !== 'gone' ? tn('{count} sec elapsed', Math.max(0, Math.floor((now - sentAt) / 1000))) : '');
        ai.redraw();
        again.disabled = busy || !s;
        const key = [state, name, error, note].join('|');
        if (key === shownState) return;
        shownState = key;
        head.replaceChildren({ send: t('Sending to {name}…', { name }), gone: t('{name} has ended.', { name }), error: t('Could not reach {name}.', { name }), quiet: t('{name} is not working now.', { name }), asks: t('{name} is waiting for your answer.', { name }), work: applying ? t('{name} is carrying out your decision…', { name }) : t('{name} is thinking…', { name }) }[state]);
        text.replaceChildren({ send: note, gone: t('The conversation is kept. Choose an AI to continue with.'), error, quiet: t('It may be asking something in the AI panel. If not, press Send again, or continue with another AI.'), asks: t('{name} is asking something in the AI panel. Answer it there. The hearing then goes on by itself.', { name }), work: applying ? t('The result appears here when it is done.') : t('The next question appears here automatically.') }[state]);
        text.className = 'nm-help' + (['gone', 'error'].includes(state) ? ' hr-warn' : '');
        other.hidden = !['gone', 'error', 'asks', 'quiet'].includes(state);
      };
    }

    // ---------- Answering ----------
    // The final check (stage decide) has its own words in this window, whatever the AI writes: that the hearing ends here,
    // that nothing is in the map yet, and the choice to go on. The button says what happens
    function turnView() {
      const turn = rec.currentTurn, n = rec.history.length + 1, decide = turn.stage === 'decide', multi = turn.selectionMode === 'multiple';
      const draft = readKept()?.draft?.turn === n ? readKept().draft : null, picked = new Set(draft?.ids || []);
      let text = draft?.text || '';
      const empty = () => !picked.size && !text.trim();
      hasDraft = () => !empty();
      const send = (finishRequested) => once(async () => {
        if (!finishRequested && empty()) return;
        error = '';
        rec = await tool('answer', { id: rec.id, turn: n, selectedIds: [...picked], freeText: text, finishRequested });
        keep(null);
        if (closed) return;
        draw();
        if (aiSeat(seat)) await deliver();
      });
      const sendButton = h('button', { onclick: () => send(false) });
      // Text of the button, and what happens when it is pressed
      const SEND = {
        sendEmpty: [t('Send answer'), t('Choose an option or write an answer first. Then you can send it.')],
        send: [t('Send answer'), t('Sends your choice and text to the AI, and the next question appears here. The map does not change yet.')],
        decideEmpty: [t('Decide'), t('First choose above what to do with this result.')],
        apply: [t('Decide, and end the hearing'), t('The AI now uses the result in the way you chose, and the hearing ends. Changes to the map can be undone with Ctrl+Z, and you can still continue the hearing afterwards.')],
        goOn: [t('Continue the hearing'), t('Applies nothing, and goes on with the hearing. What you wrote is sent to the AI.')],
      };
      let shown = '';
      const drawButton = () => {
        sendButton.disabled = busy || empty();
        const now = !decide ? (empty() ? 'sendEmpty' : 'send') : empty() ? 'decideEmpty' : picked.size && !picked.has(KEEP_ON) ? 'apply' : 'goOn';
        if (now === shown) return;
        shown = now;
        setText(sendButton, SEND[now][0], 'button');
        setAttr(sendButton, 'title', SEND[now][1], 'tooltip');
      };
      const changed = () => { drawButton(); keep({ turn: n, ids: [...picked], text }); };
      const option = (o) => h('label', { class: 'nm-method hr-opt' },
        h('input', { type: multi ? 'checkbox' : 'radio', name: 'hr-option', value: o.id, checked: picked.has(o.id), onclick: (e) => {
          const was = picked.has(o.id);
          if (!multi) picked.clear();
          if (was) picked.delete(o.id); else picked.add(o.id);
          e.target.checked = !was;
          changed();
        } }),
        h('span', {}, h('b', {}, o.label), o.detail ? h('span', { class: 'nm-help' }, o.detail) : null));
      const warn = h('div', { class: 'hr-warn' });
      const { el } = lineField({ ...(decide ? { label: t('Anything else to say (optional)'), help: t('With a way to use the result, this is passed on as an extra wish. Without one, the hearing goes on with it.') }
        : { label: t('Free input (alternative, extra detail, or overall feedback)'), placeholder: turn.freeInputHint || t('Write another option, add detail to your selection, or give feedback on the hearing') }),
      value: text, confirmText: decide ? t('Decide') : t('Send answer'), onInput: (v) => { text = v; changed(); }, onConfirm: () => send(false) });
      main.replaceChildren(...[
        decide ? h('div', { class: 'hr-final', role: 'status' }, h('b', {}, t('Final check: this hearing ends here')), h('div', {}, t('This result is not in the map yet. Read it, and decide below what to do with it.'))) : null,
        turn.summary ? card(decide ? t('Result to decide on') : t('Summary'), turn.summary) : null,
        turn.explanation ? card(t('Explanation by AI'), turn.explanation) : null,
        decide ? h('div', { class: 'nm-sec hr-ask', role: 'radiogroup', 'aria-label': t('What do you want to do with this result?') },
          h('div', { class: 'hr-question' }, t('What do you want to do with this result?')),
          h('div', { class: 'hr-label' }, t('End the hearing and use the result')),
          turn.question ? h('div', { class: 'nm-help' }, turn.question) : null,
          turn.options.map(option),
          h('div', { class: 'hr-label' }, t('Do not end it yet')),
          option({ id: KEEP_ON, label: t('Continue the hearing'), detail: t('Nothing is applied. Write below what to change or to talk about, or let AI ask.') }))
        : h('div', { class: 'nm-sec hr-ask', role: multi ? 'group' : 'radiogroup', 'aria-label': turn.question },
          h('div', { class: 'hr-label' }, t('Question')),
          h('div', { class: 'hr-question' }, turn.question, h('span', { class: 'muted nm-help' }, multi ? t(' (multiple choices allowed)') : t(' (choose one, click again to clear)'))),
          turn.options.map(option)),
        el, warn].filter(Boolean));
      foot.replaceChildren(...[
        decide ? h('button', { title: t('Copies the result shown above to the clipboard. Nothing is sent or decided.'), onclick: () => copyText(turn.summary, t('Summary text')) }, t('⧉ Copy summary')) : h('button', { title: t('Ends the questions: the AI sums up the answers so far, and you choose what to do with the result. What you have chosen or written here is sent too. The map does not change yet, and you can still continue the hearing.'), onclick: () => send(true) }, t('Move to summary & options')),
        aiSeat(seat) ? panelButton() : null, h('span', { class: 'grow' }), confirmAction(sendButton)].filter(Boolean));
      main.scrollTop = 0;
      tick = () => { warn.replaceChildren(error); for (const b of foot.querySelectorAll('button')) b.disabled = busy; drawButton(); };
    }

    // ---------- Result ----------
    function doneView() {
      let text = '';
      hasDraft = () => !!text.trim();
      const go = () => once(async () => {
        error = '';
        rec = await tool('reopen', { id: rec.id, freeText: text });
        keep(null);
        if (closed) return;
        draw();
        if (aiSeat(seat)) await deliver(); // Otherwise the next view offers the AIs to choose from
      });
      const warn = h('div', { class: 'hr-warn' }), more = h('div', { class: 'nm-sec' });
      const goOn = h('button', { title: t('Opens a field for what to talk about next. Nothing is sent yet.'), onclick: () => {
        const { field, el } = lineField({ label: t('What to talk about next (optional)'), placeholder: t('Example: change the heading once more (leave blank and AI asks)'), help: t('What is already in the map stays. Further changes again need your final decision.'), confirmText: t('Continue the hearing'), onInput: (v) => { text = v; }, onConfirm: go });
        more.replaceChildren(el);
        goOn.replaceWith(confirmAction(h('button', { title: t('Goes on with this hearing, and sends what you wrote to the AI. What is already in the map stays.'), onclick: go }, t('Continue the hearing'))));
        field.focus();
        field.scrollIntoView({ block: 'nearest' });
      } }, t('Continue this hearing…'));
      const r = rec.result || {}, changed = r.changedIds || [];
      main.replaceChildren(...[
        h('div', { class: 'hr-final', role: 'status' }, h('b', {}, t('The hearing has ended. You can still continue it.'))),
        card(t('Result'), r.summary || t('AI Hearing is complete.')),
        changed.length ? h('div', { class: 'list-row' }, h('button', { title: t('Selects the nodes that this hearing changed, and shows them on the map. Nothing is changed.'), onclick: async () => {
          if (S.ui.map !== map && !await act('open_map', { name: map })) return;
          const there = changed.filter((id) => S.index.has(id));
          if (there.length) { select(there); emit('cmd', { name: 'focus', id: there[0] }); } else notify(t('The changed nodes are no longer in the map.'), 'info');
        } }, tn('Select changed nodes ({count})', changed.length))) : null,
        r.copyText ? h('div', { class: 'nm-sec hr-field' }, h('div', { class: 'flabel' }, t('Copyable summary'), h('button', { class: 'mini', title: t('Copies the text below to the clipboard.'), onclick: () => copyText(r.copyText, t('Summary text')) }, t('⧉ Copy text'))), h('textarea', { rows: 5, readonly: true, value: r.copyText })) : null,
        more, warn,
      ].filter(Boolean));
      foot.replaceChildren(h('span', { class: 'muted nm-help grow' }, t('This conversation is kept. You can read or continue it from the start window.')),
        h('button', { title: t('Opens the start window for a new hearing about the same node. This hearing is kept.'), onclick: () => { sessionStorage.removeItem(KEEP); rec = null; error = ''; draw(); } }, t('Start another theme')), goOn);
      tick = () => { warn.replaceChildren(error); for (const b of foot.querySelectorAll('button')) b.disabled = busy; };
    }

    /** Show the view of the present step. Nothing is drawn again if it is the same step. */
    function draw() {
      drawMeta();
      const key = rec ? [rec.id, rec.phase, rec.history.length].join() : 'start';
      if (key === view) return;
      view = key;
      const inside = dlg.w.contains(document.activeElement);
      drawPast();
      ({ waiting: waitView, turn: turnView, done: doneView }[rec?.phase] || startView)();
      tick();
      if (rec && inside) dlg.w.focus({ preventScroll: true });
    }
    async function refresh() {
      if (!rec || closed) return;
      let now;
      try { now = await tool('state', { id: rec.id }); } catch (err) { error = err.message; tick(); return; }
      if (closed || !rec || now.id !== rec.id || now.updatedAt < rec.updatedAt) return;
      const before = rec.phase;
      rec = now; seat = rec.seatId;
      draw();
      if (before === 'waiting' && rec.phase !== 'waiting') dlg.raise();
    }

    dlg = openDialog({
      id: 'hearing', cls: 'fb-dialog hr-dialog', title: t('AI Hearing'), content: [meta, past, main, foot],
      closeOnAway: false, // ui-rule-ok: W10 the user looks at the map and the AI terminal during the hearing
      confirmOnClose: true, hasDraft: () => hasDraft(),
      onClose: () => {
        closed = true; open = null;
        clearInterval(timer); offs.forEach((off) => off());
        sessionStorage.removeItem(KEEP);
        // The AI that was added for this hearing is no longer needed after the result. Before that, it goes on
        const s = added && rec?.phase === 'done' ? aiSeat(added) : null;
        if (s) endSeat(s);
      },
    });
    if (!dlg) return;
    open = { id: () => rec?.id, raise: dlg.raise, close: dlg.close, refresh };
    offs = [api.on('seats', () => tick()), api.on('doc', drawMeta), api.on('status', () => { if (S.core?.status === 'ok') refresh(); })];
    timer = setInterval(() => tick(), 1000);
    if (rec) keep(kept?.draft ?? null);
    draw();
  }

  return {
    start, resume, onEvent,
    close: () => open?.close(),
    /** After a reload of the page, show the hearing that was open again. */
    restore: () => { const kept = IS_MAIN && readKept(); // A window opened from this one starts with a copy of sessionStorage
       if (kept?.id) resume(kept.map, kept.id, kept);
    },
  };
}
