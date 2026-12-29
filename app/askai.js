// Confirmation before a request to the AI in the terminal: what it is about, what the AI will do, and an optional
// instruction from the user. Nothing is sent until the user presses Ask AI.
import { h, notify } from '/app/core.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { composeRequest } from '/app/aimessage.js';
import { defaultAgent, pasteToAgent } from '/app/panels/terminal.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

/**
 * from: name of the screen part. task: what to do (first line of the overall instruction). items: targets made with tag.
 * before: called before sending, false stops. failed: called if the text could not be sent.
 */
export function askAI({ id, from, title, note, task = '', rules = [], items = [], intent = 'edit', placeholder = '', before = null, failed = null }) {
  const extra = h('textarea', { rows: 2, placeholder });
  const send = async () => {
    const message = composeRequest({ from, intents: [intent], items, rules, overall: [task, extra.value.trim()].filter(Boolean).map(String).join('\n') });
    if (before && !await before()) return;
    const r = pasteToAgent(defaultAgent(), message, { submit: true });
    if (!r.ok) { notify(r.reason, 'warn'); failed?.(); return; }
    win.close();
    notify(t('Asked AI. It continues in the terminal.'), 'success');
  };
  const win = openDialog({ id, cls: 'fb-dialog gi-ask', title, note, hasDraft: () => !!extra.value.trim(), content: h('div', {},
    h('div', { class: 'flabel' }, t('Additional instructions for AI (optional)')), extra,
    h('div', { class: 'btns' }, h('button', { onclick: () => win.close() }, t('Cancel')), confirmAction(h('button', { onclick: send }, t('Ask AI'))))) });
  if (win) extra.focus();
}
