// HTML viewer: runs the HTML in EMBED_TAG.html of a node inside an isolated frame (an iframe of another origin that
// cannot reach the app).
// - Write the HTML directly in the tag (long text), or the path of a file in maps/<map name>.data/, such as
// html/progress.html. If the tag is defined with the file type, the extension does not matter.
// Choose, create, and edit such files on the files tab or in the value field (plugins/files/).
// - Size: EMBED_TAG.width (also by dragging the lower-right corner) and EMBED_TAG.height, in px (320 by default).
// - window.mindmap inside the HTML:
// mindmap.data: data of this node and its descendants { id, text, note, link, attrs, calc, children: [...] } (calc =
// results of formulas)
// mindmap.onData(fn): calls fn(data) with new data whenever the map changes. The HTML then stays loaded. Without it,
// the HTML is loaded again.
// mindmap.call(tool, args): changes the map, only while the user is working in the frame, with set_meta, update_node,
// add_node, or comment_node,
// and only on this node and its descendants. It counts as a user action and can be undone. Returns a Promise.
// mindmap.select(ID): selects the node and centers it on the map
// mindmap.theme: screen colors { bg, panel, text, muted, line, accent }. CSS can also use var(--text) and others.
// - Network access and external files, such as libraries from a CDN, are blocked by the Content-Security-Policy.
// Images must be data: URLs.
import { walk, isFormulaValue } from '/shared/model.js';
import { EMBED_TAG } from '/shared/reserved.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

const KEY = EMBED_TAG.html, H_KEY = EMBED_TAG.height, H_DEF = 320, W_DEF = 600;
const WRITE_TOOLS = new Set(['set_meta', 'update_node', 'add_node', 'comment_node']);
const MAX_NODES = 3000;

export default function (api) {
  const { S, h, act, select, emit, calcMap, notify } = api;
  const attrs = (n) => n.meta?.attrs || {};
  const srcOf = (n) => { const v = attrs(n)[KEY]; return typeof v === 'string' ? v : ''; };
  /**
   * Path in the map's data folder: a value that is only a file name ending in .html or .htm, or any value if the tag is
   * defined with the file type.
   */
  const isPath = (src) => S.doc?.schema?.attrs?.[KEY]?.type === 'file' || /^[^<>\r\n]+\.html?$/i.test(src.trim());
  const fileName = (src) => (src.trim() && isPath(src) ? src.trim() : null);
  const heightOf = (n) => { const v = Number(attrs(n)[H_KEY]); return Number.isFinite(v) && v >= 60 ? Math.min(3000, v) : H_DEF; };

  /** Data of the node and its descendants, as passed to the HTML. */
  function dataOf(n) {
    const calc = calcMap();
    let count = 0;
    const rec = (x) => {
      if (++count > MAX_NODES) return null;
      const a = { ...attrs(x) };
      const c = calc.get(x.id) || x.meta?.calc;
      const out = { id: x.id, text: x.text, ...(x.note ? { note: x.note } : {}), ...(x.link ? { link: x.link } : {}), attrs: a, ...(c ? { calc: c } : {}), children: [] };
      for (const ch of x.children || []) { const r = rec(ch); if (r) out.children.push(r); }
      return out;
    };
    return rec(n);
  }
  const inSubtree = (rootId, id) => { const r = S.index.get(rootId)?.node; if (!r || !id) return false; let hit = false; walk(r, (x) => { if (x.id === id) { hit = true; return false; } }); return hit; };

  /** Build the contents of the frame, starting with window.mindmap and the policy that blocks network access. */
  const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
  function themeVars() {
    const cs = getComputedStyle(document.documentElement), v = (k, d) => cs.getPropertyValue(k).trim() || d;
    return { bg: v('--bg', '#fff'), panel: v('--panel', '#fff'), text: v('--text', '#222'), muted: v('--muted', '#888'), line: v('--line', '#ccc'), accent: v('--accent', '#2563eb') };
  }
  function buildDoc(userHtml, token, data) {
    const th = themeVars();
    const head = `<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; base-uri 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:">
<style>:root{--bg:${th.bg};--panel:${th.panel};--text:${th.text};--muted:${th.muted};--line:${th.line};--accent:${th.accent};color-scheme:${S.ui.display?.theme === 'dark' ? 'dark' : 'light'}}
html,body{margin:0}body{padding:8px;font:13px "Yu Gothic UI","Meiryo UI",sans-serif;color:var(--text);background:transparent}</style>
<script>(function(){var T=${json(token)},hs=[],seq=0,pend={};
window.mindmap={data:${json(data)},theme:${json(th)},
onData:function(f){hs.push(f);parent.postMessage({mm:T,type:'live'},'*');},
call:function(tool,args){return new Promise(function(res,rej){var id=++seq;pend[id]={res:res,rej:rej};parent.postMessage({mm:T,type:'call',id:id,tool:tool,args:args||{}},'*');});},
select:function(id){parent.postMessage({mm:T,type:'select',id:id},'*');}};
addEventListener('message',function(e){var m=e.data;if(!m||m.mm!==T)return;
if(m.type==='data'){window.mindmap.data=m.data;hs.forEach(function(f){try{f(m.data);}catch(err){console.error(err);}});}
else if(m.type==='result'){var p=pend[m.id];if(p){delete pend[m.id];if(m.error)p.rej(new Error(m.error));else p.res(m.result);}}});
addEventListener('error',function(e){parent.postMessage({mm:T,type:'error',message:String(e.message||e)},'*');});
})();</script>`;
    // Always first: looking for <head> in the HTML could find one inside a comment, and the policy would not apply. The
    // browser merges <html>, <head>, and <body> of the HTML that follows.
    return '<!doctype html>' + head + userHtml;
  }

  // Active frames: token to { id: node ID, frame, live, sig, file, mtime, src, calls: [time…] }
  const frames = new Map();
  const tokenOf = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  async function sourceHtml(n) {
    const src = srcOf(n), file = fileName(src);
    if (!file) return { html: src };
    const r = await api.callTool('read_html', { file });
    return { html: r.html, file, mtime: r.mtime };
  }
  function load(f, n, html) {
    const data = dataOf(n);
    f.sig = JSON.stringify(data); f.live = false;
    f.frame.srcdoc = buildDoc(html, f.token, data);
    f.html = html;
  }

  // Messages from frames: subscribing to data, changing the map, selecting a node, and errors
  const onMessage = async (e) => {
    const m = e.data;
    if (!m || typeof m.mm !== 'string') return;
    const f = frames.get(m.mm);
    if (!f || e.source !== f.frame.contentWindow) return;
    const reply = (r) => f.frame.contentWindow?.postMessage({ mm: f.token, type: 'result', id: m.id, ...r }, '*');
    if (m.type === 'live') { // Subscribed to data: send the current data, since a reloaded frame may have old data
      f.live = true;
      const n = S.index.get(f.id)?.node;
      if (n) { const data = dataOf(n); f.sig = JSON.stringify(data); f.frame.contentWindow?.postMessage({ mm: f.token, type: 'data', data }, '*'); }
      return;
    }
    if (m.type === 'error') { console.warn(localized('HTML viewer ({value1}): {value2}', { value1: (S.index.get(f.id)?.node.text || f.id), value2: (m.message) })); return; }
    if (m.type === 'select') { if (S.index.has(m.id)) { select([m.id]); emit('cmd', { name: 'focus', id: m.id }); } return; }
    if (m.type !== 'call') return;
    try {
      // Allow changes only while the user is working in the frame (it has focus), with the listed tools, on this node
      // and its descendants, and up to 30 times in 10 seconds
      if (document.activeElement !== f.frame) throw new Error(localized('The map can change only after you interact with this frame'));
      if (!WRITE_TOOLS.has(m.tool)) throw new Error(localized('The HTML viewer cannot use {value1}. Allowed: {value2}', { value1: (m.tool), value2: ([...WRITE_TOOLS].join(' / ')) }));
      const a = { ...(m.args || {}) };
      delete a.map; // Only the open map
      const ids = m.tool === 'add_node' ? [a.parentId || f.id] : [...(a.ids || []), ...(a.id ? [a.id] : [])];
      if (m.tool === 'add_node') a.parentId = ids[0];
      if (!ids.length || !ids.every((id) => inSubtree(f.id, id))) throw new Error(localized('Changes apply only to this diagram node and its descendants'));
      // A pinned link loads by itself, which could send the data of the map to another site
      const unpin = (x) => { delete x.linkPinned; for (const c of Array.isArray(x.children) ? x.children : []) if (c && typeof c === 'object') unpin(c); };
      unpin(a);
      if (m.tool === 'update_node' && a.link !== undefined) a.linkPinned = false;
      const now = Date.now();
      f.calls = (f.calls || []).filter((t) => now - t < 10000);
      if (f.calls.length >= 30) throw new Error(localized('Too many changes (up to 30 per 10 seconds)'));
      f.calls.push(now);
      const r = await act(m.tool, a);
      if (r === null) throw new Error(localized('Could not apply the change'));
      reply({ result: r });
    } catch (err) { reply({ error: err.message }); }
  };
  addEventListener('message', onMessage);
  api.onDispose(() => removeEventListener('message', onMessage));

  // When the map changes, send new data to the frames affected, or reload HTML without onData. Forget removed frames.
  api.on('doc', () => {
    for (const [t, f] of frames) {
      if (!f.frame.isConnected) { frames.delete(t); continue; }
      const n = S.index.get(f.id)?.node;
      if (!n) continue;
      const data = dataOf(n), sig = JSON.stringify(data);
      if (sig === f.sig) continue;
      f.sig = sig;
      if (f.live) f.frame.contentWindow?.postMessage({ mm: f.token, type: 'data', data }, '*');
      else f.frame.srcdoc = buildDoc(f.html, f.token, data);
    }
  });
  // Reload HTML files that changed. Check the modification time of visible frames every 4 seconds.
  const timer = setInterval(async () => {
    const list = [...frames.values()].filter((f) => f.file && f.frame.isConnected);
    if (!list.length) return;
    let times;
    try { times = await api.callTool('html_mtime', { files: [...new Set(list.map((f) => f.file))] }); } catch { return; }
    for (const f of list) {
      if (times[f.file] && times[f.file] !== f.mtime) {
        const n = S.index.get(f.id)?.node;
        if (!n) continue;
        try { const r = await api.callTool('read_html', { file: f.file }); f.mtime = r.mtime; load(f, n, r.html); } catch { /* Try again next time */ }
      }
    }
  }, 4000);
  api.onDispose(() => clearInterval(timer));

  // Frame inside the node (map). Width from EMBED_TAG.width (drag the lower-right corner), height from
  // EMBED_TAG.height.
  api.embed({
    id: 'html', resizable: true,
    match: (n) => srcOf(n).trim() !== '',
    key: (n) => (fileName(srcOf(n)) ? 'file:' : 'html:') + srcOf(n) + '|' + heightOf(n) + '|' + (S.ui.display?.theme || ''),
    size: (n, { width } = {}) => ({ w: width || W_DEF, h: heightOf(n) }),
    render: async (n, box, { signal, width }) => {
      let src;
      try { src = await sourceHtml(n); } catch (err) { box.append(h('div', { class: 'mmd-msg' }, localized('Could not read HTML: ') + err.message)); return; }
      if (signal.aborted) return;
      const frame = h('iframe', { class: 'html-frame', sandbox: 'allow-scripts allow-forms allow-modals', referrerpolicy: 'no-referrer', title: localized('HTML for {name}', { name: n.text }),
        style: { width: (width || W_DEF) + 'px', height: heightOf(n) + 'px' } });
      const f = { token: tokenOf(), id: n.id, frame, file: src.file || null, mtime: src.mtime || null };
      frames.set(f.token, f);
      box.append(frame);
      load(f, n, src.html);
    },
  });

  // Plugin tags, listed in the tag window and suggested while typing
  api.tagDef([
    { key: KEY, type: 'longtext', desc: localized('HTML to display in this node. Enter HTML directly, or the path of a map file such as html/progress.html.') },
    { key: H_KEY, type: 'number', desc: localized('Height of the HTML or Markdown frame in pixels') },
    { key: EMBED_TAG.width, type: 'number', desc: localized('Frame width in pixels. Drag the lower-right corner to resize.') },
  ]);
  // Edit the HTML tag as long text. Display rules decide whether its chip is shown, as for other tags (rule T2).
  api.longText({ id: 'html-text', match: (k) => k === KEY && S.doc?.schema?.attrs?.[KEY]?.type !== 'file' }); // With the file type, the field chooses a file instead

  document.getElementById('html-style')?.remove();
  document.head.append(h('style', { id: 'html-style' }, `.html-frame { display: block; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); max-width: 100%; }`));
  api.onDispose(() => document.getElementById('html-style')?.remove());
}
