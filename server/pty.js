// Built-in terminal: runs the CLI of an AI agent in a pseudo terminal and keeps it alive across browser reloads
import { chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { textFor, textIn, packText } from '../shared/t.js';

const { t } = textFor(import.meta.url);

/** node-pty 1.1.0 is published without the permission to run its helper for macOS, and no terminal starts there (microsoft/node-pty#850). */
function allowHelper() {
  if (process.platform !== 'darwin') return;
  try {
    const folder = path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
    chmodSync(path.join(folder, 'prebuilds', 'darwin-' + process.arch, 'spawn-helper'), 0o755);
  } catch { /* Not installed, or built on this computer with the right permission */ }
}
allowHelper();

let ptyLib = null, ptyError = null;
try { ptyLib = (await import('node-pty')).default; } catch (err) { ptyError = err.message; }

// If this server was itself started from an AI CLI such as Claude Code, do not pass on the variables of that session
// to the AI in the built-in terminal. It would be treated as a child session, which causes problems
// such as conversations that are not saved ("Transcript saving is off"), and would receive internal tokens.
// Variables set by the user, such as CLAUDE_CODE_USE_BEDROCK, are kept.
const SESSION_ENV = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_.*|CLAUDE_CODE_(CHILD_.*|SESSION_.*|MESSAGING_.*|ENTRYPOINT|EXECPATH|SSE_PORT|EMIT_.*|STARTUP_.*|ENABLE_SDK_.*|ENABLE_TASKS|QUESTION_.*))$/i;
function inheritedEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !SESSION_ENV.test(k)));
}

export function createPtyManager({ ROOT, getConfig, port, onData, onExit, log }) {
  const sessions = new Map(); // Seat ID (server/seats.js) -> { proc, buffer, cols, rows }

  /** agent: seat ID. kind: name of the agent in config.json. Several seats can have the same kind. */
  function start(agent, kind, cols = 100, rows = 30, locale = 'ja') {
    if (sessions.has(agent)) return sessions.get(agent);
    const def = getConfig().agents?.[kind];
    if (!def) throw new Error(t('The agent {agent} is missing from config.json.', { agent: kind }).in(locale));
    const win = process.platform === 'win32';
    const command = (win ? def.commandWindows : def.commandUnix) || def.command;
    if (!ptyLib) {
      const heading = t('Could not load the embedded terminal component (node-pty).').in(locale);
      const recovery = t('Run npm ci to reinstall dependencies, or open this folder in a separate terminal and run {command}. You can still edit the map with MCP.', { command }).in(locale);
      onData(agent, `\r\n\x1b[31m${heading}\x1b[0m\r\n${ptyError}\r\n\r\n${recovery}\r\n`);
      return null;
    }
    const file = win ? 'cmd.exe' : (process.env.SHELL || 'bash');
    const args = win ? ['/d', '/c', command] : ['-lc', command];
    const env = { ...inheritedEnv(), MINDMAP_ACTOR: 'ai:' + agent, MINDMAP_PORT: String(port), TERM: 'xterm-256color', COLORTERM: 'truecolor', ...(def.env || {}) };
    const proc = ptyLib.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: ROOT, env, ...(win ? { useConptyDll: true } : {}) });
    const s = { proc, buffer: '', cols, rows, command, startedAt: Date.now() };
    sessions.set(agent, s);
    log('agent_start', { agent, command });
    proc.onData((d) => {
      s.buffer += d;
      if (s.buffer.length > 300000) s.buffer = s.buffer.slice(-200000);
      onData(agent, d);
    });
    proc.onExit(({ exitCode }) => {
      const killed = sessions.get(agent) !== s; // Ended by the app (kill). A new one may already run under this ID
      if (!killed) sessions.delete(agent);
      log('agent_exit', { agent, exitCode });
      if (killed && sessions.has(agent)) return;
      const missing = exitCode === 9009 || exitCode === 127;
      const quickFailure = Date.now() - s.startedAt < 3000 && exitCode !== 0;
      const hint = missing || quickFailure ? t('Could not start {command}. Verify the CLI is installed and on PATH.', { command }) : null;
      onExit(agent, exitCode, textIn(hint, locale), packText(hint), killed);
    });
    return s;
  }

  return {
    available: !!ptyLib,
    start,
    input(agent, data) { sessions.get(agent)?.proc.write(data); },
    resize(agent, cols, rows) {
      const s = sessions.get(agent);
      if (!s || !cols || !rows) return;
      try { s.proc.resize(Math.max(20, cols | 0), Math.max(5, rows | 0)); s.cols = cols; s.rows = rows; } catch { /* Just ended */ }
    },
    kill(agent) { const s = sessions.get(agent); if (s) { try { s.proc.kill(); } catch { /* Already ended */ } sessions.delete(agent); } },
    killAll() { for (const a of [...sessions.keys()]) this.kill(a); },
    buffer(agent) { return sessions.get(agent)?.buffer || ''; },
    running() { return [...sessions.keys()]; },
    hostname: os.hostname(),
  };
}
