// Timing measurements. Receives the times measured in the browser, which AI agents read with get_perf.
// The browser (app/perf.js) sends the count, total, maximum, and last value of each operation with report_perf about
// every 10 seconds.
// This part keeps a limited number of the latest reports and sums them up by name (they are not saved, and are lost
// when the core restarts).

import { textFor } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

const MAX_REPORTS = 360; // About 1 hour at one report every 10 seconds
let reports = []; // { at(ms), map, nodes, view, stats: { name: { n, total, max, last } } }

/** Receive one report from the browser */
export function reportPerf(a = {}) {
  const stats = a.stats && typeof a.stats === 'object' ? a.stats : {};
  if (!Object.keys(stats).length) return { ok: true, kept: reports.length };
  reports.push({ at: Date.now(), map: a.map || null, nodes: Number(a.nodes) || null, view: a.view || null, stats });
  if (reports.length > MAX_REPORTS) reports = reports.slice(-MAX_REPORTS);
  return { ok: true, kept: reports.length };
}

const r1 = (x) => Math.round(x * 10) / 10;
/**
 * Sum up the reports. minutes = how far to look back (10 by default), map = only this map, reset = true clears the
 * reports (before measuring again).
 * Returns count, average, maximum, and last value in ms for each operation, slowest first
 */
export function getPerf(a = {}, locale = 'ja') {
  if (a.reset) { const n = reports.length; reports = []; return { reset: true, removed: n }; }
  const since = Date.now() - (Number(a.minutes) > 0 ? Number(a.minutes) : 10) * 60000;
  const list = reports.filter((r) => r.at >= since && (!a.map || r.map === a.map));
  const agg = new Map();
  for (const r of list) {
    for (const [name, s] of Object.entries(r.stats)) {
      const g = agg.get(name) || { n: 0, total: 0, max: 0, last: 0, lastAt: 0 };
      g.n += Number(s.n) || 0; g.total += Number(s.total) || 0; g.max = Math.max(g.max, Number(s.max) || 0);
      if (r.at >= g.lastAt) { g.last = Number(s.last) || 0; g.lastAt = r.at; }
      agg.set(name, g);
    }
  }
  const items = [...agg.entries()].map(([name, g]) => ({ name, count: g.n, avgMs: g.n ? r1(g.total / g.n) : 0, maxMs: r1(g.max), lastMs: r1(g.last) }))
    .sort((x, y) => y.avgMs * y.count - x.avgMs * x.count);
  const last = list[list.length - 1];
  return {
    minutes: Number(a.minutes) > 0 ? Number(a.minutes) : 10, reports: list.length,
    latest: last ? { at: new Date(last.at).toISOString(), map: last.map, nodes: last.nodes, view: last.view } : null,
    items,
    help: t('Times are measured in the browser. Named operations include doc.prepare (prepare map data), map.render (render the map), map.build/measure/layout/lines (rendering steps), calc (formulas), inspector/left (redraw panels), and doc.toPaint (receive map to paint).').in(locale),
  };
}
