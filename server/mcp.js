#!/usr/bin/env node
// MCP server (standard input and output), started by Claude Code, Codex CLI, Antigravity CLI (agy), or Gemini CLI.
// It offers the tools of the running app server to the AI as they are.
// The tools are defined in server/core/ops.js and server/kernel.js. This file only relays them.
import crypto from 'node:crypto';
import readline from 'node:readline';
import { callTool, getJSON, clientLocale, aiSession } from './client.js';
import { textFor, setTextLocale } from '../shared/t.js';

const { t } = textFor(import.meta.url);
setTextLocale(clientLocale);

let actor = process.env.MINDMAP_ACTOR || 'ai';
// An AI in a built-in terminal has its name from the app. One outside the app describes its process, so that several
// of them are told apart (server/seats.js)
const client = process.env.MINDMAP_ACTOR ? null : { token: crypto.randomUUID(), pid: process.pid, session: aiSession.session, parent: aiSession.parent || process.ppid };
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
/**
 * Lines of plugins that every AI should have at the start (everyAI of api.context). Claude Code gets them attached to the
 * messages of the user (server/cli.js). Other AIs get them here with get_state, each line once in a session.
 */
const contextSession = aiSession.session || crypto.randomUUID();
async function startLines(state) {
  if (!state?.map?.name) return '';
  try { return (await callTool('plugin_context', { map: state.map.name, session: contextSession, everyAI: true }, actor, client)).head.join('\n'); } catch { return ''; } // The state is useful without them
}

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => { if (id !== undefined) out({ jsonrpc: '2.0', id, result }); };
  const fail = (code, message) => { if (id !== undefined) out({ jsonrpc: '2.0', id, error: { code, message } }); };
  try {
    switch (method) {
      case 'initialize': {
        const name = params?.clientInfo?.name;
        if (client && name) actor = 'ai:' + String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-');
        return reply({
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'mindmap', version: '0.1.0' },
          instructions: t('This app is a shared mind map that the user and AI edit together.\nCall get_state first to identify the active map, selection, and recent user actions.\nUse get_outline to read the structure. Use add_node, add_outline, update_node, set_meta, or batch to edit.\nUse ui_select to show nodes, and ui_set_view or ui_set_filter to change the display.\nUse list_refs or get_state to identify linked references. Read the map\'s readme before work and apply relevant skills. Read or edit source references when requested. Call backup_file before editing a reference file.\nCall git_checkpoint before editing the application source in app/, server/core/, or plugins/.'),
        });
      }
      case 'ping': return reply({});
      case 'tools/list': {
        let tools;
        try { tools = await getJSON('/api/tools'); }
        catch (err) { tools = [{ name: 'get_state', description: err.message, inputSchema: { type: 'object', properties: {} } }]; }
        return reply({ tools });
      }
      case 'tools/call': {
        try {
          const result = await callTool(params.name, params.arguments || {}, actor, client);
          const text = typeof result === 'string' ? result : JSON.stringify(result, null, 1);
          const start = params.name === 'get_state' ? await startLines(result) : '';
          return reply({ content: [...(start ? [{ type: 'text', text: start }] : []), { type: 'text', text }] });
        } catch (err) {
          return reply({ content: [{ type: 'text', text: t('Error: {error}', { error: err.message }) }], isError: true });
        }
      }
      case 'resources/list': return reply({ resources: [] });
      case 'prompts/list': return reply({ prompts: [] });
      default:
        if (id !== undefined) fail(-32601, 'Method not found: ' + method);
    }
  } catch (err) { fail(-32603, err.message); }
}

const running = new Set();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  for (const m of Array.isArray(msg) ? msg : [msg]) {
    const p = handle(m).finally(() => running.delete(p));
    running.add(p);
  }
});
rl.on('close', async () => { await Promise.allSettled([...running]); process.exit(0); });
