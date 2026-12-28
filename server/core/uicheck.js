// Automatic check of the UI rules (docs/UI_RULES.md), run by the core.
// Whenever a .js or .css file in app/ or plugins/ is saved, it runs tools/check-ui.mjs and records the event
// ui_rule_error on violations.
// The type contains "error", so it appears among the recent errors in the state attached for AI agents, whichever
// agent made the change.
// When the violations are gone, it records ui_rule_ok once. The same list of violations is not recorded again
import fs from 'node:fs';
import path from 'node:path';
import { checkUI } from '../../tools/check-ui.mjs';
import { textFor } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export function startUICheck(root, log) {
  let last = null, timer = null;
  const run = () => {
    let list;
    try { list = checkUI(root); } catch (err) { log('ui_rule_check_error', { error: err.message }); return; }
    const key = list.map((v) => `${v.rule}|${v.file}|${v.text}`).join('\n');
    if (key === last) return;
    const had = last;
    last = key;
    if (list.length) {
      log('ui_rule_error', {
        message: t('Found {value1} interface rule violations. See docs/UI_RULES.md, then run check_ui or node tools/check-ui.mjs to list them.', { value1: (list.length) }),
        items: list.slice(0, 5).map((v) => `[${v.rule} ${v.name}] ${v.file}:${v.line} ${v.message}`),
      });
    } else if (had) log('ui_rule_ok', { message: t('The interface now passes all rule checks') });
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(run, 1500); };
  for (const d of ['app', 'plugins']) {
    try { fs.watch(path.join(root, d), { recursive: true }, (_e, f) => { if (f && /\.(js|css|mjs)$/.test(String(f))) schedule(); }); } catch { /* Without the watcher, check_ui still works by hand */ }
  }
  schedule(); // At startup
}
/** Check now (AI tool check_ui) */
export const checkNow = (root) => { const list = checkUI(root); return { ok: !list.length, count: list.length, rules: 'docs/UI_RULES.md', violations: list }; };
