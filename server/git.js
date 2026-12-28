// Version control with Git (checkpoints, history, restoring)
import { execFile } from 'node:child_process';
import { textFor, localizedError } from '../shared/t.js';

const { t } = textFor(import.meta.url);

export const SCOPES = {
  all: ['.'],
  data: ['maps'],
  tool: ['app', 'shared', 'plugins', 'server', 'config.json', 'package.json'],
};

/** Reads `git status --porcelain=v2 --branch`. The paths look the same as in the short format ("old -> new" for renamed files). */
export function readStatus(out) {
  let branch = '', commit = '';
  const dirty = [];
  for (const line of out.split('\n')) {
    if (line.startsWith('# branch.oid ')) commit = line.slice(13);
    else if (line.startsWith('# branch.head ')) branch = line.slice(14) === '(detached)' ? 'HEAD' : line.slice(14);
    else if (line.startsWith('? ')) dirty.push(line.slice(2));
    else if (line.startsWith('1 ')) dirty.push(line.split(' ').slice(8).join(' '));
    else if (line.startsWith('u ')) dirty.push(line.split(' ').slice(10).join(' '));
    else if (line.startsWith('2 ')) dirty.push(line.split(' ').slice(9).join(' ').split('\t').reverse().join(' -> '));
  }
  return { branch: commit === '(initial)' ? '' : branch, commit: commit === '(initial)' ? '' : commit, dirty };
}

/** Time since a commit in the words of git ("5 minutes ago"). */
export function timeAgo(seconds) {
  const say = (n, unit) => n + ' ' + unit + (n === 1 ? '' : 's') + ' ago';
  if (seconds < 90) return say(Math.max(0, seconds), 'second');
  if (seconds < 90 * 60) return say(Math.round(seconds / 60), 'minute');
  if (seconds < 36 * 3600) return say(Math.round(seconds / 3600), 'hour');
  const days = Math.round(seconds / 86400);
  if (days < 14) return say(days, 'day');
  return days < 70 ? say(Math.round(days / 7), 'week') : say(Math.round(days / 30), 'month');
}

export function createGit(ROOT) {
  const run = (args, opts = {}) => new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.quotepath=false', ...args], { cwd: ROOT, maxBuffer: 20 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim())); else resolve(stdout);
    });
  });
  let identity = null;
  let last = null; // The last commit, which changes only together with its number
  async function ident() {
    if (identity) return identity;
    const name = await run(['config', 'user.name']).catch(() => '');
    identity = name.trim() ? [] : ['-c', 'user.name=Mind map', '-c', 'user.email=mindmap@localhost'];
    return identity;
  }
  let queue = Promise.resolve();
  const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

  const api = {
    available: true,
    async init(locale = 'ja') {
      try { await run(['--version']); } catch { api.available = false; return t('Git was not found. Install Git and add it to PATH.').in(locale); }
      try { await run(['rev-parse', '--git-dir']); } catch { await run(['init', '-b', 'main']); }
      return null;
    },
    async status() {
      if (!api.available) return { available: false };
      // The state of the app needs this very often, so it starts git once instead of three times
      const { branch, commit, dirty } = readStatus(await run(['--no-optional-locks', 'status', '--porcelain=v2', '--branch']));
      if (commit && last?.commit !== commit) {
        const [time, text] = (await run(['log', '-1', '--format=%ct%x09%h %s', commit])).trim().split(/\t(.*)/s);
        last = { commit, time: Number(time), text };
      }
      return { available: true, branch, dirty, lastCommit: commit ? last.text + ' (' + timeAgo(Math.floor(Date.now() / 1000) - last.time) + ')' : '' };
    },
    /** Commit if there are changes. Returns {committed, hash, files} */
    checkpoint(message, prefix = '', locale = 'ja') {
      return serial(async () => {
        if (!api.available) return { committed: false, reason: t('Git is unavailable').in(locale) };
        await run(['add', '-A']);
        const out = await run(['status', '--porcelain']);
        const files = out.split('\n').filter(Boolean).map((l) => l.slice(3));
        if (!files.length) return { committed: false, reason: t('No changes').in(locale) };
        const kinds = [];
        if (files.some((f) => f.startsWith('maps/'))) kinds.push(t('Map data').in(locale));
        if (files.some((f) => !f.startsWith('maps/'))) kinds.push(t('Program').in(locale));
        const msg = `${prefix}${message || kinds.join(locale === 'en' ? ' and ' : '・') + t(' changes').in(locale)} [${files.slice(0, 4).join(', ')}${files.length > 4 ? t(' and {value1} more', { value1: (files.length - 4) }).in(locale) : ''}]`;
        await run([...(await ident()), 'commit', '-m', msg]);
        const hash = (await run(['rev-parse', '--short', 'HEAD'])).trim();
        return { committed: true, hash, message: msg, files };
      });
    },
    async history({ limit = 30, path: p } = {}) {
      if (!api.available) return [];
      const out = await run(['log', `-${Math.max(1, Math.min(Math.trunc(Number(limit)) || 30, 200))}`, '--format=%H%x1f%h%x1f%cI%x1f%s', '--name-only', ...(p ? ['--', p] : [])]).catch(() => '');
      const list = [];
      for (const block of out.split(/\n(?=[0-9a-f]{40}\x1f)/)) {
        const [head, ...files] = block.split('\n').filter(Boolean);
        if (!head) continue;
        const [hash, short, date, message] = head.split('\x1f');
        const kinds = [];
        if (files.some((f) => f.startsWith('maps/'))) kinds.push('data');
        if (files.some((f) => !f.startsWith('maps/'))) kinds.push('tool');
        list.push({ hash, short, date, message, kinds, files: files.slice(0, 20), fileCount: files.length });
      }
      return list;
    },
    async diff({ commit, path: p } = {}) {
      // Resolve the name first, so that a value such as --output=… is never read as an option
      const full = commit && (await run(['rev-parse', '--verify', commit + '^{commit}'])).trim();
      const args = full ? ['show', '--stat', '--format=%h %s%n%cI', full] : ['diff', 'HEAD', '--stat'];
      const stat = await run([...args, ...(p ? ['--', p] : [])]);
      return stat.slice(0, 8000);
    },
    /** Return to the state of a commit. The history stays, and the restored state is added as a new commit */
    restore({ commit, scope = 'all' }, locale = 'ja') {
      const paths = SCOPES[scope];
      if (!paths) throw localizedError(t('scope must be all, data, or tool'));
      return serial(async () => {
        const full = (await run(['rev-parse', '--verify', commit + '^{commit}'])).trim();
        const before = (await run(['rev-parse', 'HEAD'])).trim();
        await run(['restore', `--source=${full}`, '--staged', '--worktree', '--', ...paths]);
        const changed = (await run(['status', '--porcelain'])).split('\n').filter(Boolean).map((l) => l.slice(3));
        if (!changed.length) return { restored: false, reason: t('The files already match that revision').in(locale) };
        const label = { all: t('All files').in(locale), data: t('Map data').in(locale), tool: t('Program').in(locale) }[scope];
        await run([...(await ident()), 'commit', '-m', t('Restore {value1} to {value2}', { value1: (label), value2: (full.slice(0, 7)) }).in(locale)]);
        return { restored: true, scope, to: full.slice(0, 7), from: before.slice(0, 7), changed, undoHint: t('To undo the restore, call git_restore with commit="{value1}"', { value1: (before.slice(0, 7)) }).in(locale) };
      });
    },
  };
  return api;
}
