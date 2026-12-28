// Automatic check of the UI rules (docs/UI_RULES.md).
// By hand: node tools/check-ui.mjs (lists violations and exits with code 1)
// Automatically: the core (server/core/uicheck.js) runs it whenever app/ or plugins/ is saved. Violations appear as
// ui_rule_error in get_events and as errors in the state attached for AI agents
// AI tool: check_ui
// Exceptions: if a line has a good reason not to follow a rule, add the comment "ui-rule-ok: reason" on the same line
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unreadKanji } from '../app/yomi.js';

const ROOT_DEFAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Shared window part (the only place that may build window frames, headings, and close buttons) */
const WINDOW_FILES = ['app/window.js'];
/**
 * Files that may add floating elements other than windows (menus, suggestions, chips, drag shadows, images) directly
 * to body
 */
const FLOAT_FILES = ['app/window.js', 'app/actions.js', 'app/clamp.js', 'app/core.js', 'app/imageview.js', 'app/selectmenu.js', 'app/suggest.js', 'app/formula.js', 'app/views/mapview.js', 'app/main.js', 'plugins/comments/pointmode.js'];

/** List of rules. id equals the number of the heading in docs/UI_RULES.md */
const JS_RULES = [
  {
    id: 'W1', name: 'Build windows with the shared parts',
    test: (line, file) => !WINDOW_FILES.includes(file) && /class:\s*['"`][^'"`]*\b(popover|modal|modal-body|win|win-dialog|win-popover)\b/.test(line),
    message: 'Builds its own window frame. Use openWindow (app/window.js) or openDialog (app/dialog.js)',
  },
  {
    id: 'W2', name: 'Shared heading, bar, and close button',
    test: (line, file) => !WINDOW_FILES.includes(file) && /class:\s*['"`][^'"`]*\b(pop-grip|pop-head|pop-close)\b/.test(line),
    message: 'Builds its own window heading, bar, or close button (openWindow does this)',
  },
  {
    id: 'W3', name: 'Only one close button',
    test: (line, file) => !WINDOW_FILES.includes(file) && /\b(?:t|localized)\('(?:✕ ?)?Close(?: \(Esc\))?'\)\s*\)/.test(line),
    message: 'Adds its own close button or text. Leave this to ✕ Close (Esc) in the window heading',
  },
  {
    id: 'W4', name: 'No floating elements of your own',
    test: (line, file) => !FLOAT_FILES.includes(file) && /document\.body\.(append|appendChild|prepend)\(/.test(line),
    message: 'Adds its own floating element. Use openWindow / openDialog for windows (otherwise write ui-rule-ok: reason)',
  },
  {
    id: 'W9', name: 'Confirm with Ctrl+Enter',
    test: (line) => /class:\s*['"`][^'"`]*\bprimary\b/.test(line) || /\bconfirm\s*\(/.test(line),
    message: 'Wrap the main button of a window in confirmAction, and use askConfirm / askYesNo for confirmations (they add Ctrl+Enter and its hint)',
  },
  {
    id: 'W10', name: 'Close with an outside click',
    test: (line) => /\bcloseOnAway\s*:\s*false\b/.test(line),
    message: 'The shared part handles outside clicks. Use hasDraft / isBusy for unsaved input and running work, or write "ui-rule-ok: W10 reason" on the same line if an exception is needed',
  },
];
JS_RULES.push({
  id: 'T2', name: 'The display rules decide about chips',
  test: (line) => /api\.hideTags\(/.test(line),
  message: 'The plugin hides tag chips, but the display rules decide whether they appear. Only to show another form (bar, mark, and so on) that follows the display rules, write "ui-rule-ok: T2 reason" on the same line',
});
const CSS_RULES = [
  {
    id: 'W8', name: 'Shared resize handles',
    test: (line) => /resize:\s*(both|horizontal)/.test(line),
    message: 'The handle of the browser (resize: both / horizontal) cannot be styled and is hard to see. Use resizeGrip (app/resizegrip.js) for lower-right corners (resize: vertical is fine for input fields)',
  },
  {
    id: 'W7', name: 'No native scroll containers in the map',
    test: (line) => /overflow(-[xy])?\s*:\s*(auto|scroll)/.test(line) && /(\.node\b|\.view-map|\.nembed|\.canvas\b)/.test(line.split('{')[0]),
    message: 'Uses overflow: auto / scroll for an element in the map, which blurs the text when zoomed. Use overflow: hidden and scroll with clipScroll (app/clipscroll.js)',
  },
  {
    id: 'W5', name: 'Do not use the old window style',
    test: (line) => /^\s*[^/*{]*\.modal(?![-\w])/.test(line),
    message: 'Uses the old window style (.modal). Windows are .win (app/window.js)',
  },
  {
    id: 'W6', name: 'Ranges of the stacking order',
    test: (line) => { const m = /z-index:\s*(\d+)/.exec(line); if (!m) return false; const z = +m[1]; return z >= 250 && z < 5000 && !/\.win/.test(line); },
    message: 'z-index 250 to 4999 is for windows (set by app/window.js). Use 5000 or more for menus and tips, and 249 or less for parts of the screen',
  },
];

function listFiles(root, dir, exts, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const rel = dir + '/' + e.name;
    if (e.isDirectory()) { if (!['vendor', 'node_modules', 'samples'].includes(e.name)) listFiles(root, rel, exts, out); }
    else if (exts.some((x) => e.name.endsWith(x)) && !/\.min\.js$/.test(e.name)) out.push(rel);
  }
  return out;
}

/** Japanese text of a menu label, from the table of the plugin or of the app. */
function japaneseOf(root, file, en, tables) {
  for (const dir of [/^plugins\/[^/]+/.exec(file)?.[0], 'shared']) {
    if (!tables.has(dir)) {
      let rows = [];
      try { if (dir) rows = JSON.parse(fs.readFileSync(path.join(root, dir, 'locales/table.json'), 'utf8')); } catch { /* No table */ }
      tables.set(dir, rows);
    }
    const row = tables.get(dir).find((entry) => entry.en === en.replace(/\\(.)/g, '$1'));
    if (row) return row.ja;
  }
  return '';
}

/** Check the rules → [{ rule, name, file, line, text, message }] */
export function checkUI(root = ROOT_DEFAULT) {
  const found = [];
  const scan = (file, rules) => {
    let src = '';
    try { src = fs.readFileSync(path.join(root, file), 'utf8'); } catch { return; }
    src.split(/\r?\n/).forEach((text, i) => {
      if (/ui-rule-ok/.test(text)) return;
      const code = text.replace(/^\s*\/\/.*$/, ''); // Skip lines that are only a comment
      for (const r of rules) if (code && r.test(code, file)) found.push({ rule: r.id, name: r.name, file, line: i + 1, text: text.trim().slice(0, 160), message: r.message });
    });
  };
  for (const f of [...listFiles(root, 'app', ['.js']), ...listFiles(root, 'plugins', ['.js'])]) scan(f, JS_RULES);
  for (const f of [...listFiles(root, 'app', ['.css']), ...listFiles(root, 'plugins', ['.css'])]) scan(f, CSS_RULES);
  // Y1, readings of menu words: whether the kanji words in context menus, the toolbar, and plugin items are in the
  // dictionary (app/yomi.js), so that Ctrl+P finds them with plain letters
  const tables = new Map();
  const menuFiles = ['app/actions.js', 'app/main.js', ...listFiles(root, 'plugins', ['client.js'])];
  for (const file of menuFiles) {
    let src = '';
    try { src = fs.readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    src.split(/\r?\n/).forEach((text, i) => {
      if (/ui-rule-ok/.test(text)) return;
      const labels = [];
      if (file === 'app/main.js') {
        for (const m of text.matchAll(/btn\((?:'[^']*' \+ )?(?:t|localized)\('((?:[^'\\]|\\.)+)'/g)) labels.push(m[1]);
      } else if (file === 'app/actions.js' || /(menuItem|registerCommand)\(/.test(text)) {
        for (const [, label] of text.matchAll(/label:(.*?)(?=, \w+:|\}|$)/g)) {
          for (const m of label.matchAll(/\b(?:t|localized)\('((?:[^'\\]|\\.)+)'/g)) labels.push(m[1]);
        }
      }
      for (const l of labels.map((en) => japaneseOf(root, file, en, tables))) {
        const miss = unreadKanji(l);
        if (miss) found.push({ rule: 'Y1', name: 'Readings of menu words', file, line: i + 1, text: text.trim().slice(0, 160), message: `The dictionary has no reading for “${miss}” in “${l}”. Add [word, reading, English] to WORDS in app/yomi.js, so that Ctrl+P finds it with plain letters` });
      }
    });
  }
  // T1, announce plugin tags: a plugin that gives tags a special meaning (long text fields or choices, longText /
  // valueChoices)
  // announces their names and descriptions with api.tagDef, so that users can choose them in the tag window without
  // knowing the names
  for (const file of listFiles(root, 'plugins', ['client.js'])) {
    let src = '';
    try { src = fs.readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    if (/api\.(longText|valueChoices)\(/.test(src) && !/api\.tagDef\(/.test(src) && !/ui-rule-ok: T1/.test(src)) {
      const line = src.split(/\r?\n/).findIndex((l) => /api\.(longText|valueChoices)\(/.test(l)) + 1;
      found.push({ rule: 'T1', name: 'Announce the tags of a plugin', file, line, text: '', message: 'The plugin gives tags a special meaning but does not announce their names and descriptions with api.tagDef (users cannot find them under Extension tags in the tag window)' });
    }
  }
  return found;
}

// When run by hand
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const list = checkUI();
  if (!list.length) { console.log('UI rules (docs/UI_RULES.md): no violations'); process.exit(0); }
  console.log(`UI rules (docs/UI_RULES.md): ${list.length} violations`);
  for (const v of list) console.log(`[${v.rule} ${v.name}] ${v.file}:${v.line}\n    ${v.message}\n    ${v.text}`);
  process.exit(1);
}
