// Timing measurements. Collects the times of the main operations by name and sends them to the server about every 10
// seconds (AI agents read them with get_perf).
// const end = perfStart('map.render'); …; end(); // measure from start to end
// perfTime('calc', () => heavyCalculation()); // measure one function (its return value is passed on)
// perfAdd('doc.toPaint', ms) // add a measured time
// Only the count, total, maximum, and last value are sent, which is light. Nothing is sent if nothing was measured in
// the 10 seconds.
import { S, call } from '/app/core.js';

let stats = {};
const now = () => performance.now();

export function perfAdd(name, ms) {
  if (!Number.isFinite(ms)) return;
  const s = stats[name] || (stats[name] = { n: 0, total: 0, max: 0, last: 0 });
  s.n++; s.total += ms; s.max = Math.max(s.max, ms); s.last = ms;
}
export function perfStart(name) {
  const t = now();
  return () => perfAdd(name, now() - t);
}
export function perfTime(name, fn) {
  const t = now();
  try { return fn(); } finally { perfAdd(name, now() - t); }
}

function flush() {
  if (!Object.keys(stats).length || !S.connected) return;
  const out = stats; stats = {};
  call('report_perf', { stats: out, map: S.ui.map || null, nodes: S.index?.size || 0, view: S.ui.view || 'map' }).catch(() => {});
}
// Details of long screen updates (50ms or more) from the browser (Long Animation Frames in Chrome).
// loaf.total = everything, loaf.script = JavaScript, loaf.beforeRender = work before painting (requestAnimationFrame
// and others),
// loaf.styleLayout = styles, layout, and paint records (from just before painting to the end), loaf.blocking = time
// that delayed input
// Slow places in the program are added as loaf.src:<place>
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const end = e.startTime + e.duration;
      perfAdd('loaf.total', e.duration);
      perfAdd('loaf.blocking', e.blockingDuration || 0);
      const sc = (e.scripts || []).reduce((t, x) => t + x.duration, 0);
      perfAdd('loaf.script', sc);
      if (e.renderStart) perfAdd('loaf.beforeRender', Math.max(0, (e.styleAndLayoutStart || e.renderStart) - e.renderStart));
      if (e.styleAndLayoutStart) perfAdd('loaf.styleLayout', Math.max(0, end - e.styleAndLayoutStart));
      for (const x of e.scripts || []) if (x.duration > 20) perfAdd('loaf.src:' + (x.invoker || x.sourceFunctionName || '?').slice(0, 60), x.duration);
    }
  }).observe({ type: 'long-animation-frame', buffered: false });
} catch { /* Browsers without this feature do not measure it */ }
setInterval(flush, 10000);
addEventListener('pagehide', flush);
