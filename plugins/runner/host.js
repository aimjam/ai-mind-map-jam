// Process that runs external programs, separate from the app. plugins/runner/server.js starts it with fork.
// - It only starts programs, waits for them, and returns the output. server.js decides what may run (registration,
// approval, confirmation) before asking
// - Each program is started as its own process without a shell. Only batch files go through cmd, so server.js checks
// the characters in their arguments
// - Programs beyond the parallel limit (maxParallel) wait in a queue. After timeoutMs a program is stopped (on
// Windows with its child processes, taskkill /T /F)
// - Up to maxOut bytes each of stdout and stderr are kept, and the rest is dropped (truncated). Text is read as
// UTF-8, or as Shift_JIS if that fails
// - When server.js (the core) ends, running programs are stopped before this process ends
// From server.js: { type: 'config', maxParallel } / { type: 'start', job: { id, cmd, args, cwd, env, stdin,
// timeoutMs, maxOut, verbatim } } / { type: 'kill', id }
// To server.js: { type: 'state', id, state: 'queued' | 'running', pid? } / { type: 'exit', id, code, signal, stdout,
// stderr, ms, timedOut, killed, error, truncated }
import table from './locales/table.json' with { type: 'json' };

import { spawn, execFile } from 'node:child_process';
import { clientLocale } from '../../server/client.js';
import { textFor, setTextLocale, registerTable } from '../../shared/t.js';

const { t } = textFor(import.meta.url);
setTextLocale(clientLocale);

let maxParallel = 3;
registerTable('runner', table);

const queue = [];          // Waiting jobs
const running = new Map(); // id → { job, child, out, err, outLen, errLen, truncated, timer, started, timedOut, killed, done }

const send = (m) => { try { process.send(m); } catch { /* server.js has ended */ } };

const utf8 = new TextDecoder('utf-8', { fatal: true });
let sjis = null;
try { sjis = new TextDecoder('shift_jis'); } catch { /* Where it is unavailable, read as UTF-8 with replacement characters */ }
function decode(buf) {
  if (!buf.length) return '';
  try { return utf8.decode(buf).replace(/^﻿/, ''); } catch { /* Not UTF-8 */ }
  return sjis ? sjis.decode(buf) : buf.toString('utf8');
}

function killTree(r) {
  if (!r.child || r.done) return;
  const pid = r.child.pid;
  if (process.platform === 'win32' && pid) execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  else { try { r.child.kill('SIGKILL'); } catch { /* Already ended */ } }
}

function pump() {
  while (running.size < maxParallel && queue.length) start(queue.shift());
}

function start(job) {
  const r = { job, child: null, out: [], err: [], outLen: 0, errLen: 0, truncated: false, timer: null, started: Date.now(), timedOut: false, killed: false, done: false };
  running.set(job.id, r);
  const max = job.maxOut || 1e6;
  const keep = (list, key) => (c) => {
    const len = r[key];
    if (len >= max) { r.truncated = true; return; }
    const part = len + c.length > max ? c.subarray(0, max - len) : c;
    if (part.length < c.length) r.truncated = true;
    list.push(part); r[key] = len + part.length;
  };
  const finish = (code, signal, error) => {
    if (r.done) return;
    r.done = true;
    clearTimeout(r.timer);
    running.delete(job.id);
    send({ type: 'exit', id: job.id, code: code ?? null, signal: signal || null, stdout: decode(Buffer.concat(r.out)), stderr: decode(Buffer.concat(r.err)),
      ms: Date.now() - r.started, timedOut: r.timedOut, killed: r.killed, truncated: r.truncated, ...(error ? { error } : {}) });
    pump();
  };
  try {
    r.child = spawn(job.cmd, job.args || [], { cwd: job.cwd, env: job.env, windowsHide: true, shell: false, windowsVerbatimArguments: !!job.verbatim, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) { finish(null, null, err.message); return; }
  r.child.stdout.on('data', keep(r.out, 'outLen'));
  r.child.stderr.on('data', keep(r.err, 'errLen'));
  r.child.on('error', (err) => finish(null, null, err.code === 'ENOENT' ? t('Cannot start command because it was not found: {value1}', { value1: (job.cmd) }).in(job.locale) : err.message));
  r.child.on('close', (code, signal) => finish(code, signal));
  r.child.stdin.on('error', () => { /* The program ended without reading its input */ });
  r.child.stdin.end(job.stdin || '');
  r.timer = setTimeout(() => { r.timedOut = true; killTree(r); }, Math.max(1000, job.timeoutMs || 300000));
  send({ type: 'state', id: job.id, state: 'running', pid: r.child.pid || null });
}

process.on('message', (m) => {
  if (!m) return;
  if (m.type === 'config') { maxParallel = Math.max(1, Math.min(10, Number(m.maxParallel) || 3)); pump(); }
  else if (m.type === 'start') { queue.push(m.job); send({ type: 'state', id: m.job.id, state: 'queued' }); pump(); }
  else if (m.type === 'kill') {
    const qi = queue.findIndex((j) => j.id === m.id);
    if (qi >= 0) { queue.splice(qi, 1); send({ type: 'exit', id: m.id, code: null, signal: null, stdout: '', stderr: '', ms: 0, timedOut: false, killed: true, truncated: false }); return; }
    const r = running.get(m.id);
    if (r) { r.killed = true; killTree(r); }
  }
});
// When server.js (the core) ends, stop the running programs and end
process.on('disconnect', () => {
  for (const r of running.values()) { r.killed = true; killTree(r); }
  setTimeout(() => process.exit(0), 800);
});
process.on('uncaughtException', (err) => send({ type: 'log', message: t('Program worker error: ') + (err.stack || err.message) }));
send({ type: 'ready' });
