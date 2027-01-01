// First setup: the features (plugins) that the user turned on or off for all maps on this computer (state/setup.json,
// not in Git), and the guide shown with them (guide/setup.<language>.md). A setting in a map comes first. Only the user can change this, in the window of app/setup.js.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FILE = path.join(ROOT, 'state/setup.json');

/** { at, on: { <plugin>: true|false }, approved: { <plugin>: [permission…] } }. at is empty until the first answer. */
export function readSetup() {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { at: String(s.at || ''), on: { ...s.on }, approved: { ...s.approved } };
  } catch { return { at: '', on: {}, approved: {} }; }
}

/** Keep the answer. chosen: IDs to turn on. offered: plugins as [{ id, permissions }]. */
export function writeSetup(chosen, offered) {
  const on = Object.fromEntries(offered.map((m) => [m.id, chosen.includes(m.id)]));
  const approved = Object.fromEntries(offered.filter((m) => on[m.id] && m.permissions.length).map((m) => [m.id, m.permissions]));
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ v: 1, at: new Date().toISOString(), on, approved }, null, 2));
}

/** Change only some plugins for all maps, without answering the first setup. ids: [{ id, permissions }]. */
export function changeSetup(ids, value) {
  const s = readSetup();
  for (const { id, permissions } of ids) { s.on[id] = value; if (value && permissions.length) s.approved[id] = permissions; else delete s.approved[id]; }
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ v: 1, ...s }, null, 2));
}

/** Whether the program of a command is on this computer, looked up the way the terminal starts it (server/pty.js). */
function installed(command) {
  const program = /^\s*(?:"([^"]+)"|(\S+))/.exec(command || '')?.slice(1).find(Boolean);
  if (!program) return false;
  if (process.platform !== 'win32') return spawnSync(process.env.SHELL || 'bash', ['-lc', 'command -v -- "$0"', program], { timeout: 5000, stdio: 'ignore' }).status === 0;
  const names = ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')].map((ext) => program + ext);
  const folders = /[\\/]/.test(program) ? [ROOT] : [ROOT, ...(process.env.PATH || '').split(path.delimiter).filter(Boolean)];
  return folders.some((folder) => names.some((name) => path.extname(name) && fs.statSync(path.resolve(folder, name), { throwIfNoEntry: false })?.isFile()));
}
/** The AI agents of config.json: { <id>: true if found on this computer } */
export function readAgents() {
  let agents = {};
  try { agents = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8').replace(/^\uFEFF/, '')).agents || {}; } catch { /* None */ }
  return Object.fromEntries(Object.entries(agents).filter(([id]) => id !== 'shell').map(([id, a]) => [id, installed((process.platform === 'win32' ? a.commandWindows : a.commandUnix) || a.command)]));
}

/** Guide in the language of the screen, otherwise in English. Read each time, so changes to the text apply at once. */
export function readGuide(locale) {
  for (const name of [locale, 'en']) {
    const file = 'guide/setup.' + name + '.md';
    try { return { file, text: fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/^\uFEFF/, '') }; } catch { /* Try the next language */ }
  }
  return { file: 'guide/setup.en.md', text: '' };
}
