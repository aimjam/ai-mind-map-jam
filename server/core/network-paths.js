// Network locations (\\server\share) in links and references of maps.
// Windows signs in to a server as soon as a program looks at a path on it, which sends the user's sign-in information.
// A map from someone else could name any server, so the app does not touch such a path by itself (images, previews,
// lists) until the user has opened a location on that server from the browser. The servers are recorded in
// state/network-hosts.json (not in Git, only for this computer).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

const FILE = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), 'state/network-hosts.json');
const LOCAL = new Set(['wsl$', 'wsl.localhost']); // Linux files on this computer

/** Server name of a Windows network path in lowercase, or null for a path on this computer. */
export function networkHost(p, platform = process.platform) {
  if (platform !== 'win32') return null;
  const s = path.win32.resolve(String(p ?? ''));
  if (!s.startsWith('\\\\')) return null;
  if (/^\\\\\?\\[a-z]:(\\|$)/i.test(s)) return null; // Long form of a drive path
  const host = (/^\\\\[?.]\\UNC\\([^\\]+)/i.exec(s) || /^\\\\([^\\]+)/.exec(s))?.[1].toLowerCase() || '?';
  return LOCAL.has(host) ? null : host;
}

let hosts = null;
function allowed() {
  if (!hosts) { try { hosts = new Set(JSON.parse(fs.readFileSync(FILE, 'utf8')).hosts); } catch { hosts = new Set(); } }
  return hosts;
}
/** Whether the path is on a server that the user has not opened yet. */
export const isUnopened = (p) => { const host = networkHost(p); return !!host && !allowed().has(host); };
/** The user opened this path from the browser: remember its server. */
export function allowNetworkPath(p) {
  const host = networkHost(p);
  if (!host || /^[?.]$/.test(host) || allowed().has(host)) return;
  allowed().add(host);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ hosts: [...hosts].sort() }, null, 2));
}
/** Throw if the path is on a server that the user has not opened yet. */
export function checkNetworkPath(p) {
  if (isUnopened(p)) throw localizedError(t('This network location has not been opened on this computer. If you trust it, right-click the link and choose Open containing folder: {path}', { path: p }));
}
