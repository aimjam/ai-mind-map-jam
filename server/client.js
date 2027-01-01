// Shared code for connecting to the running app server (used by mcp.js and cli.js)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLocale } from '../shared/i18n.js';
import { textFor } from '../shared/t.js';

const { t } = textFor(import.meta.url);

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const readJSON = (file) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')); } catch { return {}; } };

export function serverPort() {
  if (process.env.MINDMAP_PORT) return Number(process.env.MINDMAP_PORT);
  return readJSON('state/server.json').port || readJSON('config.json').port || 4517;
}

const systemLocale = Intl.DateTimeFormat().resolvedOptions().locale;
export function clientLocale() {
  const preference = readJSON('state/session.json').ui?.language ?? readJSON('config.json').language; // The latter before the first session
  return resolveLocale(preference, [systemLocale]);
}

// Uses node:http without keeping connections (agent: false) instead of fetch.
// fetch keeps them, which makes Node crash on process.exit() in Windows
// (Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c).
function request(method, p, body) {
  return new Promise((resolve, reject) => {
    const locale = clientLocale();
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: serverPort(), path: p, method, agent: false,
      headers: { 'Accept-Language': locale, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new Error(t('Could not read the server response (HTTP {status})', { status: res.statusCode }).in(locale))); }
      });
      res.on('error', reject);
    });
    req.on('error', () => reject(new Error(t('Could not connect to the app. Start it with start.bat on Windows, ./start.sh on macOS or Linux, or npm start.', {}).in(locale))));
    if (data) req.write(data);
    req.end();
  });
}

export function getJSON(p) {
  return request('GET', p);
}

/** The AI outside the app to which this process belongs, if it says so. Hooks and tools of one AI share these values. */
export const aiSession = { session: process.env.CLAUDE_CODE_SESSION_ID || null, parent: Number(process.env.CLAUDE_PID) || null };

/** client: who calls, if it is an AI outside the app (server/seats.js) */
export async function callTool(tool, args, actor, client) {
  const j = await request('POST', '/api/call', { tool, args, actor, ...(client ? { client } : {}) });
  if (!j.ok) throw new Error(j.error);
  return j.result;
}

/** What the AI is asked about: the message of the user, if known, and the selected nodes */
export const aboutOf = (state, message = '') => [message, ...(state?.selection || []).slice(0, 8).map((n) => n.text)].filter(Boolean).join('\n').slice(0, 2000);

/**
 * Lines of plugins that every AI should have at the start (everyAI of api.context). Claude Code gets them attached to the
 * messages of the user (server/cli.js context). Other AIs get them with get_state (server/mcp.js) or the state command
 * (server/cli.js). With a session, each line comes once in it.
 */
export async function startLines(state, { session, actor, client }) {
  if (!state?.map?.name) return [];
  try { return (await callTool('plugin_context', { map: state.map.name, session, everyAI: true, about: aboutOf(state) }, actor, client)).head; } catch { return []; } // The state is useful without them
}
