// Host for automatic processing: runs auto.js of plugins separately from the core (server/core/main.js).
// If it stops or hangs, saving, undo, the browser, and AI tools are unaffected, and the core restarts it.
// From the core (process.on('message')):
// { type: 'plan', map, plugins: [{ id, file, mtime, settings, approved }] }: plugins to run for the open map (on,
// approved, and with auto.js)
// { type: 'change', map, actor, label, ids, top, chain }: the map changed (ids = changed nodes, top = something
// besides nodes changed)
// { type: 'result', id, result | error }: result of a tool call
// To the core: { type: 'call', id, plugin, map, tool, args, chain } (call a tool), { type: 'status', plugin, state, error
// }, { type: 'log', plugin, message }
// How to write auto.js (plugins/README.md): export default function (ctx) { … }, which may return a cleanup function.
// ctx.onChange({ wait: 500 }, async (ev, { call }) => { … }): the data changed. Waits for a pause and combines
// changes. ev = { map, ids, actors, chain }
// ctx.every('5m', async ({ call }) => { … }): at an interval of at least 10 seconds
// ctx.call('get_map', {}): app tool on the open map. Changes need the map-write permission.
// ctx.callOwn('recalc', {}): tool in the plugin's own server.js. Those with derived: true need no permission, because
// they write only calculated values.
// ctx.settings(), ctx.log('…'), ctx.fetch(url) (needs the network permission), ctx.onDispose(fn)
// Rules: a plugin's own changes do not trigger its onChange. Changes passing between plugins stop after 5 steps. Each
// run may take 15 seconds. A plugin that fails 5 times in a row is stopped.
import { pathToFileURL } from 'node:url';
import { clientLocale } from '../client.js';
import { textFor, setTextLocale } from '../../shared/t.js';

const { t: localized } = textFor(import.meta.url);
setTextLocale(clientLocale);

const CHAIN_MAX = 5, TIMEOUT = 15000, FAIL_MAX = 5;
let plan = { map: null, plugins: [] };
const running = new Map(); // Plugin ID to { id, sig, onChange: [], disposers: [], fails, stopped }
const pending = new Map();
const stoppedSigs = new Set(); // Plugins stopped after repeated failures. They stay stopped until auto.js, the settings, or the permissions change.
const sigOf = (d) => d.id + '|' + d.mtime + '|' + JSON.stringify(d.settings || {}) + '|' + (d.approved || []).join(',');
let seq = 0;

const send = (m) => { try { process.send(m); } catch { /* The core has ended */ } };
process.on('disconnect', () => process.exit(0)); // End together with the core

/**
 * Call a core tool in the name of a plugin. map is the map at the start of the run, and the core refuses the call if
 * another map was opened since. chain is the number of steps between plugins.
 */
function callCore(plugin, map, tool, args = {}, chain = 1, own = false) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    send({ type: 'call', id, plugin, map, tool, args, chain, own });
  });
}
const parseEvery = (spec) => {
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h)?$/.exec(String(spec).trim());
  if (!m) throw new Error(localized('Use an interval such as 30s, 5m or 1h with every: ') + spec);
  return Math.max(10000, Number(m[1]) * ({ s: 1000, m: 60000, h: 3600000 }[m[2] || 's']));
};

/** Run one plugin function. Counts timeouts and failures, and stops the plugin if they continue. */
async function run(st, fn, ...args) {
  if (st.stopped) return;
  let timer;
  try {
    await Promise.race([Promise.resolve().then(() => fn(...args)), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(localized('Stopped the task after {value1} seconds', { value1: (TIMEOUT / 1000) }))), TIMEOUT); })]);
    if (st.fails) { st.fails = 0; send({ type: 'status', plugin: st.id, state: 'on' }); }
  } catch (err) {
    st.fails++;
    send({ type: 'status', plugin: st.id, state: 'error', error: err.message, errors: st.fails });
    if (st.fails >= FAIL_MAX) { stoppedSigs.add(st.sig); stop(st.id); st.stopped = true; send({ type: 'log', plugin: st.id, message: localized('Background tasks stopped after {value1} consecutive failures: {value2}. Toggle the plugin off and on or fix auto.js to resume.', { value1: (FAIL_MAX), value2: (err.message) }) }); }
  } finally { clearTimeout(timer); }
}

async function start(def) {
  const map = plan.map, st = { id: def.id, map, sig: sigOf(def), onChange: [], disposers: [], fails: 0, stopped: false };
  running.set(def.id, st);
  const apiFor = (chain) => ({ call: (tool, args) => callCore(def.id, map, tool, args, chain), callOwn: (tool, args) => callCore(def.id, map, tool, args, chain, true) });
  const ctx = {
    id: def.id, map,
    settings: () => def.settings || {},
    onChange: (opts, fn) => { if (typeof opts === 'function') { fn = opts; opts = {}; } st.onChange.push({ wait: Math.max(50, Number(opts.wait) || 300), fn, timer: null, ids: new Set(), actors: new Set(), chain: 0 }); },
    every: (spec, fn) => { const t = setInterval(() => run(st, fn, apiFor(1)), parseEvery(spec)); st.disposers.push(() => clearInterval(t)); },
    call: (tool, args) => callCore(def.id, map, tool, args, 1),
    callOwn: (tool, args) => callCore(def.id, map, tool, args, 1, true), // Tool in the plugin's own server.js, like plugin_call
    fetch: (...a) => { if (!(def.approved || []).includes('network')) throw new Error(localized('Network access requires declaring network in plugin.json and allowing it in the app.')); return fetch(...a); },
    log: (msg) => send({ type: 'log', plugin: def.id, message: String(msg).slice(0, 300) }),
    onDispose: (fn) => st.disposers.push(fn),
  };
  try {
    const mod = await import(pathToFileURL(def.file).href + '?v=' + def.mtime);
    if (typeof mod.default !== 'function') throw new Error(localized('auto.js must export a default function'));
    await run(st, async () => { const off = await mod.default(ctx); if (typeof off === 'function') st.disposers.push(off); });
    if (!st.fails) send({ type: 'status', plugin: def.id, state: 'on' });
  } catch (err) { send({ type: 'status', plugin: def.id, state: 'error', error: localized('Could not load auto.js: ') + err.message }); }
}
function stop(id) {
  const st = running.get(id);
  if (!st) return;
  running.delete(id);
  for (const h of st.onChange) clearTimeout(h.timer);
  for (const fn of st.disposers.splice(0)) { try { fn(); } catch { /* Ignore cleanup errors */ } }
}
async function applyPlan(p) {
  const mapChanged = p.map !== plan.map;
  plan = { map: p.map, plugins: p.plugins || [] };
  const want = new Map(plan.plugins.map((d) => [d.id, d]));
  for (const [id, st] of [...running]) {
    const d = want.get(id);
    if (mapChanged || !d || st.sig !== sigOf(d)) stop(id);
  }
  for (const d of plan.plugins) if (!running.has(d.id) && !stoppedSigs.has(sigOf(d))) await start(d);
}
function onChange(m) {
  if (m.map !== plan.map) return;
  for (const st of running.values()) {
    if (st.stopped || m.actor === 'plugin:' + st.id) continue; // A plugin's own changes do not trigger it
    if ((m.chain || 0) >= CHAIN_MAX) { send({ type: 'log', plugin: st.id, message: localized('Stopped the chain of plugin edits after {value1} changes', { value1: (CHAIN_MAX) }) }); continue; }
    for (const h of st.onChange) {
      for (const id of m.ids || []) h.ids.add(id);
      h.actors.add(m.actor);
      h.top = h.top || !!m.top;
      h.chain = Math.max(h.chain, m.chain || 0);
      clearTimeout(h.timer);
      h.timer = setTimeout(() => {
        const ev = { map: plan.map, ids: [...h.ids], actors: [...h.actors], top: h.top, chain: h.chain };
        h.ids.clear(); h.actors.clear(); h.top = false; h.chain = 0;
        run(st, h.fn, ev, { call: (tool, args) => callCore(st.id, st.map, tool, args, ev.chain + 1), callOwn: (tool, args) => callCore(st.id, st.map, tool, args, ev.chain + 1, true) });
      }, h.wait);
    }
  }
}

process.on('message', (m) => {
  if (!m) return;
  if (m.type === 'result') { const p = pending.get(m.id); if (p) { pending.delete(m.id); if (m.error !== undefined) p.reject(new Error(m.error)); else p.resolve(m.result); } }
  else if (m.type === 'plan') applyPlan(m);
  else if (m.type === 'change') onChange(m);
});
process.on('uncaughtException', (err) => send({ type: 'log', plugin: '', message: localized('Background task worker error: ') + (err.stack || err.message) }));
process.on('unhandledRejection', (err) => send({ type: 'log', plugin: '', message: localized('Background task worker error: ') + (err?.message || err) }));
send({ type: 'ready' });
