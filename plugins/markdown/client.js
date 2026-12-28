// Draws the value of the Markdown tag (EMBED_TAG.markdown), and Markdown or text files linked to nodes.
// - The node text itself does not change (editing, shortening, search, and export stay the same). A tag without a
// value draws the node text as Markdown below it. Uses the same kind of tags as the HTML viewer (plugins/html/) and
// diagrams (plugins/mermaid/)
// - render.js draws it by building each element, never reading it as HTML. Links are only http(s) and mailto
// - Width: tag EMBED_TAG.width (also changed by dragging the lower-right corner, 480px by default). Height: fits the
// contents, up to the tag EMBED_TAG.height (480px by default, scrolls beyond that)
// - Clicking the drawn area shows it large in the common dialog (openDialog). Clicking a link opens the link
import { renderMarkdown, MD_CSS } from './render.js';
import { openDialog } from '/app/dialog.js';
import { clipScroll } from '/app/clipscroll.js';
import { openLocalLink, openWebLink } from '/app/launch.js';
import { attachPreviewTip } from '/app/imageview.js';
import { cleanLink, isLocalLink, linkIsImage, linkIsMarkdown, linkName, oneLine } from '/shared/model.js';
import { EMBED_TAG } from '/shared/reserved.js';
import { textFor, localizedError } from '/shared/t.js';

const { t } = textFor(import.meta.url);

const KEY = EMBED_TAG.markdown, H_KEY = EMBED_TAG.height, W_DEF = 480, H_DEF = 480;
const MAX_BYTES = 1024 * 1024;

/** The browser reads web documents directly, with a limit on their size. */
async function fetchMarkdown(url, signal) {
  const timeout = AbortSignal.timeout(12000);
  let response;
  try {
    response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-cache' });
  } catch {
    throw localizedError(t('Could not fetch the URL. Use a URL that allows the browser to fetch its content.'));
  }
  if (!response.ok) throw localizedError(t('Could not load file (HTTP {value1})', { value1: (response.status) }));
  if (response.headers.get('content-type')?.includes('text/html')) throw localizedError(t('Enter a URL that returns Markdown text'));
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  const text = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); throw localizedError(t('Markdown file exceeds the 1 MB limit')); }
      text.push(decoder.decode(value, { stream: true }));
    }
  } finally { reader.releaseLock(); }
  text.push(decoder.decode());
  return text.join('');
}

export default function (api) {
  const { S, h, select, selectedNodes } = api;
  const revisions = new Map(); // Do not reuse the drawn result after a pinned file is reloaded
  const textLinks = new Map(); // Link to result of the check (null while checking)
  // Text to draw: the tag value, or the node text itself if the tag has no value (the original text stays above)
  const srcOf = (n) => { const v = n.meta?.attrs?.[KEY]; return typeof v === 'string' && v.trim() ? v : v === true ? n.text || '' : ''; };
  const maxHeightOf = (n) => { const v = Number(n.meta?.attrs?.[H_KEY]); return Number.isFinite(v) && v >= 60 ? Math.min(3000, v) : H_DEF; };
  const isTextCandidate = (n) => isLocalLink(n.link) && !linkIsImage(n.link) && !linkIsMarkdown(n.link);
  const linkKind = (n) => linkIsMarkdown(n.link) ? 'markdown' : isTextCandidate(n) && (n.linkPinned || textLinks.get(n.link)) ? 'text' : '';
  const kindName = (kind) => kind === 'markdown' ? 'Markdown' : t('Text');
  function classifyLinks() {
    if (!S.doc || S.docMapName !== S.ui.map) return;
    const targets = [];
    for (const { node: n } of S.index.values()) {
      if (!isTextCandidate(n) || n.linkPinned || textLinks.has(n.link)) continue;
      textLinks.set(n.link, null);
      targets.push({ id: n.id, link: n.link });
    }
    for (let i = 0; i < targets.length; i += 32) {
      const batch = targets.slice(i, i + 32);
      api.callTool('classify_links', { targets: batch }).then((ids) => {
        const matched = new Set(ids);
        for (const { id, link } of batch) textLinks.set(link, matched.has(id));
        if (matched.size) api.emit('doc');
      }).catch(() => { for (const { link } of batch) textLinks.delete(link); });
    }
  }
  const selectNode = (n) => { if (n.id && !(S.ui.selection || []).includes(n.id)) select([n.id]); };
  const readLinked = async (n, signal) => isLocalLink(n.link)
    ? (await api.callTool('read_link', { id: n.id, link: n.link })).text
    : fetchMarkdown(cleanLink(n.link), signal);
  async function copyLinked(n) {
    try { await api.copyText(await readLinked(n), t('File text')); }
    catch (err) { api.notify(t('Could not copy the text.') + (err.message || err), 'error'); }
  }
  function contents(text, kind = 'markdown') {
    if (kind === 'text' && text) return h('pre', { class: 'file-preview-text' }, text);
    return text.trim() ? renderMarkdown(h, text) : h('p', { class: 'muted' }, t('Nothing to display'));
  }
  const loadError = (err) => h('p', { class: 'muted' }, t('Could not load the content.') + (err.message || err));
  const openOriginal = (n) => {
    if (isLocalLink(n.link)) openLocalLink(n.link, { title: n.text });
    else openWebLink(n.link);
  };
  async function openLocalFile(n) {
    let previewable = !!linkKind(n);
    // If a link was just added and is still being checked, check it before showing the confirmation.
    if (!previewable && isTextCandidate(n) && textLinks.get(n.link) !== false) {
      const ids = await api.callTool('classify_links', { targets: [{ id: n.id, link: n.link }] }).catch(() => []);
      previewable = ids.includes(n.id);
    }
    return openLocalLink(n.link, { title: n.text, textActions: previewable ? {
      preview: () => openLinkedViewer(n, 'text'), copy: () => copyLinked(n),
    } : null });
  }

  const openTagViewer = (n) => openDialog({ cls: 'md-viewer', title: oneLine(n.text, 50) || 'Markdown', head: h('span', { class: 'muted small' }, t('Tag “Diagram/Markdown”')),
    content: h('div', { class: 'md-viewer-body' }, contents(srcOf(n))) });

  function openLinkedViewer(n, kind = linkKind(n)) {
    selectNode(n);
    const body = h('div', { class: 'md-viewer-body' });
    let source = '';
    const copy = h('button', { class: 'mini', disabled: true, onclick: () => api.copyText(source, t('File text')) }, t('Copy text'));
    const refresh = h('button', { class: 'mini', title: t('Reload the file'), onclick: () => load(true) }, t('↻ Reload'));
    const map = S.ui.map;
    async function load(refreshPinned = false) {
      refresh.disabled = true;
      copy.disabled = true;
      body.replaceChildren(h('p', { class: 'muted', role: 'status' }, t('Loading…')));
      try {
        source = await readLinked(n);
        body.replaceChildren(contents(source, kind));
        copy.disabled = false;
      }
      catch (err) { body.replaceChildren(loadError(err)); }
      finally { refresh.disabled = false; }
      const current = S.index.get(n.id)?.node;
      if (refreshPinned && S.ui.map === map && current?.linkPinned && current.link === n.link) {
        revisions.set(n.id, (revisions.get(n.id) || 0) + 1);
        api.emit('doc');
      }
    }
    const dlg = openDialog({ id: 'md-link-preview', cls: 'md-viewer', title: oneLine(n.text || linkName(n.link), 60) || kindName(kind),
      head: h('span', { class: 'h3-btns' }, copy, refresh, h('button', { class: 'mini', onclick: () => openOriginal(n), title: cleanLink(n.link) }, t('↗ Open source file'))),
      content: body });
    if (dlg) load();
  }

  function linkMark(n, ds) {
    const kind = linkKind(n);
    if (!kind) return null;
    const local = isLocalLink(n.link);
    const label = local ? t('Preview file') : t('Preview Markdown');
    const stop = (e) => e.stopPropagation();
    const mark = h('button', { type: 'button', class: 'mark nlink nfile md-link-mark',
      title: t('{value1}\nClick to {value2}{value3}\nPin this preview from the right panel', { value1: (cleanLink(n.link)), value2: (label), value3: (local ? '' : t(' · Ctrl+click to open the source file')) }),
      'aria-label': label, onpointerdown: stop, onmousedown: stop,
      onkeydown: (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault(); e.stopPropagation();
        if (!e.repeat) e.currentTarget.click();
      },
      onclick: (e) => {
        e.stopPropagation();
        if (local) openLocalFile(n);
        else if (e.ctrlKey || e.metaKey || e.shiftKey) openOriginal(n);
        else openLinkedViewer(n);
      } }, '📄');
    if (ds.imgHover) attachPreviewTip(mark, async () => [h('div', { class: 'md-link-tip' }, contents((await readLinked(n)).slice(0, 1200), kind))], t('Could not show the preview'));
    return mark;
  }

  const pinLabel = (kind, pinned) => kindName(kind) + (pinned ? t(' — unpin') : t(' — pin'));
  const togglePins = (nodes) => api.actions.toggleLinkPins(nodes);
  const linkItems = [ // Context menu items (shared by nodes and the Files view)
    { id: 'copy-link-body', label: t('Copy file text'), when: (n) => !!linkKind(n), run: copyLinked },
    ...['markdown', 'text'].map((kind) => ({ id: `preview-${kind}`, label: t('Preview {kind}', { kind: kindName(kind) }), when: (n) => linkKind(n) === kind, run: (n) => openLinkedViewer(n) })),
  ];
  api.service('markdownLink', {
    menuItems: (n) => linkItems.filter((x) => x.when(n)).map((x) => ({ label: x.label, run: () => x.run(n) })),
    kind: linkKind,
    mark: linkMark,
    openLocalFile,
    controls: (n) => {
      const kind = linkKind(n);
      if (!kind) return null;
      return h('span', { class: 'h3-btns' },
        h('button', { class: 'mini', 'data-key': 'md-link-view', onclick: () => openLinkedViewer(n) }, t('📄 Preview')),
        h('button', { class: 'mini', 'data-key': 'link-copy-body', onclick: () => copyLinked(n) }, t('Copy text')),
        h('button', { class: 'mini pin-btn' + (n.linkPinned ? ' on' : ''), 'data-key': 'md-link-pin', title: pinLabel(kind, n.linkPinned),
          onclick: () => togglePins([n]) }, '📌 ' + (n.linkPinned ? t('{value1} shown (unpin)', { value1: (kindName(kind)) }) : pinLabel(kind, false))));
    },
  });
  linkItems.forEach((x) => api.menuItem(x));
  for (const kind of ['markdown', 'text']) {
    const matches = (n) => linkKind(n) === kind;
    for (const pinned of [false, true]) api.menuItem({ id: `${pinned ? 'unpin' : 'pin'}-${kind}`, label: pinLabel(kind, pinned),
      when: (n) => matches(n) && !!n.linkPinned === pinned, run: () => togglePins(selectedNodes().filter(matches)) });
    api.barItem({ id: `pin-${kind}-links`, where: 'multi', render: () => {
      const nodes = selectedNodes().filter(matches);
      return nodes.length ? h('button', { 'data-key': `pin-${kind}-links`, onclick: () => togglePins(nodes) }, t('📌 {label} ({count})', { label: pinLabel(kind, nodes.every((n) => n.linkPinned)), count: nodes.length })) : null;
    } });
  }

  function registerDrawing(id, match, key, read, openViewer, kind) {
    api.embed({
      // Wrap at the current width while the corner is dragged. Dragging diagonally also changes the maximum height
      // (EMBED_TAG.height).
      id, resizable: true, reflow: true, heightTag: H_KEY, match,
      key: (n) => JSON.stringify([n.id, key(n), maxHeightOf(n)]),
      size: (n, { width } = {}) => ({ w: width || W_DEF, h: 120 }), // The height is measured and adjusted after drawing
      render: async (n, box, { width, signal }) => {
        let content;
        try { content = contents(await read(n, signal), kind); } catch (err) { content = loadError(err); }
        if (signal.aborted) return;
        const view = h('div', {
          class: 'md-embed', 'data-reflow': '1', style: { width: (width || W_DEF) + 'px', maxHeight: maxHeightOf(n) + 'px' },
          title: t('Click to enlarge. Scroll vertically, or Shift+scroll horizontally. Drag the lower-right corner to resize.'),
          onpointerdown: (e) => { if (e.target.closest('a')) e.stopPropagation(); }, // Pressing a link must not start dragging the node
          onclick: (e) => {
            e.stopPropagation();
            if (e.target.closest('a')) return; // Links simply open
            selectNode(n);
            openViewer(n);
          },
        }, content);
        clipScroll(view, { verticalOutside: true });
        box.append(view);
      },
    });
  }
  registerDrawing('markdown', (n) => srcOf(n).trim() !== '', srcOf, srcOf, openTagViewer);
  for (const kind of ['markdown', 'text']) registerDrawing(`linked-${kind}`, (n) => n.linkPinned && api.displaySettings().links !== false && linkKind(n) === kind,
    (n) => [n.link, revisions.get(n.id) || 0], readLinked, openLinkedViewer, kind);
  api.on('doc', classifyLinks);
  classifyLinks();

  // Tags of the plugin, shown in the plugin tag section and suggestions of the tag window
  api.tagDef([
    { key: KEY, type: 'longtext', flagOk: true, desc: t('Apply without a value to render the node text as Markdown. To show different text, enter Markdown as the value.') },
    { key: H_KEY, type: 'number', desc: t('Maximum Markdown height in pixels (default 480). Scroll for more.') },
    { key: EMBED_TAG.width, type: 'number', desc: t('Markdown width in pixels (default 480). Drag the lower-right corner to resize.') },
  ]);
  // Edit the Markdown tag in a long text field. As with ordinary tags, display rules decide whether its chip is shown
  // (T2)
  api.longText({ id: 'markdown-text', match: (k) => k === KEY });

  document.getElementById('markdown-style')?.remove();
  document.head.append(h('style', { id: 'markdown-style' }, MD_CSS + `
.md-embed { white-space: normal; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); cursor: zoom-in; box-sizing: border-box; }
/* Keep the scroll mark outside the frame visible. clipScroll keeps the text inside. */
.node .nembed:has(.md-embed) { overflow: visible; }
/* No nested scroll areas: tables and code scroll sideways with the frame. */
.md-embed .md .md-table, .md-embed .md pre.md-code { overflow: visible; }
.md-embed a { cursor: pointer; }
.node button.md-link-mark { border: 0; background: transparent; line-height: inherit; }
.img-tip .md-link-tip { width: min(280px, 75vw); max-height: 160px; overflow: hidden; }
.win-dialog.md-viewer { width: min(900px, 92vw); }
.md-viewer .h3-btns { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; }
.md-viewer-body { overflow: auto; min-height: 0; flex: 1; }
.md-viewer-body .md { font-size: 14px; }
.file-preview-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; font: 12.5px/1.55 Consolas, 'BIZ UDGothic', monospace; }
.md-viewer-body .file-preview-text { user-select: text; }`));
  api.onDispose(() => document.getElementById('markdown-style')?.remove());
}
