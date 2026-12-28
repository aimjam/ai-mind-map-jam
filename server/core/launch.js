// Opens (launches) files of node links, references, and backups in apps on this computer
// - Only types on the allowed list are opened (section for opening files on the Display tab). Others, including Excel
// and PDF, are not opened,
// only shown in their folder (open_path, openInOS in refs.js)
// - With the switch (enabled) off, no file is opened
// - Opening and changing the settings work only from a click in the browser (actor is 'user'). AI tool calls can do
// neither
// (even if an AI changes a link, it opens only after the user clicks it and sees the location in the confirmation, on
// by default)
// The settings are stored in state/launch.json (not in Git, only for this computer)
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXEC_EXTS, COMMON_DOC_EXTS, DEFAULT_OPEN_EXTS } from '../../shared/model.js';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FILE = path.join(ROOT, 'state/launch.json');
// v: version of the settings format. In version 2, files not on the allowed list never open, whatever their type
// (version 1 stopped only executable types)
const VERSION = 2;
export const LAUNCH_DEFAULTS = { enabled: true, confirm: true, exts: DEFAULT_OPEN_EXTS };

/** Normalize a list of extensions (lowercase, leading ".", no duplicates) */
const normExts = (list) => [...new Set((Array.isArray(list) ? list : String(list || '').split(/[\s,、;]+/))
  .map((x) => String(x).trim().toLowerCase()).filter(Boolean).map((x) => (x.startsWith('.') ? x : '.' + x))
  .filter((x) => /^\.[a-z0-9-]{1,24}$/.test(x)))];

export function launchSettings() {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* First time */ }
  if (!s) return { ...LAUNCH_DEFAULTS, exts: [...LAUNCH_DEFAULTS.exts], knownExts: EXEC_EXTS };
  let exts = Array.isArray(s.exts) ? normExts(s.exts) : [...LAUNCH_DEFAULTS.exts];
  // Settings of version 1 (only executable types were listed): add common documents and images, which could be opened
  // until now, to the allowed list
  if (s.v !== VERSION) exts = [...new Set([...exts, ...COMMON_DOC_EXTS])];
  return {
    enabled: typeof s.enabled === 'boolean' ? s.enabled : LAUNCH_DEFAULTS.enabled,
    confirm: typeof s.confirm === 'boolean' ? s.confirm : LAUNCH_DEFAULTS.confirm,
    exts,
    knownExts: EXEC_EXTS, // Executable files and files that can contain macros, used to choose the confirmation text
  };
}

export function setLaunchSettings(a, actor) {
  if (actor !== 'user') throw localizedError(t('Only the user can change file opening permissions under Display in the browser'));
  const cur = launchSettings();
  const next = {
    v: VERSION,
    enabled: a.enabled !== undefined ? !!a.enabled : cur.enabled,
    confirm: a.confirm !== undefined ? !!a.confirm : cur.confirm,
    exts: a.exts !== undefined ? normExts(a.exts) : cur.exts,
  };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2));
  return launchSettings();
}

/** Target of a shortcut (.lnk), shown in the confirmation, or null if it cannot be read */
export function shortcutTarget(p) {
  if (process.platform !== 'win32' || path.extname(p).toLowerCase() !== '.lnk') return Promise.resolve(null);
  // Pass the path in an environment variable, not in the command text
  const ps = '$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:MM_LNK); [pscustomobject]@{target=$s.TargetPath;args=$s.Arguments;workDir=$s.WorkingDirectory} | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, MM_LNK: p }, timeout: 8000, windowsHide: true }, (err, out) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(String(out).trim())); } catch { resolve(null); }
    });
  });
}

/**
 * Open (launch) a file, only if actor is 'user' (a click in the browser), the switch is on, and the extension is on
 * the allowed list.
 * The working folder is the folder of the file, so that a batch file can use files next to it
 */
export function launchFile(p, actor, locale = 'ja') {
  if (actor !== 'user') throw localizedError(t('Files open only when the user clicks a link in the browser. AI can reveal the folder with open_path.'));
  const s = launchSettings();
  if (!s.enabled) throw localizedError(t('Open linked files is off. Turn it on in the Display tab.'));
  const st = fs.statSync(p, { throwIfNoEntry: false });
  if (!st) throw localizedError(t('File not found: {value1}', { value1: p }));
  if (st.isDirectory()) throw localizedError(t('Use open_path to open this folder: {value1}', { value1: p }));
  const ext = path.extname(p).toLowerCase();
  if (process.platform !== 'win32' && ext === '.lnk') throw localizedError(t('Windows shortcuts can only be opened on Windows.'));
  if (!s.exts.includes(ext)) throw localizedError(t('This file type is outside the allowed list: {value1}. Manage allowed types under Display → Open files.', { value1: (ext || t('No file extension').in(locale)) }));
  // Files open with start of cmd, which could expand names with %, so those are refused (the user can open them from
  // the folder)
  if (process.platform === 'win32' && /[%"\r\n]/.test(p)) throw localizedError(t('Open this file from its folder because the name contains special characters such as %: {value1}', { value1: p }));
  let child;
  if (process.platform === 'win32') child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${p}"`], { windowsVerbatimArguments: true, cwd: path.dirname(p), detached: true, stdio: 'ignore', windowsHide: true });
  else if (process.platform === 'darwin') child = spawn('open', [p], { cwd: path.dirname(p), detached: true, stdio: 'ignore' });
  else child = spawn('xdg-open', [p], { cwd: path.dirname(p), detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return { launched: p };
}
