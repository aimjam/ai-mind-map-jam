// Shows numbers as small bars: a tag with one of these types appears as a horizontal bar with its number.
// - Type percent: filled from 0 to 100.
// - Type bar: filled relative to the largest value of the tag in the map (effort, cost, and so on).
// - Colors: the chip (border, name, number) always has the tag color. The fill is chosen per tag, on its row in the
// tag definitions (setting barColor = { tag: 'value' | 'tag' }).
// 'value': depends on the value. Below low is the low color, at or above done the done color, and between them the
// middle color. For bar, this uses the share of the largest value.
// 'tag': the tag color, with progress shown only by length. The default is 'value' for percent and 'tag' for bar.
// The three colors and limits can be set per tag, below its row (setting valueColors = { tag: { low, done, colorLow,
// colorMid, colorDone } }). Other tags use the settings of the map (settings window).
// - Choose the type in the tag definitions of the map (type of define_attr for AI agents). Values can be entered
// numbers or numeric results of formulas.
// - Display rules and the tags toggle in the toolbar apply as usual. With the plugin off, the tags are ordinary
// number chips.
// How it works: the ordinary chips are hidden (api.hideTags), and bars appear as marks after the chips (decorate with
// where: 'marks', in the map and outline).
// Clicking a bar opens the tag window at that tag, like an ordinary chip.
import { tagText, tagPath } from '/app/core.js';
import { attrDisplay, isFormulaValue, walk } from '/shared/model.js';
import { openTagPicker } from '/app/pickers.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

export const DEFAULTS = { low: 50, done: 100, colorLow: '#f59e0b', colorMid: '#3b82f6', colorDone: '#10b981' };

export default function (api) {
  const { S, h, calcMap, nodeCtx, displaySettings, select, tagColor } = api;
  /** How the fill is colored, per tag: 'value' (by value) or 'tag' (tag color). */
  const modeOf = (k) => api.settings().barColor?.[k] || (typeOf(k) === 'percent' ? 'value' : 'tag');
  const conf = () => ({ ...DEFAULTS, ...api.settings() });
  const VC_KEYS = ['low', 'done', 'colorLow', 'colorMid', 'colorDone'];
  /** Value colors of the tag: its own, then those of the map, then the defaults. */
  const vcOf = (k) => { const c = conf(), own = api.settings().valueColors?.[k] || {}; return Object.fromEntries(VC_KEYS.map((x) => [x, own[x] ?? c[x]])); };
  const setVc = (k, patch) => { const all = { ...(api.settings().valueColors || {}) }, cur = { ...(all[k] || {}), ...patch }; for (const x of Object.keys(cur)) if (cur[x] === null) delete cur[x]; if (Object.keys(cur).length) all[k] = cur; else delete all[k]; api.setSettings({ valueColors: Object.keys(all).length ? all : null }); };
  const typeOf = (k) => S.doc?.schema?.attrs?.[k]?.type;
  const isBar = (k) => typeOf(k) === 'percent' || typeOf(k) === 'bar';
  const barKeys = () => Object.keys(S.doc?.schema?.attrs || {}).filter(isBar);
  const fmt = (v) => (Math.round(v * 10) / 10).toString();
  const stop = (e) => e.stopPropagation();
  /** Click on a bar: select the node and open the tag window at that tag. */
  const openEditor = (e, n, k) => {
    e.stopPropagation();
    const anchor = e.currentTarget.closest('[data-id]') || e.currentTarget;
    if (!(S.ui.selection || []).includes(n.id) || S.ui.selection.length > 1) select([n.id]);
    openTagPicker(anchor, { focusKey: k });
  };

  /** Number of the tag on the node (the result for a formula), or null if it is not a number. */
  const numOf = (n, k) => {
    const raw = n.meta?.attrs?.[k];
    if (raw === undefined || raw === true || raw === '') return null;
    if (isFormulaValue(raw)) { const c = calcMap().get(n.id)?.[k] ?? n.meta?.calc?.[k]; return typeof c === 'number' && Number.isFinite(c) ? c : null; }
    const v = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(v) ? v : null;
  };
  // Full value for the bar type: the largest value of the tag in the map, recalculated only when the map or results
  // change
  let maxCache = { doc: null, calc: null, map: new Map() };
  const maxOf = (k) => {
    const calc = calcMap();
    if (maxCache.doc !== S.doc || maxCache.calc !== calc) maxCache = { doc: S.doc, calc, map: new Map() };
    if (!maxCache.map.has(k)) { let m = 0; walk(S.doc.root, (n) => { const v = numOf(n, k); if (v !== null && v > m) m = v; }); maxCache.map.set(k, m); }
    return maxCache.map.get(k);
  };
  /**
   * Bars to show on the node [[tag, value, percentage 0 to 100, fill color]], without those hidden by display rules
   * or the tags toggle.
   */
  const barsOf = (n) => {
    if (displaySettings().tags === false) return [];
    const out = [];
    for (const k of barKeys()) {
      const c = vcOf(k);
      const raw = n.meta?.attrs?.[k];
      if (raw === undefined) continue;
      try { if (!attrDisplay(S.doc, k, raw, nodeCtx(n.id))) continue; } catch { /* Show it if the display rules cannot be read */ }
      const v = numOf(n, k);
      if (v === null) { out.push([k, null, 0, '']); continue; }
      const m = typeOf(k) === 'percent' ? 100 : maxOf(k);
      const pct = m > 0 ? Math.max(0, Math.min(100, (v / m) * 100)) : 0;
      out.push([k, v, pct, modeOf(k) === 'tag' ? tagColor(k) : pct >= c.done ? c.colorDone : pct < c.low ? c.colorLow : c.colorMid]);
    }
    return out;
  };

  /**
   * Bar like a thermometer: the fill grows inside a framed tube, with marks below it (short every 10%, long at 0,
   * half, and full).
   * Marks already reached have the fill color and others are light, which shows at a glance whether it is past half
   * or full.
   */
  const meter = (pct) => h('span', { class: 'gauge-meter' },
    h('span', { class: 'gauge-tube' }, h('span', { class: 'gauge-fill', style: { width: pct + '%' } })),
    h('span', { class: 'gauge-ticks' }, Array.from({ length: 11 }, (_, i) => h('i', { class: (i % 5 === 0 ? 'major' : '') + (i * 10 <= pct + 0.001 ? ' on' : ''), style: { left: i * 10 + '%' } }))));

  // Hide the ordinary chips of tags shown as bars. Their value fields in the right panel stay.
  api.hideTags({ id: 'bars', match: (k) => isBar(k) }); // ui-rule-ok: T2 replaces the ordinary chip with a bar (follows the display rules)

  // Show bars after the chips (map and outline). Nodes with the same fingerprint are not redrawn. A new largest value
  // redraws all bars of the bar type.
  api.decorate({
    id: 'bars', where: 'marks',
    match: (n) => barKeys().some((k) => n.meta?.attrs?.[k] !== undefined),
    key: (n) => { const b = barsOf(n); return b.length ? JSON.stringify([b, api.settings()]) : ''; },
    render: (n) => {
      const bars = barsOf(n);
      if (!bars.length) return null;
      return h('span', { class: 'gauges' }, bars.map(([k, v, pct, col]) => {
        const label = tagText(k);
        const click = { 'data-key': k, onpointerdown: stop, onmousedown: stop, ondblclick: stop, onclick: (e) => openEditor(e, n, k) };
        if (v === null) return h('span', { class: 'tag gauge-tag', ...click, title: localized('{value1}: A bar needs a number. Click to edit.', { value1: tagPath(k) }) }, label, h('b', {}, '—'));
        const calc = isFormulaValue(n.meta?.attrs?.[k]), pctType = typeOf(k) === 'percent';
        const of = pctType ? localized('out of 100') : localized('of the map maximum {value1}', { value1: (fmt(maxOf(k))) });
        return h('span', { class: 'tag gauge-tag', ...click, style: { '--tc': tagColor(k), '--fill': col }, title: localized('{value1}: {value2}{value3} {value4}. Click to edit.', { value1: tagPath(k), value2: (fmt(v)), value3: (calc ? localized(' (formula result)') : ''), value4: (of) }) },
          label, meter(pct), h('b', {}, (calc ? 'Σ' : '') + fmt(v)));
      }));
    },
  });

  // Bar color on the row in the tag definitions, only for tags of these two types
  api.targetAction({
    id: 'bar-color',
    button: (t) => {
      if (t.kind !== 'attr' || !isBar(t.id)) return null;
      const cur = modeOf(t.id);
      return h('select', { class: 'narrow', 'data-key': 'gc:' + t.id, title: localized('Choose the bar fill color. The chip border, name, and number use the tag color.'), onchange: (e) => api.setSettings({ barColor: { ...(api.settings().barColor || {}), [t.id]: e.target.value } }) },
        h('option', { value: 'value', selected: cur === 'value' }, localized('Bar: value color')), h('option', { value: 'tag', selected: cur === 'tag' }, localized('Bar: tag color')));
    },
  });

  api.targetAction({
    id: 'value-colors',
    below: (t) => {
      if (t.kind !== 'attr' || !isBar(t.id) || modeOf(t.id) !== 'value') return null;
      const k = t.id, v = vcOf(k), own = api.settings().valueColors?.[k];
      const col = (x, label) => h('input', { type: 'color', value: v[x], title: label + localized(' (click to choose a color)'), onchange: (e) => setVc(k, { [x]: e.target.value }) });
      const num = (x, label) => h('input', { type: 'number', class: 'gauge-vc-num', value: String(v[x]), title: label, onchange: (e) => { const n = Number(e.target.value); setVc(k, { [x]: Number.isFinite(n) ? n : null }); } });
      const unit = typeOf(k) === 'percent' ? '' : '%';
      return h('div', { class: 'gauge-vc', title: localized('Value colors for the “{value1}” bar. {value2}', { value1: tagPath(k), value2: (unit ? localized('Bar color uses the percentage of the map maximum.') : '') }) },
        h('span', { class: 'muted' }, localized('Value colors')),
        col('colorLow', localized('Low color')), h('span', { class: 'muted' }, '<'), num('low', localized('Values below this threshold use the low color')), h('span', { class: 'muted' }, unit + '≦'),
        col('colorMid', localized('Middle color')), h('span', { class: 'muted' }, '<'), num('done', localized('Values at or above this threshold use the complete color')), h('span', { class: 'muted' }, unit + '≦'),
        col('colorDone', localized('Complete color')),
        own ? h('button', { class: 'mini', title: localized('Use the map’s default value colors for this tag'), onclick: () => setVc(k, Object.fromEntries(VC_KEYS.map((x) => [x, null]))) }, localized('Use map colors')) : null);
    },
  });

  // Settings window (plugin settings on the Display tab): limits and colors for percentages, and colors for bars
  api.settingsPanel({
    render: ({ settings, save }) => {
      const s = { ...DEFAULTS, ...settings };
      const keys = barKeys();
      const num = (k, label, help) => h('label', { class: 'field' }, h('span', { class: 'flabel' }, label),
        h('input', { type: 'number', value: String(s[k]), onchange: (e) => { const v = Number(e.target.value); save({ [k]: Number.isFinite(v) ? v : null }); } }), help ? h('span', { class: 'muted small' }, help) : null);
      const col = (k, label) => h('label', { class: 'ds-crow' }, h('span', {}, label), h('input', { type: 'color', value: s[k], onchange: (e) => save({ [k]: e.target.value }) }));
      return h('div', {},
        h('p', { class: 'muted' }, localized('To show a bar, set the tag type to {value1} or {value2} under Tag and attribute definitions. {value3}', { value1: localized('Percentage'), value2: localized('Value bar'), value3: (keys.length ? localized(' Eligible tags in this map: ') + keys.map((k) => localized('{tag} ({type})', { tag: tagPath(k), type: typeOf(k) === 'percent' ? localized('Percentage') : localized('Value bar') })).join(S.locale === 'ja' ? '、' : ', ') : '') })),
        h('p', { class: 'muted' }, localized('The chip border, name, and number use the tag color. Bars set to Value color use the colors below based on the filled percentage. Tag and attribute definitions lets you override the settings for individual tags.')),
        h('div', { class: 'ds-title' }, localized('Default value colors for this map')),
        num('low', localized('Low threshold'), localized('Uses the low color below this value')),
        num('done', localized('Complete threshold'), localized('Uses the complete color at or above this value and the middle color between thresholds')),
        col('colorLow', localized('Low')), col('colorMid', localized('Middle')), col('colorDone', localized('Complete')),
);
    },
  });

  // Styles: colored with --tc like other chips, using the color names of the theme
  document.getElementById('gauge-style')?.remove();
  document.head.append(h('style', { id: 'gauge-style' }, `
.gauge-tag { cursor: pointer; }
.gauge-vc { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; margin: 2px 0 2px 16px; font-size: 11px; }
.gauge-vc input[type=color] { width: 22px; height: 18px; padding: 0; border: 1px solid var(--line); border-radius: 3px; background: none; cursor: pointer; }
.gauge-vc .gauge-vc-num { width: 46px; padding: 1px 3px; font-size: 11px; }
.gauges { display: inline-flex; flex-wrap: wrap; gap: 3px; vertical-align: middle; }
.gauge-tag .gauge-meter { position: relative; display: inline-block; width: 64px; height: 12px; margin: 0 2px; vertical-align: middle; }
.gauge-tag .gauge-tube { position: absolute; left: 0; right: 0; top: 1px; height: 6px; box-sizing: border-box; border: 1px solid color-mix(in srgb, var(--tc) 60%, var(--panel)); border-radius: 3px; background: color-mix(in srgb, var(--text) 6%, var(--panel)); overflow: hidden; }
.gauge-tag .gauge-fill { display: block; height: 100%; background: var(--fill, var(--tc)); }
.gauge-tag .gauge-ticks { position: absolute; left: 0; right: 0; top: 8px; height: 4px; }
.gauge-tag .gauge-ticks i { position: absolute; top: 0; width: 1px; height: 2px; margin-left: -0.5px; background: color-mix(in srgb, var(--muted) 55%, transparent); }
.gauge-tag .gauge-ticks i.major { height: 4px; }
.gauge-tag .gauge-ticks i.on { background: var(--fill, var(--tc)); }
`));
  return () => document.getElementById('gauge-style')?.remove();
}
