// Frequent folders in the dialog for choosing references.
// - Registered (📌): folders the user registered
// - Automatic (✨): folders opened at least AUTO_MIN times in the dialog (at most AUTO_MAX, most frequent first)
// - Removing: 📌 cancels the registration, and ✨ hides the folder from the list. It returns after being opened
// AUTO_MIN times again
// Stored in state/folders.json (not in Git, only for this computer).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FILE = path.join(ROOT, 'state', 'folders.json');
const AUTO_MIN = 3, AUTO_MAX = 6;

const keyOf = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { folders: Array.isArray(d.folders) ? d.folders : [] };
  } catch { return { folders: [] }; }
}
function save(d) {
  // Drop entries that are neither registered nor hidden and have no record of use
  d.folders = d.folders.filter((f) => f.pinned || f.hidden || f.count > 0);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + '\n');
  fs.renameSync(tmp, FILE);
}
function entryOf(d, p) {
  const k = keyOf(p);
  let f = d.folders.find((x) => keyOf(x.path) === k);
  if (!f) {
    f = { path: path.resolve(p), name: path.basename(p) || p, pinned: false, hidden: false, count: 0, last: null };
    d.folders.push(f);
  }
  return f;
}
const view = (f) => ({ path: f.path, name: f.name, count: f.count, last: f.last });

/** Record that a folder was opened (the basis for automatic entries) */
export function touchFolder(p) {
  if (!isDir(p)) throw localizedError(t('This path is not a folder: {value1}', { value1: p }));
  const d = load(), f = entryOf(d, p);
  f.count++;
  f.last = new Date().toISOString();
  if (f.hidden && f.count >= AUTO_MIN) f.hidden = false;
  save(d);
  return view(f);
}

/** Register a frequent folder (on: false cancels it) */
export function pinFolder(p, on = true) {
  if (on && !isDir(p)) throw localizedError(t('Folder not found: {value1}', { value1: p }));
  const d = load(), f = entryOf(d, p);
  f.pinned = !!on;
  save(d);
  return view(f);
}

/** Hide an automatic folder from the list (resets its count, so it returns after being opened AUTO_MIN times again) */
export function hideFolder(p) {
  const d = load(), f = entryOf(d, p);
  f.hidden = true;
  f.count = 0;
  save(d);
  return view(f);
}

/** List for the screen: registered (pinned), automatic (auto), and the last opened folder (last) */
export function listFolders() {
  const live = load().folders.filter((f) => isDir(f.path));
  const pinned = live.filter((f) => f.pinned).sort((a, b) => a.name.localeCompare(b.name, 'ja')).map(view);
  const auto = live
    .filter((f) => !f.pinned && !f.hidden && f.count >= AUTO_MIN)
    .sort((a, b) => b.count - a.count || String(b.last).localeCompare(String(a.last)))
    .slice(0, AUTO_MAX).map(view);
  const last = live.filter((f) => f.last).sort((a, b) => String(b.last).localeCompare(String(a.last)))[0];
  return { pinned, auto, last: last ? view(last) : null };
}
