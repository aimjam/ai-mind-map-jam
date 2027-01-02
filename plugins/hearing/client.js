// AI Hearing (screen part): an AI in the AI panel asks the user with choices in a window, and applies the result.
// Here are only the entries (button above a node, context menu) and the styles. window.js has the window, server.js the
// conversation, and logic.js what the AI receives.
import { createHearing } from './window.js';
import { icon } from '/app/icons.js';
import { MD_CSS } from '/plugins/markdown/render.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

// Only what the shared classes of app/style.css do not have
const STYLE = MD_CSS + `
.hr-dialog .nm-body { gap: 14px; } .hr-dialog .nm-body > :empty { display: none; }
.hr-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-bottom: 8px; font-size: 12.5px; overflow-wrap: anywhere; }
.hr-crumb { font-size: 11.5px; }
.hr-badge { padding: 1px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-strong); font-size: 11px; }
.hr-warn { color: var(--danger-text); font-size: 12px; white-space: pre-wrap; }
.hr-card { flex: none; padding: 10px 14px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg-soft); }
.hr-label { margin-bottom: 4px; font-size: 11.5px; font-weight: 700; color: var(--accent-strong); }
.hr-card .md { font-size: 13.5px; line-height: 1.7; } .hr-card .md :is(h1, h2, h3) { margin: 1em 0 .3em; font-size: 1.08em; } .hr-card .md > :first-child { margin-top: 0; } .hr-card .md li { margin: .25em 0; } .hr-card .md code { background: var(--panel); }
.hr-card + .hr-ask, .hr-ask + .hr-field { padding-top: 12px; border-top: 1px solid var(--line); } .hr-ask { gap: 6px; } .hr-ask > .hr-label { margin: 0; }
.hr-final { flex: none; padding: 8px 14px; border: 1px solid var(--accent); border-radius: 8px; background: var(--accent-bg); font-size: 12.5px; line-height: 1.6; } .hr-final b { font-size: 14px; }
.hr-question { font-size: 14px; font-weight: 700; line-height: 1.45; overflow-wrap: anywhere; }
.hr-opt { overflow-wrap: anywhere; } .hr-opt:hover { border-color: var(--accent); } .hr-opt:has(input:checked) { border-color: var(--accent); background: var(--accent-bg); } .hr-opt > span { min-width: 0; } .hr-opt > input { flex: none; }
.hr-past { display: flex; flex-direction: column; margin: 6px 0; padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); max-height: 180px; overflow: auto; font-size: 12px; overflow-wrap: anywhere; white-space: pre-wrap; }
.hr-copy { margin-left: 8px; }
.hr-field textarea { box-sizing: border-box; font-size: 12.5px; line-height: 1.5; }
.hr-dialog summary { cursor: pointer; font-size: 12px; } .hr-dialog > .nm-sec:not(:empty) { margin-bottom: 8px; } .hr-dialog .rc-pick > .rc-name { flex-basis: 5em; } .hr-dialog .nm-sec { flex: none; } .hr-dialog .nm-foot { gap: 6px; flex-wrap: wrap; }
`;

export default function (api) {
  document.getElementById('hearing-style')?.remove();
  document.head.append(api.h('style', { id: 'hearing-style' }, STYLE));
  const hearing = createHearing(api);
  api.nodeButton({ id: 'hearing', label: icon('hearing'), title: t('Start AI Hearing on this node'), name: [icon('hearing'), ' ', t('AI Hearing')], setting: 'btnHearing', run: (_anchor, node) => hearing.start(node.id) });
  api.menuItem({ id: 'hearing', label: t('AI Hearing…'), when: (node) => !api.S.deepIds.has(node.id), run: (node) => hearing.start(node.id) });
  api.on('events', hearing.onEvent);
  hearing.restore();
  return () => { hearing.close(); document.getElementById('hearing-style')?.remove(); };
}
