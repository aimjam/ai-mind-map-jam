// References (files and folders linked to a map) and backups before changes.
// References stay where they are and are not copied. Before an AI changes one, a copy goes to backups/.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXEC_EXTS } from '../../shared/model.js';
import { textFor, localizedError } from '../../shared/t.js';
import { isUnopened } from './network-paths.js';

const { t: localized } = textFor(import.meta.url);

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BACKUPS = path.join(ROOT, 'backups');
const INDEX = path.join(BACKUPS, 'index.json');

/**
 * Roles: readme = always read before working on the map / skill = read and follow for work that fits its description
 * / source = material for the map, or to be changed / program = run by the external program plugin
 */
export const ROLES = ['readme', 'skill', 'source', 'program'];

/**
 * An imported map may come from someone else. The AI reads and follows references with the role readme or skill on its
 * own, and programs can be run, so these roles are taken away: linked files become source, internal files become
 * internal. The files stay linked, and the user can choose the roles again. Returns how many were changed.
 */
export function resetImportedRefRoles(doc) {
  let count = 0;
  for (const r of doc.refs || []) {
    if (!['readme', 'skill', 'program'].includes(r.role)) continue;
    r.role = r.internal ? 'internal' : 'source';
    count++;
  }
  return count;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', '.idea', '.vs']);
const BINARY_EXT = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.xlsm', '.ppt', '.pptx', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico', '.zip', '.7z', '.exe', '.dll', '.mp3', '.mp4', '.mov', '.wav']);
const EXEC_EXT = new Set(EXEC_EXTS); // Executable files, which are shown in their folder instead of being opened (list in shared/model.js)

/** Turn an entered path into an absolute one (also accepts the quotes of "Copy as path" in Windows, and file:///) */
export function resolvePath(p) {
  let s = String(p ?? '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (/^file:\/\//i.test(s)) { s = decodeURIComponent(s.replace(/^file:\/\/\/?/i, process.platform === 'win32' ? '' : '/')); }
  if (!s) throw localizedError(localized('Enter a file or folder path'));
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(ROOT, s);
}

const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
export const samePath = (a, b) => norm(a) === norm(b);
/** Whether child is dir itself or inside it */
export function isInside(child, dir) {
  const r = path.relative(dir, child);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

/** State of a file or folder, or null if it is missing or on a server that the user has not opened (network-paths.js). */
export function statOf(p) { try { return isUnopened(p) ? null : fs.statSync(p); } catch { return null; } }

function readHead(file, bytes = 65536) {
  const fd = fs.openSync(file, 'r');
  try { const buf = Buffer.alloc(bytes); const n = fs.readSync(fd, buf, 0, bytes, 0); return buf.subarray(0, n); } finally { fs.closeSync(fd); }
}
const isBinaryBuf = (buf) => buf.includes(0);
export const isBinaryName = (file) => BINARY_EXT.has(path.extname(file).toLowerCase());

/**
 * Take one line that describes the file from its beginning (description in the frontmatter, then heading, then first
 * line)
 */
function describeFile(file) {
  if (isBinaryName(file)) return '';
  let text;
  try { const buf = readHead(file, 16384); if (isBinaryBuf(buf)) return ''; text = buf.toString('utf8').replace(/^﻿/, ''); } catch { return ''; }
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fm) {
    const d = fm[1].match(/^description:\s*(.+)$/m);
    if (d) return d[1].trim().replace(/^["']|["']$/g, '').slice(0, 160);
    text = text.slice(fm[0].length);
  }
  const head = text.match(/^#{1,3}\s+(.+)$/m);
  if (head) return head[1].trim().slice(0, 120);
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return (line || '').slice(0, 120);
}
const FOLDER_DOCS = ['SKILL.md', 'README.md', 'readme.md', 'Readme.md', 'index.md', 'AGENTS.md', 'CLAUDE.md'];
function folderDoc(dir) { for (const f of FOLDER_DOCS) if (statOf(path.join(dir, f))?.isFile()) return f; return null; }

const descCache = new Map(); // path -> { mtime, desc }
function autoDescription(p, st) {
  const c = descCache.get(p);
  if (c && c.mtime === st.mtimeMs) return c.desc;
  let desc = '';
  if (st.isDirectory()) { const d = folderDoc(p); if (d) desc = describeFile(path.join(p, d)); }
  else desc = describeFile(p);
  descCache.set(p, { mtime: st.mtimeMs, desc });
  return desc;
}

/** Guess the role when adding: SKILL.md and folders that contain it are skills, README files are README, others are source */
export function guessRole(p, st) {
  const base = path.basename(p).toLowerCase();
  if (st?.isDirectory()) return statOf(path.join(p, 'SKILL.md'))?.isFile() ? 'skill' : 'source';
  if (base === 'skill.md') return 'skill';
  if (['readme.md', 'readme.txt', 'readme', 'agents.md', 'claude.md'].includes(base)) return 'readme';
  return 'source';
}

/** Current state of a reference (existence, kind, size, modification date, automatic description) */
export function refStatus(ref) {
  const st = statOf(ref.path);
  if (!st) return { ...ref, exists: false, ...(isUnopened(ref.path) ? { unopened: true } : {}) };
  return {
    ...ref, exists: true, kind: st.isDirectory() ? 'folder' : 'file',
    ...(st.isDirectory() ? {} : { size: st.size }), mtime: new Date(st.mtimeMs).toISOString(),
    autoDescription: autoDescription(ref.path, st) || undefined,
    ...(!st.isDirectory() && (isBinaryName(ref.path)) ? { binary: true } : {}),
  };
}

/** List of files in a folder (recursive, without heavy folders) */
export function listFolder(dir, limit = 400) {
  const out = []; let more = false;
  const visit = (d, depth) => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.isDirectory() - b.isDirectory()) || a.name.localeCompare(b.name, 'ja'));
    for (const e of ents) {
      if (out.length >= limit) { more = true; return; }
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < 8) visit(full, depth + 1); continue; }
      const st = statOf(full);
      out.push({ file: path.relative(dir, full).replace(/\\/g, '/'), size: st?.size ?? 0, mtime: st ? new Date(st.mtimeMs).toISOString() : null });
    }
  };
  visit(dir, 0);
  return { files: out, truncated: more };
}

/**
 * Read the same kind of list as listFolder, with parallel reads for folders with many files. About 3 times as fast, and
 * other operations do not wait. The order is not fixed.
 */
export async function scanFolder(dir, limit = 20000) {
  const files = []; let truncated = false;
  const visit = async (d, depth) => {
    let ents;
    try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
    await Promise.all(ents.map(async (e) => {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < 8 && !truncated) await visit(full, depth + 1); return; }
      if (files.length >= limit) { truncated = true; return; }
      const f = { file: path.relative(dir, full).replace(/\\/g, '/'), size: 0, mtime: null };
      files.push(f);
      try { const st = await fs.promises.stat(full); f.size = st.size; f.mtime = st.mtime.toISOString(); } catch { /* List files that cannot be read by their name */ }
    }));
  };
  await visit(dir, 0);
  return { files, truncated };
}

/** Read a range of lines from a text file. Returns guidance for formats it cannot read, such as PDF and Word */
export function readText(file, { offset = 1, limit = 400, locale = 'ja' } = {}) {
  const st = statOf(file);
  if (!st) throw localizedError(localized('File not found: {value1}', { value1: file }));
  if (st.isDirectory()) throw localizedError(localized('Expected a file. This path is a folder: {value1}', { value1: file }));
  if (isBinaryName(file) || isBinaryBuf(readHead(file, 8192))) {
    return { path: file, binary: true, size: st.size, note: localized('This file is not plain text. Read PDFs and images directly with your AI file reader, such as Claude Code Read. Convert Word and Excel files before reading them.').in(locale) };
  }
  if (st.size > 20e6) throw localizedError(localized('File exceeds the 20 MB limit: {value1}', { value1: file }));
  const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
  const from = Math.max(1, Number(offset) || 1);
  const to = Math.min(lines.length, from - 1 + Math.max(1, Number(limit) || 400));
  let text = lines.slice(from - 1, to).join('\n');
  let cut = false;
  if (text.length > 60000) { text = text.slice(0, 60000); cut = true; }
  return { path: file, totalLines: lines.length, from, to, text, ...(to < lines.length || cut ? { more: localized('Continue reading with offset: {value1}', { value1: (to + 1) }).in(locale) } : {}) };
}

// ---------- Folder contents, for choosing from a list on the screen ----------
export function browse(p, locale = 'ja') {
  if (!p) {
    const entries = [];
    const add = (name, full) => { if (statOf(full)?.isDirectory() && !entries.some((e) => samePath(e.path, full))) entries.push({ name, path: full, kind: 'folder' }); };
    add(localized('Home').in(locale), os.homedir());
    add(localized('Desktop').in(locale), path.join(os.homedir(), 'Desktop'));
    add(localized('Documents').in(locale), path.join(os.homedir(), 'Documents'));
    add(localized('Downloads').in(locale), path.join(os.homedir(), 'Downloads'));
    for (const k of ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer']) if (process.env[k]) add(path.basename(process.env[k]), process.env[k]);
    add(localized('App folder').in(locale), ROOT);
    if (process.platform === 'win32') for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZ') add(localized('{value1}: drive', { value1: (c) }).in(locale), `${c}:\\`);
    else add('/', '/');
    return { path: null, parent: null, entries };
  }
  const dir = resolvePath(p);
  const st = statOf(dir);
  if (!st) throw localizedError(localized('Reference not found: {value1}', { value1: dir }));
  if (!st.isDirectory()) return browse(path.dirname(dir), locale);
  const entries = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const kind = e.isDirectory() ? 'folder' : e.isFile() ? 'file' : null;
    if (!kind) continue;
    // Folders get a modification date too, for sorting in the dialog. Only files have a size
    const s = statOf(full);
    entries.push({ name: e.name, path: full, kind, ...(s ? { ...(kind === 'file' ? { size: s.size } : {}), mtime: new Date(s.mtimeMs).toISOString() } : {}) });
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'ja') : a.kind === 'folder' ? -1 : 1));
  const parent = path.dirname(dir);
  return { path: dir, parent: samePath(parent, dir) ? '' : parent, entries };
}

/**
 * Open with the default app of the system (executable files are only shown in their folder). With folder: true, open
 * the containing folder with the file selected
 */
export function openInOS(p, { folder = false, locale = 'ja' } = {}) {
  const st = statOf(p);
  if (!st) throw localizedError(localized('Reference not found: {value1}', { value1: p }));
  // On macOS, an app is a folder with an extension, and opening it would run it
  const bundle = process.platform === 'darwin' && st.isDirectory() && path.extname(p) !== '';
  const reveal = folder || bundle || (!st.isDirectory() && EXEC_EXT.has(path.extname(p).toLowerCase()));
  let child;
  if (process.platform === 'win32') child = spawn('explorer.exe', [reveal ? `/select,"${p}"` : `"${p}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' });
  else if (process.platform === 'darwin') child = spawn('open', reveal ? ['-R', p] : [p], { detached: true, stdio: 'ignore' });
  else child = spawn('xdg-open', [reveal ? path.dirname(p) : p], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return { opened: p, ...(reveal ? { note: folder ? localized('Opened the containing folder').in(locale) : localized('Revealed the executable in its containing folder').in(locale) } : {}) };
}

// ---------- Backups before an AI changes a file ----------
const readIndex = () => { try { return JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { return []; } };
const writeIndex = (list) => { fs.mkdirSync(BACKUPS, { recursive: true }); fs.writeFileSync(INDEX + '.tmp', JSON.stringify(list, null, 2)); fs.renameSync(INDEX + '.tmp', INDEX); };
const stamp = (d = new Date()) => {
  const z = (n, w = 2) => String(n).padStart(w, '0');
  return { day: `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}`, time: `${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}-${z(d.getMilliseconds(), 3)}` };
};

/** Back up the current contents. Does nothing if they equal the latest backup */
export function backupFile(p, { by = 'unknown', reason = '', locale = 'ja' } = {}) {
  const file = resolvePath(p);
  const st = statOf(file);
  if (!st) return { skipped: localized('The file does not exist yet and needs no backup').in(locale), path: file };
  if (st.isDirectory()) throw localizedError(localized('Specify a file inside the folder to back up: {value1}', { value1: file }));
  if (st.size > 100e6) throw localizedError(localized('Cannot back up files larger than 100 MB: {value1}', { value1: file }));
  if (isInside(file, BACKUPS)) return { skipped: localized('The file is inside the backups folder').in(locale), path: file };
  const data = fs.readFileSync(file);
  const hash = crypto.createHash('sha1').update(data).digest('hex');
  const list = readIndex();
  const last = list.filter((b) => samePath(b.original, file)).at(-1);
  if (last && last.hash === hash && statOf(path.join(BACKUPS, last.file))) return { skipped: localized('The most recent backup already has the same contents').in(locale), id: last.id, path: file };
  const { day, time } = stamp();
  const rel = `${day}/${time}__${path.basename(file)}`;
  fs.mkdirSync(path.join(BACKUPS, day), { recursive: true });
  fs.writeFileSync(path.join(BACKUPS, rel), data);
  const entry = { id: `${day}-${time}-${hash.slice(0, 6)}`, original: file, file: rel, savedAt: new Date().toISOString(), by, size: st.size, hash, ...(reason ? { reason } : {}) };
  list.push(entry);
  writeIndex(list);
  return { backedUp: true, ...entry, backupPath: path.join(BACKUPS, rel) };
}

/** List of backups, newest first. With path, only those of that file, or of the files in that folder */
export function listBackups(p, limit = 50) {
  let list = readIndex();
  if (p) { const t = resolvePath(p); list = list.filter((b) => isInside(b.original, t) || samePath(b.original, t)); }
  return list.slice(-limit).reverse().map((b) => ({ ...b, backupPath: path.join(BACKUPS, b.file) }));
}

/** Restore a backup to its original place. The contents before that are backed up too, so restoring can be undone */
export function restoreBackup(id, by = 'unknown', locale = 'ja') {
  const b = readIndex().find((x) => x.id === id);
  if (!b) throw localizedError(localized('Backup not found: {value1}', { value1: id }));
  const src = path.join(BACKUPS, b.file);
  if (!statOf(src)) throw localizedError(localized('The backup file is missing: {value1}', { value1: src }));
  const before = backupFile(b.original, { by, reason: localized('Contents before restoring from a backup').in(locale) });
  fs.mkdirSync(path.dirname(b.original), { recursive: true });
  fs.copyFileSync(src, b.original);
  return { restored: b.original, from: b.savedAt, previousSavedAs: before.id || null };
}
