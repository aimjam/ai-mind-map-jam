// Display settings (Display tab of the left panel, also opened from the toolbar):
// node width, shortened text, spacing, size of full text, buttons above nodes, and background. Values are in
// ui.display of the screen state.
import { setUI, h, on, nodeButtons, nodeButtonKey, displaySettings, DISPLAY_DEFAULTS, currentTheme } from '/app/core.js';
import { numField, debounced } from '/app/numfield.js';
import { launchSettings, saveLaunchSettings } from '/app/launch.js';
import { EXEC_EXTS, MACRO_EXTS, COMMON_DOC_EXTS } from '/shared/model.js';
import { pluginGroup } from '/app/plugins.js';
import { setupGroup } from '/app/setup.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
const themeLabels = {
  light: localized('Light'),
  dark: localized('Dark'),
  sepia: localized('Sepia'),
  blue: localized('Blue'),
  green: localized('Green'),
  auto: localized('Automatic'),
};

// ---------- Text color, remembered per theme: ui.display.textColors = {theme: color} ----------
// Default text color of each theme (the same values as --text in app/style.css), used for the default sample and for
// calculating contrast
const THEME_TEXT = { light: '#1f2937', dark: '#e5e9f0', sepia: '#3b3226', blue: '#13243d', green: '#18291e' };
// Sample colors [color, name]. An empty first one is the theme default. Light colors for dark themes, dark colors for
// light themes.
const TEXT_DARK = [['', localized('Default')], ['#d6dce4', localized('Soft white')], ['#c2cad5', localized('Light gray')], ['#aab4c1', localized('Gray')], ['#ddd5c5', localized('Linen')], ['#c5d3e3', localized('Pale blue-gray')]];
const TEXT_LIGHT = [['', localized('Default')], ['#111827', localized('Black')], ['#374151', localized('Dark gray')], ['#4b5563', localized('Gray')], ['#1e3a5f', localized('Navy')], ['#3b3226', localized('Dark brown')]];
/** Contrast ratio of two colors (WCAG, 1 to 21). */
function contrast(a, b) {
  const lum = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
    if (!m) return null;
    const v = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  };
  const x = lum(a), y = lum(b);
  if (x === null || y === null) return null;
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** Current background (panel color) as #rrggbb. */
function panelHex() {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  const m = /rgba?\((\d+)\D+(\d+)\D+(\d+)/.exec(v);
  return m ? '#' + [m[1], m[2], m[3]].map((n) => (+n).toString(16).padStart(2, '0')).join('') : '#ffffff';
}
// After a theme change, redraw the text color row for that theme
let textRowDraw = null;
let buttonsSync = null; // The toolbar also has the switch for all buttons above nodes, so the check box follows it
on('ui', (p) => { if (p && 'display' in p) { textRowDraw?.(); buttonsSync?.(); } });
/** Text color row: click a sample, or use the square at the right end for any color. Applies only to the current theme. */
function textColorRow(save) {
  const wrap = h('div', { class: 'ds-colors' }), label = h('span', {}), cr = h('div', { class: 'ds-cr' });
  const later = debounced((c) => setText(c), 150);
  const setText = (c) => { const ds = displaySettings(), t = currentTheme(); save('textColors', { ...(ds.textColors || {}), [t]: c || undefined }); };
  const draw = () => {
    const t = currentTheme(), dark = t === 'dark', cur = (displaySettings().textColors || {})[t] || '';
    const base = THEME_TEXT[t] || THEME_TEXT.light, bg = panelHex();
    label.textContent = localized('Text color ({value1})', { value1: themeLabels[t] });
    wrap.replaceChildren(
      ...(dark ? TEXT_DARK : TEXT_LIGHT).map(([c, name]) => {
        const r = contrast(c || base, bg);
        return h('button', { class: 'ds-sw txt' + (c.toLowerCase() === cur.toLowerCase() ? ' on' : ''), style: { color: c || base }, title: `${name}${r ? localized(' ({value1}:1 contrast)', { value1: (r.toFixed(1)) }) : ''}`, onclick: () => setText(c) }, c ? localized('A') : 'T');
      }),
      h('input', { type: 'color', value: cur || base, title: localized('More colors'), oninput: (e) => later(e.target.value), onchange: (e) => { later.cancel(); setText(e.target.value); } }));
    const r = contrast(cur || base, bg);
    cr.textContent = r ? localized('Contrast with the background is {value1}:1{value2}. Very high contrast can make text appear to flicker in a dark theme. Aim for 7:1 to 11:1.', { value1: (r.toFixed(1)), value2: cur ? '' : localized(' (default)') }) : '';
  };
  textRowDraw = draw;
  draw();
  return h('div', {}, h('div', { class: 'ds-crow' }, label, wrap), cr);
}

// ---------- Opening files (node links, references, backups). Stored in state/launch.json, not ui.display
// (app/launch.js) ----------
// A click opens only file types (extensions) on the allowed list in an app. For others, a dialog explains why not.
// Only the browser can change this, not AI tools. Restoring the defaults does not affect it either.
let launchDraw = null;
on('launch', () => launchDraw?.());
// File types as chips by category. Allowed types that fit no category were entered by hand and appear under "other".
const EXT_GROUPS = [
  [localized('Common documents and images'), [...COMMON_DOC_EXTS, '.svg', '.html', '.htm', '.json', '.xml', '.log', '.zip', '.msg', '.eml', '.vsdx', '.mp4', '.mp3']],
  [localized('Macro-enabled Office files'), MACRO_EXTS],
  [localized('Shortcuts'), ['.lnk', '.url', '.pif', '.scf', '.appref-ms', '.application', '.settingcontent-ms']],
  [localized('Programs and scripts'), ['.bat', '.cmd', '.exe', '.com', '.msi', '.msp', '.mst', '.scr', '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.js', '.jse', '.mjs', '.wsf', '.wsh', '.ws', '.hta', '.jar', '.py', '.pyw', '.sh', '.gadget']],
  [localized('System settings and related files'), ['.reg', '.inf', '.cpl', '.msc', '.chm']],
];
function launchGroup() {
  const body = h('div', {});
  const draw = () => {
    const s = launchSettings(), allowed = new Set(s.exts);
    const toggle = (ext) => { const next = new Set(allowed); if (next.has(ext)) next.delete(ext); else next.add(ext); saveLaunchSettings({ exts: [...next] }); };
    const listed = new Set(EXT_GROUPS.flatMap(([, l]) => l));
    const groups = [...EXT_GROUPS, [localized('Other runnable types'), EXEC_EXTS.filter((x) => !listed.has(x))], [localized('Other custom types'), s.exts.filter((x) => !listed.has(x) && !EXEC_EXTS.includes(x))]].filter(([, l]) => l.length);
    const chips = h('div', { class: 'ds-exts' + (s.enabled ? '' : ' off') },
      groups.map(([name, list]) => h('div', { class: 'ds-ext-group' },
        h('div', { class: 'ds-ext-name' }, name),
        h('div', { class: 'ds-ext-chips' }, list.map((ext) => h('button', { class: 'ds-ext' + (allowed.has(ext) ? ' on' : '') + (EXEC_EXTS.includes(ext) ? ' exec' : ''), disabled: !s.enabled, 'data-key': 'ds:ext' + ext,
          title: allowed.has(ext) ? localized('{value1}: Allowed. Click to remove permission.', { value1: (ext) }) : localized('{value1}: Blocked with an explanation. Click to allow this type.', { value1: (ext) }),
          onclick: () => toggle(ext) }, (allowed.has(ext) ? '▶ ' : '') + ext))))));
    // Text field for the same setting as the chips. Separate types with spaces or commas. "." is optional. Applied on
    // Enter or when leaving the field. Types without a chip can be added here.
    const textRow = h('div', { class: 'ds-ext-text' + (s.enabled ? '' : ' off') },
      h('input', { type: 'text', value: s.exts.join(' '), disabled: !s.enabled, 'data-key': 'ds:launchExts', placeholder: localized('Example: .xlsx .pdf .lnk'),
        title: localized('Enter allowed extensions separated by spaces or commas. The dot is optional. Press Enter or leave the field to apply.'),
        onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        onchange: (e) => saveLaunchSettings({ exts: e.target.value.split(/[\s,、;]+/).filter(Boolean) }) }));
    body.replaceChildren(
      h('label', { class: 'ds-check' }, h('input', { type: 'checkbox', checked: s.enabled, onchange: (e) => saveLaunchSettings({ enabled: e.target.checked }) }), localized(' Open linked files')),
      h('div', { class: 'ds-ext-head' + (s.enabled ? '' : ' off') }, localized('File types (▶ means allowed). Allowed: {value1}', { value1: (s.exts.length) })),
      chips,
      textRow,
      h('label', { class: 'ds-check' + (s.enabled ? '' : ' off') }, h('input', { type: 'checkbox', checked: s.confirm, disabled: !s.enabled, onchange: (e) => saveLaunchSettings({ confirm: e.target.checked }) }), localized(' Confirm before opening (show file location and shortcut target)')),
      h('p', { class: 'ds-help' }, localized('Node links and Open in the References tab use a desktop app only for file types marked ▶. For other files, the dialog explains the restriction and can reveal the file in its folder. Click a type or enter an extension to change the allowlist. Folder links open in the file manager.')),
      h('p', { class: 'ds-help' }, localized('Turning off Open linked files blocks all linked files. Keep confirmation enabled because AI and imported maps can change links. Only you can open files or change permissions in this screen.')));
  };
  launchDraw = draw;
  draw();
  return h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Open files (allowed types only)')), body);
}

// Sample colors for the background and dots [color, name]. An empty first one is the theme color, which changes with
// the theme.
const BG_COLORS = [['', localized('Theme color (default)')], ['#ffffff', localized('White')], ['#f8f5ee', localized('Linen')], ['#f1f5f9', localized('Pale gray')], ['#eef6ff', localized('Pale blue')], ['#f0fdf4', localized('Pale green')], ['#fdf4ff', localized('Pale purple')], ['#1e293b', localized('Dark navy')]];
const DOT_COLORS = [['', localized('Theme color (default)')], ['#e2e8f0', localized('Pale gray')], ['#cbd5e1', localized('Gray')], ['#94a3b8', localized('Dark gray')], ['#bfdbfe', localized('Blue')], ['#bbf7d0', localized('Green')], ['#475569', localized('Charcoal')]];
// Sample colors for the outline of selected nodes. An empty first one is the accent color of the theme (--accent).
const SEL_COLORS = [['', localized('Theme color (default)')], ['#2563eb', localized('Blue')], ['#0ea5e9', localized('Sky blue')], ['#10b981', localized('Green')], ['#f59e0b', localized('Yellow')], ['#ef4444', localized('Red')], ['#a855f7', localized('Purple')], ['#ffffff', localized('White')]];
const LIM = { editFontSize: [9, 32, 1], editMaxWidth: [320, 2400, 20], clampLines: [0, 50, 1], nodeWidth: [120, 1200, 10], expandWidth: [200, 2000, 20], expandHeight: [100, 2000, 20], gapX: [8, 400, 4], gapY: [0, 200, 2], gapFamily: [0, 200, 2], familyTint: [0, 100, 2], awayOpacity: [5, 100, 5], edgeOpacity: [0, 100, 5], borderOpacity: [0, 100, 5], barOpacity: [0, 100, 5], nodeBgOpacity: [0, 100, 5], nodeTint: [0, 100, 2], d1Tint: [0, 100, 2], rootTint: [0, 100, 5], selOpacity: [0, 100, 5], selWidth: [1, 10, 1], imgWidth: [40, 2000, 20], imgHeight: [40, 2000, 20] };

/**
 * Build the display settings. rerender redraws the panel after restoring the defaults.
 * Ordinary changes do not redraw the panel, so that the field in use stays.
 */
export function renderDisplaySettings(rerender) {
  const ds = displaySettings();
  const save = (k, v) => setUI({ display: { ...displaySettings(), [k]: v } });
  const row = (label, k, unit) => {
    const [min, max, step] = LIM[k];
    const later = debounced((v) => save(k, v), 300);
    const input = h('input', { value: String(ds[k]), 'data-key': 'ds:' + k, onchange: (e) => { later.cancel(); let v = Math.round(Number(e.target.value)); if (!Number.isFinite(v)) v = DISPLAY_DEFAULTS[k]; v = Math.max(min, Math.min(max, v)); e.target.value = String(v); save(k, v); } });
    return h('label', { class: 'ds-row' }, h('span', {}, label), numField(input, { def: { type: 'number', min, max, step }, onStep: later }), h('span', { class: 'muted' }, unit));
  };
  // Color row: click a sample, or use the square at the right end for any color
  const colorRow = (label, k, presets) => {
    const wrap = h('div', { class: 'ds-colors' });
    const later = debounced((v) => save(k, v), 150); // Also apply to the map while the user is choosing a color, after a short wait
    // Fill the empty sample (theme color) with the current theme color and mark it with "T"
    const themeVar = k === 'bgColor' ? '--theme-map-bg' : k === 'selColor' ? '--accent' : '--theme-map-dot';
    const themeColor = () => getComputedStyle(document.documentElement).getPropertyValue(themeVar).trim() || '#ffffff';
    const draw = (cur) => wrap.replaceChildren(
      ...presets.map(([c, name]) => h('button', { class: 'ds-sw' + (c ? '' : ' theme') + (c.toLowerCase() === String(cur || '').toLowerCase() ? ' on' : ''), style: { background: c || `var(${themeVar})` }, title: name, onclick: () => { save(k, c); draw(c); } }, c ? '' : 'T')),
      h('input', { type: 'color', value: cur || themeColor(), title: localized('More colors'), oninput: (e) => { later(e.target.value); }, onchange: (e) => { later.cancel(); save(k, e.target.value); draw(e.target.value); } }));
    draw(ds[k]);
    return h('div', { class: 'ds-crow' }, h('span', {}, label), wrap);
  };
  const dotRowEl = colorRow(localized('Dot color'), 'dotColor', DOT_COLORS);
  dotRowEl.classList.toggle('off', ds.dots === false);
  const dotsRow = h('div', {},
    h('label', { class: 'ds-check' }, h('input', { type: 'checkbox', checked: ds.dots !== false, onchange: (e) => { save('dots', e.target.checked); dotRowEl.classList.toggle('off', !e.target.checked); } }), localized(' Show background dots')),
    dotRowEl);
  // Buttons above nodes: one switch for all, and one for each in the order on the node. Plugin buttons are listed
  // automatically (nodeButton in plugins/README.md).
  const buttons = [['btnTag', localized('+ Tag')], ...nodeButtons.map((b) => [nodeButtonKey(b), b.name || b.title || b.id, b.title]), ['btnCheck', localized('Ask AI to check')], ['btnChild', localized('+ Child')], ['btnSibling', localized('+ Sibling')]];
  const buttonList = h('fieldset', { class: 'ds-checks' }, buttons.map(([k, label, title]) =>
    h('label', { class: 'ds-check', title: title || '' }, h('input', { type: 'checkbox', checked: ds[k] !== false, 'data-key': 'ds:' + k, onchange: (e) => save(k, e.target.checked) }), ' ', label)));
  const buttonsAll = h('input', { type: 'checkbox', 'data-key': 'ds:btnAll', onchange: (e) => save('btnAll', e.target.checked) });
  buttonsSync = () => { buttonsAll.checked = displaySettings().btnAll !== false; buttonList.disabled = !buttonsAll.checked; };
  buttonsSync();
  // Restoring the defaults keeps the theme and the toolbar toggles for tags, notes, and links
  const reset = () => {
    const cur = displaySettings(), keep = {};
    for (const k of ['tags', 'notes', 'links']) if (cur[k] === false) keep[k] = false;
    if (cur.notesAll === true) keep.notesAll = true;
    if (cur.theme !== 'light') keep.theme = cur.theme;
    setUI({ display: Object.keys(keep).length ? keep : null });
    rerender?.();
  };
  return h('div', { class: 'ds-panel' },
    h('p', { class: 'muted' }, localized('Changes apply immediately. Use the toolbar to toggle tags, notes, and links or change the color theme.')),
    // Align labels, inputs, and units, and group related items with their description below
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Nodes')),
      row(localized('Maximum width'), 'nodeWidth', 'px'),
      row(localized('Lines before truncation'), 'clampLines', localized('lines')),
      h('p', { class: 'ds-help' }, localized('Longer text gets a … button. Set 0 to show all lines. Click … to expand and click elsewhere to collapse.'))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Notes')),
      h('label', { class: 'ds-check' }, h('input', { type: 'checkbox', checked: ds.autoPinNote !== false, 'data-key': 'ds:autoPinNote', onchange: (e) => save('autoPinNote', e.target.checked) }), localized(' Automatically pin new notes')),
      h('p', { class: 'ds-help' }, localized('When you add a note to a node that did not have one, pin it automatically so it stays visible. Editing a note you manually unpinned will not pin it again.'))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Node spacing')),
      row(localized('Between parent and child'), 'gapX', 'px'),
      row(localized('Between siblings'), 'gapY', 'px'),
      row(localized('Extra around branches with children'), 'gapFamily', 'px'),
      h('p', { class: 'ds-help' }, localized('Defaults are {value1}px between parent and child, {value2}px between siblings, and {value3}px extra. The extra space goes before and after siblings that have children, so nodes with different parents stand apart. In a vertical org chart, parent spacing is vertical and the others are horizontal.', { value1: (DISPLAY_DEFAULTS.gapX), value2: (DISPLAY_DEFAULTS.gapY), value3: (DISPLAY_DEFAULTS.gapFamily) }))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Parent and siblings of the selected node')),
      h('label', { class: 'ds-check' }, h('input', { type: 'checkbox', checked: ds.family !== false, onchange: (e) => save('family', e.target.checked) }), localized(' Frame the parent and shade the siblings')),
      row(localized('Sibling shading'), 'familyTint', '%'),
      row(localized('Nodes outside focus'), 'awayOpacity', '%'),
      h('p', { class: 'ds-help' }, localized('The lines from the parent to the siblings also become thicker. Defaults are {value1}% shading and {value2}% for nodes outside focus. The latter applies while “Dim outside focus” is on in the Filter tab.', { value1: (DISPLAY_DEFAULTS.familyTint), value2: (DISPLAY_DEFAULTS.awayOpacity) }))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Text editing')),
      row(localized('Editor font size'), 'editFontSize', 'px'),
      row(localized('Maximum editor width'), 'editMaxWidth', 'px'),
      h('p', { class: 'ds-help' }, localized('Node text defaults to {value1}px while editing, regardless of map zoom. The editor fits the longest line up to its maximum width (default {value2}px, limited by the map area), then wraps text.', { value1: (DISPLAY_DEFAULTS.editFontSize), value2: (DISPLAY_DEFAULTS.editMaxWidth) }))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Expanded text (… button)')),
      row(localized('Maximum width'), 'expandWidth', 'px'),
      row(localized('Maximum height'), 'expandHeight', 'px'),
      h('p', { class: 'ds-help' }, localized('Scroll to read more. Drag the lower-right corner to enlarge the box. Nodes with pinned full text also expand up to this size.'))),
    // Linked images (png, jpg, gif, webp, svg, and others): size of pinned images, and preview on hover
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Linked images')),
      row(localized('Maximum pinned width'), 'imgWidth', 'px'),
      row(localized('Maximum pinned height'), 'imgHeight', 'px'),
      h('label', { class: 'ds-check' }, h('input', { type: 'checkbox', checked: !!ds.imgHover, onchange: (e) => save('imgHover', e.target.checked) }), localized(' Preview image and document links on hover')),
      h('p', { class: 'ds-help' }, localized('Click 🖼 to enlarge a linked image. Pinned images appear below the text, scaled down to fit the available size (default {value1} × {value2}px).', { value1: (DISPLAY_DEFAULTS.imgWidth), value2: (DISPLAY_DEFAULTS.imgHeight) }))),
    launchGroup(),
    // Buttons shown above a node on selection and hover
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Node buttons (selection and hover)')),
      h('label', { class: 'ds-check' }, buttonsAll, localized(' Show buttons above nodes')),
      buttonList,
      h('p', { class: 'ds-help' }, localized('Turning this off hides all of them and keeps the choices below. Buttons of extensions that are on in this map are listed too. The same actions are available in the context menu or with Ctrl+Shift+3, @, Ctrl+Shift+K, Tab, and Enter. The collapse button and ▽ beside nodes are not affected.'))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Background')),
      colorRow(localized('Background color'), 'bgColor', BG_COLORS),
      dotsRow),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Line opacity')),
      row(localized('Connectors'), 'edgeOpacity', '%'),
      row(localized('Node borders'), 'borderOpacity', '%'),
      row(localized('Left color bar'), 'barOpacity', '%'),
      h('p', { class: 'ds-help' }, localized('Defaults are {value1}% for connectors, {value2}% for borders, and {value3}% for color bars. Set 0% to hide a line. Left color bar also controls the colored border of direct children of the root.', { value1: (DISPLAY_DEFAULTS.edgeOpacity), value2: (DISPLAY_DEFAULTS.borderOpacity), value3: (DISPLAY_DEFAULTS.barOpacity) }))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Node backgrounds')),
      row(localized('Opacity'), 'nodeBgOpacity', '%'),
      row(localized('Tint by branch color'), 'nodeTint', '%'),
      row(localized('Main branch tint'), 'd1Tint', '%'),
      row(localized('Root node tint'), 'rootTint', '%'),
      h('p', { class: 'ds-help' }, localized('Defaults are {value1}% opacity, {value2}% branch tint, {value3}% main branch tint, and {value4}% root tint. At 0% opacity only text is visible, including on the root. Try 6–20% for a subtle branch tint. Select the root node to change its color. Text color adjusts to the background.', { value1: (DISPLAY_DEFAULTS.nodeBgOpacity), value2: (DISPLAY_DEFAULTS.nodeTint), value3: (DISPLAY_DEFAULTS.d1Tint), value4: (DISPLAY_DEFAULTS.rootTint) }))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Selection outline')),
      colorRow(localized('Outline color'), 'selColor', SEL_COLORS),
      row(localized('Opacity'), 'selOpacity', '%'),
      row(localized('Width'), 'selWidth', 'px'),
      h('p', { class: 'ds-help' }, localized('This outline appears when you click a node. Defaults are the theme color, {value1}% opacity, and {value2}px width. T resets to the theme color.', { value1: (DISPLAY_DEFAULTS.selOpacity), value2: (DISPLAY_DEFAULTS.selWidth) }))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Text')),
      textColorRow(save),
      h('p', { class: 'ds-help' }, localized('This sets the text color for the current theme. T restores the default.'))),
    h('div', { class: 'ds-group' }, h('div', { class: 'ds-title' }, localized('Text rendering')),
      h('label', { class: 'ds-check' }, h('input', { type: 'checkbox', checked: ds.grayText !== false, onchange: (e) => save('grayText', e.target.checked) }), localized(' Reduce color fringing (grayscale smoothing)')),
      h('p', { class: 'ds-help' }, localized('Prevents ClearType color fringes in this app, especially around light text in a dark theme. Edges may look slightly softer.'))),
    h('div', { class: 'btns ds-foot' }, h('button', { title: localized('Restore the defaults for this section'), onclick: reset }, localized('Reset to defaults'))),
    setupGroup(), // Features for all maps of this computer (app/setup.js)
    pluginGroup()); // Plugins of this map (app/plugins.js). Not affected by restoring the defaults.
}
