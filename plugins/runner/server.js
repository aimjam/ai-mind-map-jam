import { clientLocale } from '../../server/client.js';
// Runs external programs (server part): starts a registered program (executable or script) as a separate process and
// writes its result to the map.
// - plugins/runner/host.js, started with fork, handles starting, waiting, time limits, and stopping, so the core
// never blocks.
// - Programs are registered in two ways: references of this map with the program role (external or internal files,
// with the run settings stored in the map),
// and programs for this computer (state/runner.json, not in Git). Only the browser (actor user) can add these or
// approve programs.
// - approvals in state/runner.json records what may run on this computer: a fingerprint of the program file and its
// run settings.
// If either changes, the program does not run until it is approved again in the browser. A map received from someone
// else therefore cannot run anything by itself.
// - Triggers: buttons, the context menu, and ▶ on the references tab (with confirmation if set), data changes (when),
// time (every, daily), and AI agents (run_program).
// Automatic triggers and AI agents can run only programs without confirmation, and AI agents also need the setting
// that allows them.
// - Results: instructions in a fixed format (file at MINDMAP_RESULT, "@mindmap {…}" lines, or JSON as the whole
// output) are written to the map as one change (batch).
// Manual runs can be undone (actor user). Automatic ones are not in the undo history (plugin:runner).
// - Records: state/runner/runs.json (latest 200) and state/runner/runs/<ID>/ (input, result, and full output).
// When server.js is reloaded, globalThis keeps the host and running records. They stop only when the core restarts.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fork, spawnSync } from 'node:child_process';
import { INTERVAL_UNIT, PLACEHOLDER } from '../../shared/reserved.js';
import { canonicalPlaceholder, canonicalTag } from '../../shared/system-i18n.js';
import { textFor, localizedError, errorIn } from '../../shared/t.js';

const { t: localized } = textFor(import.meta.url);
const runnerScopeLabels = {
  map: localized('This map'),
  internal: localized('This map (internal file)'),
  pc: localized('This computer'),
};

export default function (api) {
  const { findNode, ulid, walk } = api.model;
  const { resolvePath, isInside, statOf } = api.files;
  const ROOT = api.root;
  const PLUGIN = 'runner';
  const errorText = (locale, err) => errorIn(err, locale);
  const STATE = path.join(ROOT, 'state', 'runner');
  const CONF_FILE = path.join(ROOT, 'state', 'runner.json');
  const RUNS_FILE = path.join(STATE, 'runs.json');
  const KEEP_RUNS = 200, TAIL = 4000, MAX_OUT = 1e6, MAX_OPS = 500;
  const S = { type: 'string' }, B = { type: 'boolean' }, N = { type: 'number' }, O = { type: 'object' };
  const G = globalThis.__mmRunner || (globalThis.__mmRunner = { host: null, runs: new Map(), loaded: false, hash: new Map(), every: {}, daily: {}, match: new Map(), saveTimer: null });

  // ---------- Settings of this computer (state/runner.json) ----------
  const EXTS = { '.exe': 'EXE', '.com': 'EXE', '.ps1': 'PowerShell', '.py': 'Python', '.js': 'Node', '.mjs': 'Node', '.cjs': 'Node', '.bat': 'batch', '.cmd': 'batch' };
  function conf() {
    let c = {};
    try { c = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8').replace(/^﻿/, '')); } catch { /* First time */ }
    return { maxParallel: Math.max(1, Math.min(10, Number(c.maxParallel) || 3)), python: String(c.python || 'python'),
      programs: Array.isArray(c.programs) ? c.programs.filter((p) => p && p.id && p.path) : [], approvals: c.approvals && typeof c.approvals === 'object' ? c.approvals : {} };
  }
  function saveConf(c) {
    fs.mkdirSync(path.dirname(CONF_FILE), { recursive: true });
    const tmp = CONF_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, ...c }, null, 2));
    fs.renameSync(tmp, CONF_FILE);
  }
  const onlyUser = (ctx, what) => { if (ctx.actor !== 'user') throw localizedError(localized('Only the user can perform this action in the References tab: {value1}', { value1: what })); };

  // ---------- Run settings of a program ----------
  // args: arguments, one per entry, with placeholders. input: data to pass, none|node|branch|map. cwd: working
  // folder, program|data.
  // confirm: ask before every manual run. scope: what it may change, map|branch|none. timeout: seconds. button: show
  // as a button and in the context menu. ai: AI agents may run it.
  // when: data change that triggers it, such as "Status=Done". every: interval, such as "30m". daily: time of day,
  // such as "09:00".
  const RUN_DEFAULTS = { args: [], input: 'node', cwd: 'program', confirm: true, scope: 'map', timeout: 300, button: true, ai: true, when: '', every: '', daily: '' };
  function normRun(x) {
    const r = { ...RUN_DEFAULTS, ...(x && typeof x === 'object' ? x : {}) };
    const args = Array.isArray(r.args) ? r.args : String(r.args || '').split(/\r?\n/);
    return {
      args: args.map((a) => String(a ?? '')).filter((a, i, l) => a !== '' || i < l.length - 1).slice(0, 50),
      input: ['none', 'node', 'branch', 'map'].includes(r.input) ? r.input : 'node',
      cwd: ['program', 'data'].includes(r.cwd) ? r.cwd : 'program',
      confirm: r.confirm !== false, scope: ['map', 'branch', 'none'].includes(r.scope) ? r.scope : 'map',
      timeout: Math.max(5, Math.min(3600, Number(r.timeout) || 300)), button: r.button !== false, ai: r.ai !== false,
      when: String(r.when || '').trim(), every: String(r.every || '').trim(), daily: String(r.daily || '').trim(),
    };
  }
  const EVERY = new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*(m|h|${INTERVAL_UNIT.minutes}|${INTERVAL_UNIT.hours})?$`);
  const parseEvery = (s) => { const m = EVERY.exec(String(s || '').trim()); if (!m) return 0; return Math.max(60000, Number(m[1]) * (['h', INTERVAL_UNIT.hours].includes(m[2]) ? 3600000 : 60000)); };
  const parseDaily = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); return m && +m[1] < 24 && +m[2] < 60 ? [+m[1], +m[2]] : null; };
  /** Convert when ("Status=Done", "Status=Done,Closed", "Status!=Done", "Due") to a condition function. */
  function parseWhen(s) {
    const t = String(s || '').trim();
    if (!t) return null;
    const m = /^(.+?)\s*(!=|=)\s*(.*)$/.exec(t);
    const val = (n, k) => { const v = n.meta?.attrs?.[k]; return v === undefined || v === null ? undefined : v === true ? '' : String(v); };
    if (!m) return (n) => val(n, t) !== undefined;
    const key = m[1].trim(), list = m[3].split(/[,、]/).map((x) => x.trim()).filter(Boolean);
    return m[2] === '=' ? (n) => { const v = val(n, key); return v !== undefined && list.includes(v); } : (n) => { const v = val(n, key); return v !== undefined && !list.includes(v); };
  }
  function checkRun(r) {
    if (r.every && !parseEvery(r.every)) throw localizedError(localized('Use an interval of at least one minute, such as 30m or 2h: {value1}', { value1: r.every }));
    if (r.daily && !parseDaily(r.daily)) throw localizedError(localized('Enter a daily time as HH:MM, for example 09:00: {value1}', { value1: r.daily }));
  }

  // ---------- Registered programs ----------
  const dataDir = (map) => path.join(ROOT, 'maps', map + '.data');
  /** Programs available in this map: references with the program role, and programs for this computer. */
  function programsOf(doc, map) {
    const out = [];
    for (const r of Array.isArray(doc.refs) ? doc.refs : []) {
      if (r.role !== 'program') continue;
      const abs = r.internal ? path.join(dataDir(map), ...String(r.path).split('/')) : r.path;
      out.push({ id: r.id, key: map + '|' + r.id, scope: r.internal ? 'internal' : 'map', name: r.internal ? r.path : r.title || path.basename(abs), path: abs, description: r.description || '', run: normRun(r.run) });
    }
    for (const p of conf().programs) out.push({ id: p.id, key: p.id, scope: 'pc', name: p.name || path.basename(p.path), path: p.path, description: p.description || '', run: normRun(p.run) });
    return out;
  }
  function needProgram(doc, map, key) {
    const k = String(key || '').trim();
    const list = programsOf(doc, map);
    // Find by ID, name, file name, or short name (file name without extension, as shown beside ▶ on a node)
    const low = k.toLowerCase(), base = (x) => path.basename(x.path).toLowerCase();
    const p = list.find((x) => x.id === k) || list.find((x) => x.name === k) || list.find((x) => x.name.toLowerCase() === low)
      || list.find((x) => base(x) === low) || list.find((x) => base(x).replace(/\.[^.]+$/, '') === low);
    if (!p) throw localizedError(localized('Program not found: {value1}. Use list_programs to see registered programs. Register a program in References or under Programs on this computer.', { value1: key }));
    return p;
  }

  // ---------- Approval on this computer (fingerprint of the file, and run settings) ----------
  function fileHash(p) {
    const st = statOf(p);
    if (!st || !st.isFile()) return null;
    const c = G.hash.get(p);
    if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.hash;
    // For files over 200MB, check only the size and date
    const hash = st.size > 2e8 ? `size:${st.size}:${st.mtimeMs}` : crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    G.hash.set(p, { size: st.size, mtime: st.mtimeMs, hash });
    return hash;
  }
  const sigOf = (p, fh) => crypto.createHash('sha256').update(JSON.stringify([path.resolve(p.path).toLowerCase(), fh, p.run])).digest('hex').slice(0, 32);
  function approvalOf(p, locale) {
    const fh = fileHash(p.path);
    if (!fh) return { ok: false, reason: 'missing', label: localized('File not found').in(locale) };
    const a = conf().approvals[p.key];
    if (a && a.sig === sigOf(p, fh)) return { ok: true, at: a.at };
    if (!a) return { ok: false, reason: 'first', label: localized('Approval is required on this computer').in(locale) };
    return { ok: false, reason: a.fileHash !== fh ? 'file' : 'settings', label: (a.fileHash !== fh ? localized('The program file changed') : localized('The run settings changed')).in(locale) };
  }
  function approve(p, by) {
    const fh = fileHash(p.path);
    if (!fh) throw localizedError(localized('Program file not found: {value1}', { value1: p.path }));
    const c = conf();
    c.approvals[p.key] = { sig: sigOf(p, fh), fileHash: fh, path: p.path, at: new Date().toISOString(), by };
    saveConf(c);
  }

  // ---------- How to start each file type ----------
  const BAT_BAD = /[&|<>^%!"\r\n]/;
  function commandFor(p, args, locale) {
    const ext = path.extname(p.path).toLowerCase();
    const q = (s) => '"' + s + '"';
    switch (ext) {
      case '.exe': case '.com': return { cmd: p.path, args };
      case '.ps1': return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', p.path, ...args] };
      case '.py': return { cmd: conf().python, args: ['-X', 'utf8', p.path, ...args] };
      case '.js': case '.mjs': case '.cjs': return { cmd: process.execPath, args: [p.path, ...args] };
      case '.bat': case '.cmd': {
        // Batch files run through cmd, so reject arguments and paths with characters that cmd interprets, which could
        // add other commands
        for (const a of [p.path, ...args]) if (BAT_BAD.test(a)) throw localizedError(localized('Batch file arguments or paths contain unsupported characters (& | < > ^ % ! " or a newline): {value1}', { value1: (a.slice(0, 80)) }));
        return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', q([q(p.path), ...args.map(q)].join(' '))], verbatim: true };
      }
      default: throw localizedError(localized('Unsupported program type ({value1}). Supported types: {value2}', { value1: (ext || localized('no extension').in(locale)), value2: Object.keys(EXTS).join(' ') }));
    }
  }

  // ---------- Placeholders in arguments ----------
  const oneLine = (s) => String(s || '').split('\n')[0];
  function fill(tpl, x) {
    return String(tpl).replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (all, word) => {
      const n = x.node, key = canonicalPlaceholder(word);
      if (key.startsWith(PLACEHOLDER.tag)) { const [k, def = ''] = key.slice(PLACEHOLDER.tag.length).split('|'); const a = n?.meta?.attrs || {}, v = a[k.trim()] ?? a[canonicalTag(null, k)]; return v === undefined || v === null ? def : v === true ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); }
      switch (key) {
        case PLACEHOLDER.id: return n?.id || '';
        case PLACEHOLDER.text: return oneLine(n?.text);
        case PLACEHOLDER.fullText: return n?.text || '';
        case PLACEHOLDER.note: return n?.note || '';
        case PLACEHOLDER.link: return n?.link || '';
        case PLACEHOLDER.map: return x.map;
        case PLACEHOLDER.dataFolder: return dataDir(x.map);
        case PLACEHOLDER.input: return x.inputFile;
        case PLACEHOLDER.result: return x.resultFile;
        case PLACEHOLDER.runId: return x.runId;
        default: return all;
      }
    });
  }
  const nodeData = (n, deep, depth = 0) => ({ id: n.id, text: n.text || '', note: n.note || '', link: n.link || '', attrs: n.meta?.attrs || {}, ...(n.meta?.calc ? { calc: n.meta.calc } : {}),
    ...(deep && depth < 60 ? { children: (n.children || []).map((c) => nodeData(c, true, depth + 1)) } : {}) });

  // ---------- Run records ----------
  function loadRuns() {
    if (G.loaded) return;
    G.loaded = true;
    let list = [];
    try { list = JSON.parse(fs.readFileSync(RUNS_FILE, 'utf8')); } catch { /* First time */ }
    for (const r of Array.isArray(list) ? list : []) {
      if (r.state === 'queued' || r.state === 'running') { r.state = 'interrupted'; r.error = r.error || localized('Interrupted when the app restarted').in(r.locale); r.endedAt = r.endedAt || new Date().toISOString(); }
      G.runs.set(r.id, r);
    }
  }
  function saveRuns() {
    clearTimeout(G.saveTimer);
    G.saveTimer = setTimeout(() => {
      const all = [...G.runs.values()];
      const drop = all.slice(0, Math.max(0, all.length - KEEP_RUNS));
      for (const r of drop) { G.runs.delete(r.id); try { fs.rmSync(path.join(STATE, 'runs', r.id), { recursive: true, force: true }); } catch { /* Ignore */ } }
      try { fs.mkdirSync(STATE, { recursive: true }); fs.writeFileSync(RUNS_FILE, JSON.stringify([...G.runs.values()])); } catch { /* Keep running even if the records cannot be saved */ }
    }, 300);
  }
  const brief = (r) => ({ id: r.id, program: r.program, name: r.name, map: r.map, nodeId: r.nodeId || null, nodeText: r.nodeText || '', trigger: r.trigger, state: r.state, ...(r.test ? { test: true } : {}),
    at: r.at, ...(r.startedAt ? { startedAt: r.startedAt } : {}), ...(r.endedAt ? { endedAt: r.endedAt, ms: r.ms } : {}), ...(r.code !== undefined && r.code !== null ? { code: r.code } : {}),
    ...(r.error ? { error: r.error } : {}), ...(r.applied ? { applied: r.applied } : {}), ...(r.applyError ? { applyError: r.applyError } : {}), ...(r.notify ? { notify: r.notify } : {}) });
  const tail = (s, n = TAIL) => (s.length > n ? '…' + s.slice(-n) : s);

  // ---------- Host process (host.js) ----------
  function bind(h) { h.removeAllListeners('message'); h.on('message', onHost); }
  function host() {
    if (G.host && G.host.connected) return G.host;
    const h = fork(path.join(ROOT, 'plugins', PLUGIN, 'host.js'), [], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    G.host = h;
    bind(h);
    h.on('exit', (code) => {
      if (G.host === h) G.host = null;
      for (const r of G.runs.values()) if (r.state === 'queued' || r.state === 'running') { r.state = 'interrupted'; r.error = localized('The program worker exited (code {value1})', { value1: (code) }).in(clientLocale()); r.endedAt = new Date().toISOString(); }
      saveRuns();
    });
    h.send({ type: 'config', maxParallel: conf().maxParallel });
    return h;
  }
  if (G.host) bind(G.host); // After server.js is reloaded, connect the host to the new handlers
  loadRuns();

  function onHost(m) {
    if (!m) return;
    if (m.type === 'log') { api.core.log('plugin_runner', { message: m.message }); return; }
    const r = G.runs.get(m.id);
    if (!r) return;
    if (m.type === 'state') { r.state = m.state; if (m.state === 'running') r.startedAt = new Date().toISOString(); saveRuns(); return; }
    if (m.type === 'exit') finish(r, m);
  }

  /** A program ended: record it, write its instructions to the map, and notify the browser. */
  function finish(r, m) {
    r.endedAt = new Date().toISOString(); r.ms = m.ms; r.code = m.code;
    const dir = path.join(STATE, 'runs', r.id);
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'stdout.txt'), m.stdout || ''); fs.writeFileSync(path.join(dir, 'stderr.txt'), m.stderr || ''); } catch { /* Ignore */ }
    r.stdout = tail(m.stdout || ''); r.stderr = tail(m.stderr || '');
    if (m.truncated) r.truncated = true;
    r.state = m.killed && !m.timedOut ? 'stopped' : m.timedOut ? 'timeout' : m.error || m.code !== 0 ? 'failed' : 'done';
    if (m.error) r.error = m.error;
    else if (m.timedOut) r.error = localized('Stopped after the {value1}-second time limit', { value1: (r.timeout) }).in(r.locale);
    else if (r.state === 'stopped') r.error = localized('Stopped').in(r.locale);
    else if (r.state === 'failed') r.error = localized('Exit code {value1}', { value1: (m.code) }).in(r.locale) + (m.stderr ? ': ' + oneLine(m.stderr.trim()).slice(0, 200) : '');
    let res = null;
    try { res = readResult(r, m.stdout || ''); } catch (err) { r.applyError = localized('Could not read program results: ').in(r.locale) + errorText(r.locale, err); }
    if (res?.notify) { r.notify = String(res.notify).slice(0, 300); r.level = ['info', 'success', 'warn', 'error'].includes(res.level) ? res.level : r.state === 'done' ? 'success' : 'warn'; }
    if (r.test) {
      // Test run: do not write to the map, but record the returned instructions, what a real run would change, and
      // findings
      if (res) { try { const t = JSON.stringify(res, null, 2); r.result = t.length > 8000 ? t.slice(0, 8000) + '\n…' : t; } catch { /* Ignore */ } }
      if (res && r.state === 'done') { try { const ops = buildOps(r, res); r.preview = describeOps(r, ops); checkOps(r, ops); } catch (err) { r.applyError = errorText(r.locale, err); } }
      r.checks = testChecks(r, res, m);
    } else if (res && r.state === 'done') { try { applyResult(r, res); } catch (err) { r.applyError = errorText(r.locale, err); } }
    saveRuns();
    api.core.log('plugin_runner', { run: r.id, program: r.name, map: r.map, ...(r.nodeId ? { nodeId: r.nodeId } : {}), state: r.state, ms: r.ms, trigger: r.trigger, ...(r.test ? { test: true } : {}),
      ...(r.error ? { error: r.error } : {}), ...(r.applied ? { applied: r.applied } : {}), ...(r.applyError ? { applyError: r.applyError } : {}), ...(r.notify ? { notify: r.notify, level: r.level } : {}) });
  }

  /**
   * Read the instructions: file at MINDMAP_RESULT, then "@mindmap {…}" lines (any number), then JSON as the whole
   * output. null if there are none.
   */
  function readResult(r, stdout) {
    const parse = (t, where) => { try { const j = JSON.parse(String(t).replace(/^﻿/, '')); if (!j || typeof j !== 'object' || Array.isArray(j)) throw localizedError(localized('Expected a JSON object')); return j; } catch (err) { throw new Error(`${where}: ${errorText(r.locale, err)}`); } };
    if (fs.existsSync(r.resultFile)) { const t = fs.readFileSync(r.resultFile, 'utf8').trim(); if (t) return parse(t, localized('Result file').in(r.locale)); }
    const lines = stdout.split(/\r?\n/).filter((l) => l.startsWith('@mindmap '));
    if (lines.length) {
      const out = { ops: [] };
      for (const l of lines) { const j = parse(l.slice(9), localized('@mindmap line').in(r.locale)); if (Array.isArray(j.ops)) out.ops.push(...j.ops); for (const k of ['node', 'children', 'notify', 'level']) if (j[k] !== undefined) out[k] = j[k]; }
      return out;
    }
    const t = stdout.trim();
    if (t.startsWith('{') && t.endsWith('}')) { try { const j = JSON.parse(t); if (j && ['ops', 'node', 'children', 'notify'].some((k) => k in j)) return j; } catch { /* Ordinary output */ } }
    return null;
  }

  // Tools allowed in instructions (only those that change the map contents), and their node fields checked for the
  // branch scope
  const RESULT_TOOLS = new Set(['add_node', 'add_outline', 'update_node', 'set_meta', 'delete_node', 'move_node', 'sort_children', 'set_collapsed', 'add_relation', 'create_group', 'define_attr']);
  const NODE_KEYS = { add_node: ['parentId'], add_outline: ['parentId'], update_node: ['id'], set_meta: ['id', 'ids'], delete_node: ['id', 'ids'], move_node: ['id', 'parentId'], sort_children: ['id'], set_collapsed: ['ids'], add_relation: ['from', 'to'], create_group: ['nodeIds'] };
  /** Convert the instructions (node, children, ops) to a list of map tool calls. */
  function buildOps(r, res) {
    const ops = [];
    if (res.node && typeof res.node === 'object') {
      if (!r.nodeId) throw localizedError(localized('The node result requires a source node'));
      const f = {};
      for (const k of ['text', 'note', 'link', 'collapsed', 'notePinned', 'textPinned', 'linkPinned', 'style']) if (res.node[k] !== undefined) f[k] = res.node[k];
      if (Object.keys(f).length) ops.push({ tool: 'update_node', args: { id: r.nodeId, ...f } });
      const m = {};
      for (const k of ['attrs', 'addTags', 'removeTags']) if (res.node[k] !== undefined) m[k] = res.node[k];
      if (Object.keys(m).length) ops.push({ tool: 'set_meta', args: { id: r.nodeId, ...m } });
    }
    if (Array.isArray(res.children)) {
      if (!r.nodeId) throw localizedError(localized('The children result requires a source node'));
      for (const c of res.children) ops.push({ tool: 'add_node', args: { ...(typeof c === 'string' ? { text: c } : c), parentId: r.nodeId } });
    }
    for (const op of Array.isArray(res.ops) ? res.ops : []) {
      if (!op || !RESULT_TOOLS.has(op.tool)) throw localizedError(localized('Tool {value1} is unavailable in program results. Allowed: {value2}', { value1: op?.tool, value2: [...RESULT_TOOLS].join(' / ') }));
      ops.push({ tool: op.tool, args: op.args && typeof op.args === 'object' ? op.args : {} });
    }
    return ops;
  }
  /** Check that writing is allowed: number of operations, write setting, plugin state, and branch scope. Throws if not. */
  function checkOps(r, ops) {
    if (!ops.length) return;
    if (ops.length > MAX_OPS) throw localizedError(localized('Too many changes ({value1}; maximum {value2})', { value1: ops.length, value2: MAX_OPS }));
    if (r.scope === 'none') throw localizedError(localized('Write scope is set to Log only. {value1} changes were not applied.', { value1: ops.length }));
    // The plugin must still be on in the map. Otherwise do not write.
    const pl = (api.core.call('plugin_list', { map: r.map }) || []).find((x) => x.id === PLUGIN);
    if (!pl?.on || pl.needApproval?.length) throw localizedError(localized('Results were not applied because External programs is disabled or unapproved in this map'));
    if (r.scope === 'branch') {
      const doc = api.core.call('get_map', { map: r.map });
      const top = findNode(doc, r.nodeId || doc.root.id)?.node;
      if (!top) throw localizedError(localized('Could not apply branch-scoped results because the source node no longer exists'));
      const inside = new Set();
      walk(top, (n) => { inside.add(n.id); });
      for (const op of ops) {
        if (op.tool === 'define_attr') throw localizedError(localized('define_attr is unavailable with branch-only write scope'));
        const keys = NODE_KEYS[op.tool] || [];
        const ids = keys.flatMap((k) => { const v = op.args[k]; return Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]; });
        if (!ids.length) throw localizedError(localized('With branch-only scope, {value1} requires {value2}. Omitting it would target the root or the whole map.', { value1: op.tool, value2: keys.join(localized(' or ').in(r.locale)) }));
        for (const id of ids) if (!inside.has(id)) throw localizedError(localized('Outside the allowed branch: {value1} {value2}', { value1: op.tool, value2: id }));
      }
    }
  }
  /** Write the instructions to the map as one change. Manual runs can be undone. */
  function applyResult(r, res) {
    const ops = buildOps(r, res);
    if (!ops.length) return;
    checkOps(r, ops);
    const actor = r.trigger === 'ai' ? r.actor : r.actor === 'user' ? 'user' : 'plugin:' + PLUGIN;
    api.core.call('batch', { map: r.map, ops }, actor);
    r.applied = { ops: ops.length };
  }
  /** Test run: describe in readable text how a real run would change the map. */
  function describeOps(r, ops) {
    let doc = null;
    try { doc = api.core.call('get_map', { map: r.map }); } catch { /* Show the instructions even if the map cannot be read */ }
    const name = (id) => { const n = doc && id ? findNode(doc, id)?.node : null; return n ? localized('“{value}”', { value: oneLine(n.text).slice(0, 40) }).in(r.locale) : id ? `(ID ${id})` : localized('(root node)').in(r.locale); };
    const v = (x) => (x === true ? localized('(tag without a value)').in(r.locale) : x === null ? localized('(remove)').in(r.locale) : typeof x === 'object' ? JSON.stringify(x) : String(x));
    const short = (s, n = 60) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n) + '…' : t; };
    const out = [];
    for (const { tool, args: a } of ops) {
      const ids = a.ids || (a.id ? [a.id] : []);
      switch (tool) {
        case 'update_node': for (const k of ['text', 'note', 'link']) if (a[k] !== undefined) out.push(localized('Set the {value2} of {value1} to “{value3}”', { value1: (name(a.id)), value2: ({ text: localized('text').in(r.locale), note: localized('note').in(r.locale), link: localized('link').in(r.locale) }[k]), value3: (short(a[k])) }).in(r.locale)); if (a.style) out.push(localized('Change the style of {value1}', { value1: (name(a.id)) }).in(r.locale)); break;
        case 'set_meta': for (const id of ids) { for (const [k, x] of Object.entries(a.attrs || {})) out.push(localized('Set “{value2}” on {value1} to {value3}', { value1: (name(id)), value2: (k), value3: (v(x)) }).in(r.locale)); for (const t of a.addTags || []) out.push(localized('Add “{value2}” to {value1}', { value1: (name(id)), value2: (t) }).in(r.locale)); for (const t of a.removeTags || []) out.push(localized('Remove “{value2}” from {value1}', { value1: (name(id)), value2: (t) }).in(r.locale)); } break;
        case 'add_node': out.push(localized('Add “{value2}” under {value1}', { value1: (name(a.parentId)), value2: (short(a.text)) }).in(r.locale) + (a.children?.length ? localized(' (with {value1} children)', { value1: (a.children.length) }).in(r.locale) : '')); break;
        case 'add_outline': out.push(localized('Add a {value2}-line outline under {value1}', { value1: (name(a.parentId)), value2: (String(a.markdown || '').split('\n').filter((l) => l.trim()).length) }).in(r.locale)); break;
        case 'delete_node': for (const id of ids) out.push(localized('Delete {value1} and its descendants', { value1: (name(id)) }).in(r.locale)); break;
        case 'move_node': out.push(localized('Move {value1} under {value2}', { value1: (name(a.id)), value2: (name(a.parentId)) }).in(r.locale)); break;
        default: out.push(`${tool} ${short(JSON.stringify(a), 80)}`);
      }
    }
    return out.slice(0, 200);
  }
  /** Findings of a test run [{ level: ok|info|warn|error, text }]. */
  function testChecks(r, res, m) {
    const c = [];
    if (r.state === 'timeout') c.push({ level: 'error', text: localized('Stopped after {value1} seconds. Increase the timeout or review the program.', { value1: (r.timeout) }).in(r.locale) });
    else if (r.state === 'failed') c.push({ level: 'error', text: r.error || localized('Failed with exit code {value1}', { value1: (m.code) }).in(r.locale) });
    else if (r.state === 'done') c.push({ level: 'ok', text: localized('Finished with exit code 0 in {value1} seconds', { value1: (((m.ms || 0) / 1000).toFixed(1)) }).in(r.locale) });
    if ((m.stderr || '').trim()) c.push({ level: 'warn', text: localized('The program wrote to standard error. See Error output below.').in(r.locale) });
    if (r.state === 'done' && !res) c.push({ level: 'warn', text: localized('No result instructions were returned. See How to return results to the map in Run settings.').in(r.locale) });
    if (res?.notify && res.level === 'warn') c.push({ level: 'warn', text: localized('Program warning: ').in(r.locale) + res.notify });
    if (r.applyError) c.push({ level: 'error', text: localized('Could not apply results in a normal run: ').in(r.locale) + r.applyError });
    else if (r.preview?.length) c.push({ level: 'ok', text: localized('A normal run would apply {value1} changes to the map. See the preview below.', { value1: (r.preview.length) }).in(r.locale) });
    else if (res && r.state === 'done') c.push({ level: 'info', text: localized('The program will show a notification without changing the map.').in(r.locale) });
    if (m.truncated) c.push({ level: 'warn', text: localized('Long output was truncated').in(r.locale) });
    return c;
  }

  // ---------- Starting a run ----------
  /** trigger: button | menu | card | ai | change | every | daily. node is the source node, or the root by default. */
  function startRun(doc, map, p, { nodeId, trigger, actor, confirmed, test = false, locale = 'ja' }) {
    if (!(doc.plugins?.[PLUGIN]?.approved || []).includes('exec')) throw localizedError(localized('This map lacks permission to run external programs. Enable External programs under Display → Extensions for this map.'));
    const manual = ['button', 'menu', 'card'].includes(trigger);
    if (manual && actor !== 'user') throw localizedError(localized('The run button is available in the browser only'));
    if (trigger === 'ai' && !p.run.ai) throw localizedError(localized('AI runs are disabled for “{value1}”. Ask the user to click ▶ in the app.', { value1: p.name }));
    if (!manual && p.run.confirm) throw localizedError(localized('“{value1}” requires confirmation for every run. Ask the user to click ▶ or change confirmation under Run settings in References. Trigger: {value2}.', { value1: p.name, value2: trigger === 'ai' ? 'AI' : localized('Automatic').in(locale) }));
    if (manual && p.run.confirm && !confirmed) throw localizedError(localized('Confirm the run in the browser before setting confirmed: true'));
    const ap = approvalOf(p, locale);
    if (!ap.ok) { const e = localizedError(localized('Could not run “{value1}”: {value2}. {value3}', { value1: p.name, value2: ap.label, value3: ap.reason === 'missing' ? '' : localized('Ask the user to click ▶ in References, review the program, and approve it.').in(locale) })); e.code = 'needApproval'; throw e; }
    const node = (nodeId ? findNode(doc, nodeId)?.node : null) || (p.run.input === 'none' && !nodeId ? null : doc.root);
    if (nodeId && !findNode(doc, nodeId)) throw localizedError(localized('Node not found: {value1}', { value1: nodeId }));
    const id = ulid(), dir = path.join(STATE, 'runs', id);
    fs.mkdirSync(dir, { recursive: true });
    const inputFile = path.join(dir, 'input.json'), resultFile = path.join(dir, 'result.json');
    const x = { node, map, inputFile, resultFile, runId: id };
    const args = p.run.args.map((a) => fill(a, x));
    const c = commandFor(p, args, locale);
    const input = { version: 1, runId: id, map, program: { id: p.id, name: p.name }, trigger, dataDir: dataDir(map), resultFile,
      ...(p.run.input !== 'none' && node ? { node: nodeData(node, p.run.input === 'branch') } : {}),
      ...(p.run.input === 'map' ? { root: nodeData(doc.root, true) } : {}) };
    const stdin = JSON.stringify(input);
    fs.writeFileSync(inputFile, stdin);
    const cwd = p.run.cwd === 'data' && fs.existsSync(dataDir(map)) ? dataDir(map) : path.dirname(p.path);
    const env = { ...process.env, MINDMAP_MAP: map, MINDMAP_NODE_ID: node?.id || '', MINDMAP_RUN_ID: id, MINDMAP_INPUT: inputFile, MINDMAP_RESULT: resultFile,
      MINDMAP_DATA_DIR: dataDir(map), MINDMAP_TRIGGER: trigger, MINDMAP_PROGRAM: p.name, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    const r = { id, program: p.id, key: p.key, name: p.name, map, nodeId: node?.id || null, nodeText: node ? oneLine(node.text).slice(0, 60) : '', trigger, actor, locale, ...(test ? { test: true } : {}),
      state: 'queued', at: new Date().toISOString(), scope: p.run.scope, timeout: p.run.timeout, resultFile, command: [c.cmd, ...args].join(' ').slice(0, 500) };
    G.runs.set(id, r);
    saveRuns();
    host().send({ type: 'start', job: { id, locale, cmd: c.cmd, args: c.args, cwd, env, stdin, timeoutMs: p.run.timeout * 1000, maxOut: MAX_OUT, verbatim: !!c.verbatim } });
    return brief(r);
  }
  const busy = (key, nodeId) => [...G.runs.values()].some((r) => r.key === key && !r.test && (r.state === 'queued' || r.state === 'running') && (!nodeId || r.nodeId === nodeId));
  /**
   * Run from an automatic trigger. Record failures and continue. Do not start the same program for the same node
   * while it is running.
   */
  function autoRun(doc, map, p, nodeId, trigger) {
    if (busy(p.key, nodeId)) return;
    try { startRun(doc, map, p, { nodeId, trigger, actor: 'plugin:' + PLUGIN }); }
    catch (err) { api.core.log('plugin_runner', { program: p.name, map, trigger, state: 'skipped', error: err.message }); }
  }
  const autoOK = (p) => !p.run.confirm && approvalOf(p).ok;

  // ---------- Form of the lists ----------
  function programView(p, map, locale = 'ja') {
    const ext = path.extname(p.path).toLowerCase(), st = statOf(p.path);
    const ap = st ? approvalOf(p, locale) : { ok: false, reason: 'missing', label: localized('File not found').in(locale) };
    let command = '';
    try { command = commandFor(p, p.run.args, locale).cmd; } catch (err) { command = '(' + errorText(locale, err) + ')'; }
    return { id: p.id, name: p.name, scope: p.scope, scopeLabel: runnerScopeLabels[p.scope].in(locale), path: p.path, exists: !!st?.isFile(), kind: EXTS[ext] === 'batch' ? localized('Batch file').in(locale) : EXTS[ext] || ext,
      description: p.description, run: p.run, approved: ap.ok, ...(ap.ok ? {} : { approval: ap.reason, approvalLabel: ap.label }), command,
      running: [...G.runs.values()].filter((r) => r.key === p.key && (r.state === 'queued' || r.state === 'running')).length, map };
  }

  // ---------- Tools for AI agents and the browser ----------
  api.tool({
    name: 'list_programs', expose: true,
    description: localized('List programs registered for this map or computer. Check approved and run settings before invoking a program.'),
    params: {},
    run: (doc, _a, ctx) => programsOf(doc, ctx.map).map((p) => programView(p, ctx.map, ctx.locale)),
  });
  api.tool({
    name: 'run_program', expose: true,
    description: localized('Start a registered program. test:true previews its results without editing the map. AI may invoke only an approved program configured to allow AI execution without confirmation.'),
    params: { program: S, nodeId: S, confirmed: B, trigger: S, test: B }, required: ['program'],
    run: (doc, a, ctx) => {
      const p = needProgram(doc, ctx.map, a.program);
      const trigger = ctx.actor === 'user' ? (['button', 'menu', 'card'].includes(a.trigger) ? a.trigger : 'card') : 'ai';
      return startRun(doc, ctx.map, p, { nodeId: a.nodeId, trigger, actor: ctx.actor, confirmed: !!a.confirmed, test: !!a.test, locale: ctx.locale });
    },
  });
  api.tool({
    name: 'list_runs', description: localized('List recent or active program executions, with optional program and map filters.'),
    params: { active: B, program: S, limit: N, all: B },
    run: (_doc, a, ctx) => {
      let list = [...G.runs.values()].reverse();
      if (!a.all) list = list.filter((r) => r.map === ctx.map);
      if (a.active) list = list.filter((r) => r.state === 'queued' || r.state === 'running');
      if (a.program) list = list.filter((r) => r.program === a.program || r.name === a.program);
      return list.slice(0, Math.max(1, Math.min(200, Number(a.limit) || 30))).map(brief);
    },
  });
  api.tool({
    name: 'get_run', description: localized('Read one execution\'s status, output, result, and preview by ID.'),
    params: { id: S }, required: ['id'],
    run: (_doc, a) => {
      const r = G.runs.get(a.id);
      if (!r) throw localizedError(localized('Run record not found: {value1}', { value1: a.id }));
      const read = (f, fb) => { try { const t = fs.readFileSync(path.join(STATE, 'runs', r.id, f), 'utf8'); return t.length > 1e5 ? '…' + t.slice(-1e5) : t; } catch { return fb || ''; } };
      return { ...brief(r), command: r.command, scope: r.scope, stdout: read('stdout.txt', r.stdout), stderr: read('stderr.txt', r.stderr), ...(r.truncated ? { truncated: true } : {}),
        ...(r.test ? { result: r.result || null, preview: r.preview || [], checks: r.checks || [] } : {}) };
    },
  });
  api.tool({
    name: 'stop_run', description: localized('Cancel a queued or running program execution.'),
    params: { id: S }, required: ['id'],
    run: (_doc, a, ctx) => {
      const r = G.runs.get(a.id);
      if (!r) throw localizedError(localized('Run record not found: {value1}', { value1: a.id }));
      if (r.state !== 'queued' && r.state !== 'running') return { id: r.id, state: r.state, note: localized('The run is already finished').in(ctx.locale) };
      G.host?.send({ type: 'kill', id: r.id });
      return { id: r.id, stopping: true };
    },
  });
  api.tool({
    name: 'program_preview', description: localized('Preview a registered program\'s command, inputs, permissions, and checks.'),
    params: { program: S, nodeId: S }, required: ['program'],
    run: (doc, a, ctx) => {
      const p = needProgram(doc, ctx.map, a.program);
      const node = (a.nodeId ? findNode(doc, a.nodeId)?.node : null) || doc.root;
      const x = { node, map: ctx.map, inputFile: localized('(input file)').in(ctx.locale), resultFile: localized('(result file)').in(ctx.locale), runId: localized('(run ID)').in(ctx.locale) };
      const args = p.run.args.map((s) => fill(s, x));
      let c = null, error = null;
      try { c = commandFor(p, args, ctx.locale); } catch (err) { error = errorText(ctx.locale, err); }
      // Data to pass, in the same form as a real run, and its size
      const data = p.run.input === 'none' ? null : { node: nodeData(node, p.run.input === 'branch'), ...(p.run.input === 'map' ? { root: nodeData(doc.root, true) } : {}) };
      let count = 0;
      if (data) { const cnt = (d) => { count++; (d.children || []).forEach(cnt); }; cnt(data.node); }
      const sampleText = data ? JSON.stringify(data, null, 2) : '';
      const view = programView(p, ctx.map, ctx.locale);
      const checks = preChecks(p, view, c, error, args, node, count, ctx.locale);
      return { ...view, args, cmd: c?.cmd || null, cmdArgs: c ? c.args : null, ...(error ? { error } : {}), cwd: p.run.cwd === 'data' && fs.existsSync(dataDir(ctx.map)) ? dataDir(ctx.map) : path.dirname(p.path), nodeText: oneLine(node.text),
        checks, inputCount: count, inputSample: sampleText.length > 3000 ? sampleText.slice(0, 3000) + localized('\n… (truncated)').in(ctx.locale) : sampleText };
    },
  });
  // Whether the needed runtime, such as Python, is found. Cached briefly instead of checking each time.
  const toolFound = new Map();
  function interpreterOK(cmd) {
    const c = toolFound.get(cmd);
    if (c && Date.now() - c.at < 60000) return c.ok;
    let ok = false;
    try { const r = spawnSync(cmd, ['--version'], { timeout: 4000, windowsHide: true }); ok = !r.error && r.status === 0; } catch { ok = false; }
    toolFound.set(cmd, { ok, at: Date.now() });
    return ok;
  }
  /** Checks possible without running [{ level: ok|info|warn|error, text }]. */
  function preChecks(p, view, c, error, args, node, count, locale) {
    const out = [];
    const st = statOf(p.path);
    if (!st?.isFile()) out.push({ level: 'error', text: localized('Program file not found: ').in(locale) + p.path });
    if (error) out.push({ level: 'error', text: error });
    if (c && st?.isFile() && /\.py$/i.test(p.path) && !interpreterOK(c.cmd)) out.push({ level: 'error', text: localized('Python ({value1}) was not found. Choose its location in References → Run history → Settings.', { value1: (c.cmd) }).in(locale) });
    const left = args.filter((s) => /\{\{[^{}]+\}\}/.test(s));
    if (left.length) out.push({ level: 'warn', text: localized('Unknown argument placeholders: {value1}. See the argument help in Run settings.', { value1: (left.join(' ')) }).in(locale) });
    const kids = (node.children || []).length;
    if (p.run.input === 'none') out.push({ level: 'info', text: localized('Input is set to None. The node ID and map name are available in environment variables.').in(locale) });
    else if (p.run.input === 'node') out.push({ level: kids ? 'warn' : 'info', text: localized('Input is set to This node only. {value1}', { value1: (kids ? localized('This node has {value1} children. Use Node and descendants to include them.', { value1: (kids) }).in(locale) : localized('Descendants are omitted.').in(locale)) }).in(locale) });
    else out.push({ level: 'ok', text: localized('Input includes {value1} nodes ({value2}).', { value1: (count), value2: (p.run.input === 'map' ? localized('this node, its descendants, and the whole map').in(locale) : localized('this node and its descendants').in(locale)) }).in(locale) });
    if (p.run.scope === 'none') out.push({ level: 'info', text: localized('Write scope is Log only. The map will stay unchanged in a normal run.').in(locale) });
    if (!view.approved) out.push({ level: 'warn', text: (view.approvalLabel || localized('Approval is required on this computer').in(locale)) + localized(' (before test runs and normal runs)').in(locale) });
    if (!out.some((x) => x.level === 'error' || x.level === 'warn')) out.unshift({ level: 'ok', text: localized('Preflight checks found no issues').in(locale) });
    return out;
  }
  api.tool({
    name: 'approve_program', description: localized('Approve the current file and execution settings for a registered program on this computer. Browser-only operation.'),
    params: { program: S }, required: ['program'],
    run: (doc, a, ctx) => { onlyUser(ctx, localized('Approve a program').in(ctx.locale)); const p = needProgram(doc, ctx.map, a.program); approve(p, ctx.actor); return programView(p, ctx.map, ctx.locale); },
  });
  api.tool({
    name: 'set_program', mutates: true,
    description: localized('Update execution settings for a registered program. A settings change can require approval again.'),
    params: { program: S, run: O, name: S, description: S, path: S }, required: ['program'],
    run: (doc, a, ctx) => {
      const p = needProgram(doc, ctx.map, a.program);
      const wasOK = approvalOf(p).ok;
      const run = a.run ? normRun({ ...p.run, ...a.run }) : p.run;
      checkRun(run);
      if (p.scope === 'pc') {
        const c = conf(), rec = c.programs.find((x) => x.id === p.id);
        rec.run = run;
        if (a.name !== undefined && String(a.name).trim()) rec.name = String(a.name).trim();
        if (a.description !== undefined) rec.description = String(a.description);
        if (a.path) { const np = resolvePath(a.path); if (!statOf(np)?.isFile()) throw localizedError(localized('File not found: {value1}', { value1: np })); rec.path = np; }
        saveConf(c);
      } else {
        const r = doc.refs.find((x) => x.id === p.id);
        r.run = run;
      }
      const np = needProgram(doc, ctx.map, p.id);
      // Carry the approval over to new settings only if the user changed them in the browser. After a change by an
      // AI, it stays revoked until the next ▶ asks again.
      if (wasOK && np.path === p.path && ctx.actor === 'user') approve(np, ctx.actor);
      const v = programView(np, ctx.map, ctx.locale);
      return wasOK && !v.approved ? { ...v, note: localized('Settings changed, so approval was revoked. The next click on ▶ shows the new settings and asks for approval.').in(ctx.locale) } : v;
    },
  });
  api.tool({
    name: 'add_pc_program', description: localized('Register a program on this computer for use across maps. Browser-only operation.'),
    params: { path: S, name: S, description: S }, required: ['path'],
    run: (doc, a, ctx) => {
      onlyUser(ctx, localized('Register a program on this computer').in(ctx.locale));
      const p = resolvePath(a.path);
      if (!statOf(p)?.isFile()) throw localizedError(localized('File not found: {value1}', { value1: p }));
      if (!EXTS[path.extname(p).toLowerCase()]) throw localizedError(localized('Unsupported program type. Supported types: {value1}', { value1: Object.keys(EXTS).join(' ') }));
      const c = conf();
      const rec = { id: 'pc:' + ulid(), name: String(a.name || '').trim() || path.basename(p), path: p, description: String(a.description || ''), run: normRun({}), addedAt: new Date().toISOString() };
      c.programs.push(rec);
      saveConf(c);
      const prog = needProgram(doc, ctx.map, rec.id);
      approve(prog, ctx.actor);
      return programView(prog, ctx.map, ctx.locale);
    },
  });
  api.tool({
    name: 'remove_pc_program', description: localized('Remove a computer-wide program registration. Browser-only operation.'),
    params: { id: S }, required: ['id'],
    run: (_doc, a, ctx) => {
      onlyUser(ctx, localized('Unregister a program on this computer').in(ctx.locale));
      const c = conf();
      const n = c.programs.length;
      c.programs = c.programs.filter((x) => x.id !== a.id);
      if (c.programs.length === n) throw localizedError(localized('Program registration not found: {value1}', { value1: a.id }));
      delete c.approvals[a.id];
      saveConf(c);
      return { removed: a.id };
    },
  });
  api.tool({
    name: 'runner_settings', description: localized('Read local program runner settings. Only the browser can update them.'),
    params: { maxParallel: N, python: S },
    run: (_doc, a, ctx) => {
      const c = conf();
      if (a.maxParallel !== undefined || a.python !== undefined) {
        onlyUser(ctx, localized('Change run settings').in(ctx.locale));
        if (a.maxParallel !== undefined) c.maxParallel = Math.max(1, Math.min(10, Number(a.maxParallel) || 3));
        if (a.python !== undefined) c.python = String(a.python).trim() || 'python';
        saveConf(c);
        G.host?.send({ type: 'config', maxParallel: c.maxParallel });
      }
      return { maxParallel: c.maxParallel, python: c.python };
    },
  });

  // ---------- Automatic triggers, called from auto.js for the map open in the browser ----------
  const autoOnly = (ctx) => { if (ctx.actor !== 'plugin:' + PLUGIN) throw localizedError(localized('This tool is only available to automatic extensions (auto.js)')); };
  api.tool({
    name: 'on_change', description: localized('Automatic runner hook that checks changes against configured conditions.'),
    params: { ids: { type: 'array', items: S } },
    run: (doc, a, ctx) => {
      autoOnly(ctx);
      let started = 0;
      for (const p of programsOf(doc, ctx.map)) {
        const test = parseWhen(p.run.when);
        if (!test || !autoOK(p)) continue;
        const mk = ctx.map + '|' + p.key + '|' + p.run.when;
        let set = G.match.get(mk);
        // The first time, remember the current state. Nodes changed this time count as not matching before, and are
        // checked below.
        // Empty ids (start of automatic processing or reopened map) reset the memory.
        if (!(a.ids || []).length) set = null;
        if (!set) { const changed = new Set(a.ids || []); set = new Set(); walk(doc.root, (n) => { if (!changed.has(n.id) && test(n)) set.add(n.id); }); G.match.set(mk, set); }
        for (const id of a.ids || []) {
          const n = findNode(doc, id)?.node;
          const now = !!n && test(n);
          if (now && !set.has(id)) { set.add(id); autoRun(doc, ctx.map, p, id, 'change'); started++; }
          else if (!now) set.delete(id);
        }
      }
      return { started };
    },
  });
  api.tool({
    name: 'tick', description: localized('Automatic runner hook that checks execution schedules.'),
    params: {},
    run: (doc, _a, ctx) => {
      autoOnly(ctx);
      const now = new Date(), today = now.toISOString().slice(0, 10);
      let started = 0;
      for (const p of programsOf(doc, ctx.map)) {
        if (!(p.run.every || p.run.daily) || !autoOK(p)) continue;
        const iv = parseEvery(p.run.every);
        if (iv) {
          const k = p.key + '|' + p.run.every;
          if (!G.every[k]) G.every[k] = now.getTime(); // The first time, only start counting
          else if (now.getTime() - G.every[k] >= iv) { G.every[k] = now.getTime(); autoRun(doc, ctx.map, p, null, 'every'); started++; }
        }
        const d = parseDaily(p.run.daily);
        if (d) {
          const k = p.key + '|' + p.run.daily, due = now.getHours() * 60 + now.getMinutes() >= d[0] * 60 + d[1];
          if (G.daily[k] === undefined) G.daily[k] = due ? today : ''; // If the time had already passed at startup, do not run today
          else if (due && G.daily[k] !== today) { G.daily[k] = today; autoRun(doc, ctx.map, p, null, 'daily'); started++; }
        }
      }
      return { started };
    },
  });

  // ---------- For AI agents ----------
  api.stateInfo({
    id: 'runner',
    run: (doc, ctx) => {
      const list = programsOf(doc, ctx.map);
      if (!list.length) return {};
      const active = [...G.runs.values()].filter((r) => r.map === ctx.map && (r.state === 'queued' || r.state === 'running')).length;
      return { programs: { count: list.length, aiRunnable: list.filter((p) => p.run.ai && !p.run.confirm).length, ...(active ? { running: active } : {}) } };
    },
  });
  api.context({
    id: 'runner',
    run: (doc, ctx) => {
      const list = programsOf(doc, ctx.map);
      if (!list.length) return {};
      const names = list.map((p) => `${localized('“{value}”', { value: p.name }).in(ctx.locale)}${p.run.ai && !p.run.confirm ? '' : localized(' (AI runs disabled)').in(ctx.locale)}`);
      if (ctx.once('runner-list', names)) return { head: [localized('External programs (run_program to run, list_programs to list): {names}{extra}', { names: names.slice(0, 15).join(ctx.locale === 'en' ? ', ' : '、'), extra: names.length > 15 ? localized(' and {count} more', { count: names.length - 15 }).in(ctx.locale) : '' }).in(ctx.locale)] };
      return { head: [localized('External programs: {count}, unchanged. Use list_programs to inspect them.', { count: list.length }).in(ctx.locale)] };
    },
  });
  api.nodeInfo({
    id: 'runs',
    run: (_doc, node, ctx) => {
      const last = [...G.runs.values()].reverse().find((r) => r.map === ctx.map && r.nodeId === node.id && !r.test);
      return last ? { lastRun: brief(last) } : null;
    },
  });
}
