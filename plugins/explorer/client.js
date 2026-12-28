// Files view: shows the files related to the map (references, links on nodes, internal files), including those in
// subfolders, without opening folders.
// - The list comes from scan_files in server.js. This file only sorts, filters, and selects. File actions use the
// existing shared ones:
// opening and menus = openLinkFile / linkMenuItems in app/actions.js (same as links on nodes), columns =
// app/filelist.js,
// Filter tab on the left = filterTarget (dates apply to the file's modification time, other conditions use
// matchedBranches in app/core.js), viewing contents = service('markdownLink'), asking AI = service('comments'), editing
// internal files = service('files'), roles and descriptions = the References tab on the left
// - Matches missing from the list (beyond the row limit or in closed folders) are counted, located, and can be stepped
// through (goHit). Stepping through matches shares stepMatch in app/actions.js
// - Display settings and the selected file are in the screen state ui.fileView (AI can see them with get_state)
import { choices, pickRow } from '/app/choices.js';
import { fileCells, fileHead, sortFiles, extOf, markWords } from '/app/filelist.js';
import { openFileDialog } from '/app/filedialog.js';
import { openNodePicker } from '/app/nodepick.js';
import { linkIcon } from '/app/launch.js';
import { service, matchedBranches, filterStats, filterLabel, clearAllFilters, filterModeOf, filterModeSwitch, hlOf, highlightSwitch, HL_COLOR } from '/app/core.js';
import { linkName, oneLine, matchFilter, isEmptyFilter } from '/shared/model.js';
import { splitDates, ymd } from '/shared/recall.js';
import { textFor } from '/shared/t.js';

const { t, tn } = textFor(import.meta.url);

const DEFAULTS = { flat: false, per: 5, depth: 2, ext: '', rel: '', q: '', sort: { key: 'mtime', dir: -1 }, sel: null };
const NOTE = t('Filters the files. “When” applies to the file’s modification time. Other conditions apply to linked nodes, including the branches below matching nodes');
// What the display options in the Filter tab (shared with nodes) mean for files
const MODES = { only: t('List only matching files, without folder rows'), hide: t('Show matching files and the folders that contain them'), kids: t('Also show, dimmed, the other files in the same folders as matching files'),
  dim: t('Show all files and dim those that do not match'), mark: t('Show all files as usual (use Highlight to make matching files stand out)') };
const PAGE = 400; // Number of rows listed at once (a button adds more)

export default function (api) {
  const { S, h, act, setUI, notify, actions } = api;
  const conf = () => ({ ...DEFAULTS, ...(S.ui.fileView || {}) });
  const set = (patch) => { page = PAGE; setUI({ fileView: { ...conf(), ...patch } }); list.scrollTop = 0; api.emit('filter-count'); };
  const nodeOf = (id) => S.index.get(id)?.node;
  const nameOf = (id) => oneLine(nodeOf(id)?.text || '', 24) || t('(no text)');

  let roots = [], files = [], dataMap = null, dataSig = '', dataText = '', busy = null, pressed = 0, later = null;
  let every = [], rows = [], page = PAGE, picking = false, lastParent = null;
  const opened = new Map(), full = new Set(); // Folders opened or closed by the user → whether open; folders whose row limit is lifted
  let peek = null; // Place opened only for now while stepping through hidden matches { link, deep: whether to open the closed folder all the way down }
  let showAll = null; // The opened map before showing all hidden matches (to restore it)
  let seq = [], places = [], cond = ''; // Order of matching files, order of hidden places (both { item, i: row in every, place }), and the conditions of the previous drawing

  /**
   * Whether a row was just pressed. Replacing rows at that moment would break a double-click or hit the wrong row, so
   * redraws from outside wait
   */
  const justPressed = () => Date.now() - pressed < 600;

  // ---------- Loading ----------
  /** Whether the sources of links (links and references) changed */
  const sigNow = () => JSON.stringify([S.doc.refs || [], [...S.index.values()].filter((x) => x.node.link).map((x) => [x.node.id, x.node.link])]);
  /**
   * Load the list. If nothing is shown yet, show the previous list at once, then read again in the background (redraws
   * only if changed)
   */
  async function load(refresh) {
    const map = S.ui.map;
    if (busy === map) return;
    busy = map;
    drawBusy();
    if (dataMap !== map) draw();
    const read = async (args) => {
      const sig = sigNow(), r = await api.callTool('scan_files', { limit: 0, ...args }), text = JSON.stringify(r.roots);
      while (justPressed()) await new Promise((ok) => { setTimeout(ok, 100); });
      if (map !== S.ui.map) return true;
      if (dataMap !== map || text !== dataText) { put(r); dataMap = map; dataText = text; draw(); api.emit('filter-count'); }
      dataSig = sig;
      return !r.cached;
    };
    try {
      if (dataMap === map || !await read({ quick: true })) await read({ refresh });
    } catch (err) {
      notify(t('Could not read the file list: {message}', { message: err.message }), 'error');
      if (map === S.ui.map && dataMap !== map) { roots = []; files = []; dataMap = map; dataText = ''; dataSig = sigNow(); draw(); }
    } finally { if (busy === map) busy = null; drawBusy(); }
  }
  /** Convert the result of scan_files to the form used on the screen */
  function put(r) {
    const sep = r.roots.some((x) => x.path.includes('\\')) ? '\\' : '/';
    // Give files and folders the shape { text, link } (same as links on nodes) so they can be passed to shared actions
    // as is
    const item = (root, rel, x, kind) => { const p = [root.path.replace(/[\\/]$/, ''), ...rel.split('/')].filter(Boolean).join(sep); return { nodes: [], ...x, kind, root, rel, name: rel ? linkName(p) : root.title, id: '', link: p, text: linkName(p) }; };
    roots = r.roots.map((x) => ({ ...x, item: item(x, '', { nodes: x.nodes || [], refId: x.refId, role: x.role }, 'folder') }));
    roots.forEach((x) => { x.dir = (rel) => (rel ? item(x, rel, x.folders[rel], 'folder') : x.item); });
    // around: nodes linked to the folders that contain the file (if such a node matches the Filter tab, the files
    // inside are shown too)
    files = roots.flatMap((x) => {
      const dirs = [['', x], ...Object.entries(x.folders).map(([d, v]) => [d + '/', v])].filter(([, v]) => v.nodes?.length);
      return x.files.map((f) => ({ ...item(x, f.file, f, 'file'), around: dirs.filter(([d]) => f.file.startsWith(d)).flatMap(([, v]) => v.nodes) }));
    });
  }

  // ---------- Filtering and order ----------
  const RELS = [['', (count) => t('All {count}', { count }), () => true], ['node', (count) => t('🔗 With nodes {count}', { count }), (f) => f.nodes.length > 0], ['ref', (count) => t('References {count}', { count }), (f) => !!f.refId], ['missing', (count) => t('⚠ Not found {count}', { count }), (f) => !!f.missing]];
  /**
   * Files that match the Filter tab: dates apply to the modification time, other conditions to linked nodes (including
   * the branches below matching nodes)
   */
  function inFilter() {
    const all = dataMap === S.ui.map ? files : [], f = S.ui.filter;
    const { dates, rest } = splitDates(f, nodeOf(f?.near?.id)), ids = matchedBranches({ ...rest, limit: null });
    return all.filter((x) => matchFilter({ meta: { system: { updatedAt: x.mtime, createdAt: x.mtime } } }, dates, S.doc) && (!ids || [...x.nodes, ...x.around].some((id) => ids.has(id))));
  }
  /** Maximum number from the Filter tab (from the top of the list order) */
  const top = (list, c) => { const n = Number(S.ui.filter?.limit) || 0; return n && list.length > n ? sortFiles(list, c.sort).slice(0, n) : list; };
  const wordsOf = (c) => c.q.toLowerCase().split(/\s+/).filter(Boolean);
  /**
   * Files in list that match the conditions of this view. The condition in skip (ext or rel) is ignored when counting,
   * to show how many files a button would leave
   */
  function matched(list, c, skip = '') {
    const words = wordsOf(c), rel = RELS.find((x) => x[0] === c.rel) || RELS[0];
    return list.filter((f) => (skip === 'ext' || !c.ext || extOf(f.name) === c.ext) && (skip === 'rel' || rel[2](f)) && words.every((w) => `${f.root.title}/${f.rel}`.toLowerCase().includes(w)));
  }
  /**
   * Order by folder. Files in closed folders and beyond the limit are not listed (matching ones go into hidden of that
   * row). hits: matching files (null if there is no condition). Matching files are chosen first, and the folders that
   * contain them are kept open
   */
  function* treeRows(list, hits, c) {
    const isHit = (f) => !hits || hits.has(f);
    for (const root of roots) {
      const make = (rel) => ({ item: { ...root.dir(rel), mtime: '' }, files: [], subs: [], count: 0, hits: 0 }), dirs = new Map([['', make('')]]);
      const dirAt = (rel) => { if (!dirs.has(rel)) { dirs.set(rel, make(rel)); dirAt(parentOf(rel)).subs.push(dirs.get(rel).item); } return dirs.get(rel); };
      for (const f of list) {
        if (f.root !== root) continue;
        let d = parentOf(f.rel);
        dirAt(d).files.push(f);
        for (;;) { const x = dirs.get(d); x.count++; if (isHit(f)) x.hits++; if ((f.mtime || '') > x.item.mtime) x.item.mtime = f.mtime; if (!d) break; d = parentOf(d); } // A folder's time is that of the newest file inside
      }
      if (hits && !dirs.get('').count) continue;
      const inside = (d) => [...sortFiles(d.files.filter(isHit), c.sort), ...sortFiles(d.subs, c.sort).flatMap((x) => inside(dirs.get(x.rel)))];
      yield* (function* visit(rel, depth, within) {
        const d = dirs.get(rel), dir = d.item, here = !!hits && peek?.link === dir.link, deep = within || (here && peek.deep);
        const open = (deep && d.hits > 0) || (opened.get(dir.link) ?? (hits ? d.hits > 0 : depth < c.depth));
        yield { item: dir, depth, open, deep, hits: d.hits, count: d.count, now: here && peek.deep, hidden: hits && !open && d.hits ? inside(d) : null };
        if (!open) return;
        const own = sortFiles(d.files, c.sort), mine = hits ? own.filter(isHit) : [], few = c.per && !full.has(dir.link) ? c.per : Infinity, max = here || deep || showAll ? Math.max(few, mine.length) : few;
        const late = new Set(deep ? mine : here ? mine.slice(few) : []); // Visible only for now while stepping
        const show = own.length > max ? new Set([...own.filter(isHit), ...own.filter((f) => !isHit(f))].slice(0, max)) : null;
        for (const f of own) if (!show || show.has(f)) yield { item: f, depth: depth + 1, late: late.has(f), now: here && !deep && f === mine[few] };
        if (show) yield { more: dir, depth: depth + 1, count: own.length - max, hidden: mine.length > max ? mine.slice(max) : null };
        for (const sub of sortFiles(d.subs, c.sort)) yield* visit(sub.rel, depth + 1, deep);
      })('', 0, false);
    }
  }
  const parentOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

  // ---------- File actions (shared by the buttons at the bottom and the context menu) ----------
  function goNode(id) { setUI({ view: 'map' }, { type: 'view', view: 'map' }); api.select([id]); api.emit('cmd', { name: 'focus', id }); }
  /**
   * What a comment is attached to: the reference itself → a file in a reference or linked folder → the node with the
   * link
   */
  function commentTargetOf(x) {
    if (x.refId) return { kind: 'ref', id: x.refId };
    const base = x.root.refId ? { kind: 'ref', id: x.root.refId } : x.root.nodes?.[0] ? { kind: 'node', id: x.root.nodes[0] } : null;
    if (base) return { kind: 'file', base, name: x.rel || x.link };
    return x.nodes[0] ? { kind: 'file', base: { kind: 'node', id: x.nodes[0] }, name: x.link } : null;
  }
  function askAI(x) {
    const target = commentTargetOf(x), svc = service('comments');
    if (!svc) notify(t('The AI comments extension is off (turn it on under Extensions on the Display tab)'), 'warn');
    else if (!target) notify(t('This file has no linked node or reference, so it cannot have comments'), 'warn');
    else svc.open(foot, target);
  }
  /**
   * Create a node with a link. The destination is chosen from the map tree in a window (at first, the node selected on
   * the map or the previous destination)
   */
  async function addNode(x) {
    const map = S.ui.map, row = (k, ...v) => h('div', { class: 'lc-row' }, h('span', { class: 'lc-k' }, k), ...v);
    const parentId = await openNodePicker({
      title: t('Add as node'), note: t('Adds a node with a link to this file under the chosen node'), label: t('Add under:'), ok: t('Add'),
      value: [(S.ui.selection || [])[0], lastParent].find(nodeOf) || null, hint: (n) => (n.children.length ? tn('(at the end of its {count} children)', n.children.length) : t('(as its first child)')),
      info: h('div', {}, row(t('New node'), h('b', {}, `${iconOf(x)} ${x.text}`)), row(t('Link'), h('code', { class: 'lc-path' }, x.link)),
        x.nodes.length ? row(t('Already linked to'), h('span', {}, x.nodes.map(nameOf).join(' / '))) : null) });
    if (!parentId || S.ui.map !== map) return;
    lastParent = parentId;
    if (await act('add_node', { map, parentId, text: x.text, link: x.link })) notify(t('Added under “{name}” (Ctrl+Z to undo)', { name: nameOf(parentId) }), 'success');
  }
  /** Point a missing link or reference to another file (together with linked nodes, undone in one step) */
  async function relink(x, to) {
    const link = to || (await openFileDialog({ title: t('Choose a replacement for “{name}”', { name: x.name }), start: x.root.partial ? null : x.root.path, ok: t('Relink') }))?.[0]?.path;
    if (!link) return;
    const ops = x.nodes.filter((id) => nodeOf(id)?.link).map((id) => ({ tool: 'update_node', args: { id, link } }));
    if (x.refId) ops.push({ tool: 'update_ref', args: { id: x.refId, path: link } });
    if (await act('batch', { ops })) notify(t('Relinked (Ctrl+Z to undo)'), 'success');
  }
  function actionsOf(x) {
    const same = x.missing ? files.filter((f) => !f.missing && f.name === x.name).slice(0, 3) : [];
    const editor = x.internal && !x.missing ? service('files') : null;
    return [
      ...(x.missing && !x.internal ? [...same.map((f) => ({ label: t('→ Relink to {path}', { path: f.rel }), run: () => relink(x, f.link) })), { label: t('Relink…'), run: () => relink(x) }] : []),
      ...actions.linkMenuItems(x),
      ...(x.kind === 'file' && !x.missing ? service('markdownLink')?.menuItems(x) || [] : []),
      editor?.isText(x.rel) ? { label: t('Edit…'), run: () => editor.edit(x.rel, { onSaved: () => load(true) }) } : null,
      { label: t('💬 Ask AI…'), run: () => askAI(x) },
      { label: t('＋ Add as node…'), run: () => addNode(x) },
      x.refId ? { label: t('Show in the References tab'), run: () => setUI({ leftOpen: true, leftTab: 'refs' }) } : null,
      ...x.nodes.slice(0, 5).map((id) => ({ label: t('🔗 Go to “{name}”', { name: nameOf(id) }), run: () => goNode(id) })),
    ].filter(Boolean);
  }

  // ---------- Screen ----------
  // The search field is never replaced (removing it from the screen would drop the focus while typing). Only the
  // buttons around it (tools) are rebuilt
  const search = h('input', { type: 'search', class: 'fx-search', placeholder: t('Search file and folder names'), title: t('Separate words with spaces to find files that contain all of them (press / to come here)'), oninput: () => { clearTimeout(typing); typing = setTimeout(() => set({ q: search.value }), 150); } });
  let typing = null;
  const tools = h('span', { class: 'fx-tools' }), bar = h('div', { class: 'fx-bar' }, search, tools), head = h('div', { class: 'fd-row fd-head' }), list = h('div', { class: 'fx-list' }), foot = h('div', { class: 'fx-foot' });
  const reload = h('button', { class: 'mini fx-reload', title: t('Read the folders again (opening this view also reads them again in the background while the list stays visible)'), onclick: () => load(true) });
  const drawBusy = () => { reload.disabled = !!busy; reload.textContent = busy ? t('↻ Checking…') : t('↻ Reload'); };
  drawBusy();
  const current = () => rows.findIndex((r) => r.item && r.item.link === conf().sel);

  /** Return to the short list (closes places opened by stepping, all shown matches, and extended folders) */
  function shorten() {
    if (showAll) { opened.clear(); showAll.forEach((v, k) => opened.set(k, v)); }
    showAll = peek = null; page = PAGE; full.clear();
  }
  function redraw(change) {
    change(); draw();
    const el = list.querySelector('.fd-row.on'); // Keep the selected row in sight
    if (el) el.scrollIntoView({ block: 'center' }); else list.scrollTop = 0;
  }
  /** Counts and the controls for finding hidden matches. shown: how many of the matches are visible */
  function countParts(hits, shown, on) {
    const hidden = on ? hits - shown : 0, at = places.findIndex((x) => x.now);
    return [
      on ? pickRow(t('Matches'), actions.matchStepper(), t('Select matching files one by one in list order. Hidden ones are shown by opening their place')) : null,
      places.length ? pickRow(t('Hidden matches'), actions.stepper({ active: true, count: places.length, pos: at + 1 }, (dir) => goHit(nextOf(places, at, dir)), { prev: t('Previous hidden place'), next: t('Next hidden place'), unit: t(' places') }), t('Go to places hidden by the row limit or closed folders and open only that place (it closes when you move on)')) : null,
      h('span', { class: 'muted fx-count' }, on ? tn('{count} matches', hits) : tn('{count} files', hits), on && hits ? hidden ? [' · ', t('{count} visible', { count: shown }), ' · ', h('b', {}, t('{count} hidden', { count: hidden }))] : [' · ', t('all visible')] : '', roots.some((r) => r.truncated) ? [' · ', t('incomplete because there are too many files')] : ''),
      hidden ? h('button', { class: 'mini', title: t('Show all matches hidden by the row limit or closed folders'), onclick: () => redraw(() => { showAll ||= new Map(opened); peek = null; for (const [k, v] of opened) if (!v) opened.delete(k); }) }, tn('Show all {count} hidden', hidden)) : null,
      showAll || peek || full.size || page > PAGE ? h('button', { class: 'mini', title: t('Close the opened places and return to the number of files set in “Per folder”'), onclick: () => redraw(shorten) }, t('Back to short list')) : null,
    ];
  }
  function drawBar(c, pool, hits, shown, on) {
    const max = Number(S.ui.filter?.limit) || Infinity, num = (n) => Math.min(n, max), count = (key, make) => make(matched(pool, c, key));
    const exts = count('ext', (base) => {
      const by = new Map();
      for (const f of base) { const e = extOf(f.name); if (e) by.set(e, (by.get(e) || 0) + 1); }
      const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 8);
      if (c.ext && !top.some(([e]) => e === c.ext)) top.push([c.ext, by.get(c.ext) || 0]);
      return [['', t('All {count}', { count: num(base.length) })], ...top.map(([e, n]) => [e, `${e} ${num(n)}`])];
    });
    const rels = count('rel', (base) => RELS.map(([k, label, ok]) => [k, label(num(base.filter(ok).length))]));
    const { active, branches, sel, focus } = filterStats() || {}, own = { ...S.ui.filter, mode: null, hl: false };
    tools.replaceChildren(...[
      choices('fx-flat', [[false, t('By folder')], [true, t('Newest first'), t('Lists files regardless of folder. Click the headings to sort by name or size instead')]], c.flat, (flat) => set({ flat, ...(flat ? { sort: DEFAULTS.sort } : {}) })),
      ...(c.flat ? [] : [
        pickRow(t('Per folder'), choices('fx-per', [...[3, 5, 10, 30].map((n) => [n, tn('{count} files', n)]), [0, t('All')]], c.per, (per) => { shorten(); set({ per }); }), t('Number of files listed first in each folder. “Show more” adds the rest')),
        pickRow(t('Open levels'), choices('fx-depth', [...[1, 2, 3].map((n) => [n, tn('{count} levels', n)]), [99, t('All')]], c.depth, (depth) => { opened.clear(); set({ depth }); }), t('Depth of the folders that are open at first'))]),
      pickRow(t('Type'), choices('fx-ext', exts, c.ext, (ext) => set({ ext }))),
      pickRow(t('Linked to'), choices('fx-rel', rels, c.rel, (rel) => set({ rel }))),
      on ? pickRow(t('Shown'), filterModeSwitch(), t('How to show files that do not match (shared with the Filter tab and the map)')) : null,
      on ? pickRow(t('Highlight'), highlightSwitch(), t('Color the matching files so they stand out (shared with the Filter tab and the map)')) : null,
      reload,
      active ? h('span', { class: 'fx-cond', title: NOTE }, t('Filter tab: {conditions}', { conditions: [isEmptyFilter(own) ? '' : filterLabel(own), branches || sel || focus ? t('branch or selection filters') : ''].filter(Boolean).join(' · ') }),
        h('button', { class: 'mini', title: t('Clear all filters in the Filter tab (this also affects other views such as the map)'), onclick: clearAllFilters }, t('Clear'))) : null,
      ...countParts(hits, shown, on),
    ].filter(Boolean));
    if (document.activeElement !== search) search.value = c.q;
  }
  const linksCell = (x) => h('span', { class: 'fx-links' },
    x.missing ? h('span', { class: 'fx-missing' }, t('⚠ Not found')) : null,
    x.role ? h('span', { class: 'ref-auto-tag' }, x.role) : null,
    x.nodes.slice(0, 2).map((id) => h('button', { class: 'mini', title: t('Go to “{name}”', { name: nameOf(id) }), onclick: (e) => { e.stopPropagation(); goNode(id); } }, '🔗 ' + nameOf(id))),
    x.nodes.length > 2 ? h('span', { class: 'muted' }, t('{count} more', { count: x.nodes.length - 2 })) : null);
  const iconOf = (x) => (x.kind === 'folder' ? '📁' : extOf(x.name) ? linkIcon(x.link) : '📄');
  /** Range of dates (the year is omitted if it is this year) */
  const daysOf = (list) => { const d = list.map((x) => x.mtime).filter(Boolean).sort(), year = ymd(Date.now()).slice(0, 5), one = (at) => ymd(at).replace(year, '').replaceAll('-', '/'); if (!d.length) return t('no date'); const from = one(d[0]), to = one(d.at(-1)); return from === to ? from : t('{from}–{to}', { from, to }); };
  /** v: { hits: matching files (null if there is no condition), flat, mode, words, hl: highlight color or null } */
  function rowEl(r, i, c, v) {
    const pad = { style: { paddingLeft: 6 + (r.depth || 0) * 18 + 'px' }, 'data-i': i };
    if (r.more) return r.hidden ? h('div', { class: 'fd-row fx-more has-hits', ...pad, title: r.hidden.slice(0, 30).map((x) => x.name).join('\n') + (r.hidden.length > 30 ? '\n…' : '') },
      '▸ ', h('b', {}, tn('Show {count} more matches', r.hidden.length)), ' · ', daysOf(r.hidden), r.count > r.hidden.length ? [' · ', tn('and {count} other files', r.count - r.hidden.length)] : '',
      h('small', { class: 'muted' }, ...r.hidden.slice(0, 3).flatMap((x, n) => [n ? ' / ' : '', markWords(x.name, v.words)]), r.hidden.length > 3 ? ' / …' : ''))
      : h('div', { class: 'fd-row fx-more', ...pad }, tn('Show {count} more', r.count));
    const x = r.item, folder = x.kind === 'folder', hit = !!v.hits && !folder && v.hits.has(x), dim = !!v.hits && v.mode !== 'mark' && !hit && !(folder && r.hits);
    return h('div', { class: 'fd-row' + (folder ? ' dir' : '') + (x.link === c.sel ? ' on' : '') + (dim ? ' dim' : '') + (hit && v.hl ? ' hit' : '') + (r.late ? ' late' : ''), title: x.link, 'data-i': i, style: { ...pad.style, ...(v.hl ? { '--hl': v.hl } : {}) } },
      fileCells(x, { icon: folder ? (r.open ? '▾ 📁' : '▸ 📁') : iconOf(x), name: markWords(x.name, v.words), extra: linksCell(x),
        after: folder ? h('small', { class: r.hidden ? 'fx-in' : 'muted' }, ' ', r.hidden ? tn('{count} matches inside', r.hits) : v.hits && r.hits ? tn('{count} matches', r.hits) : tn('{count} files', r.count)) : v.flat ? h('small', { class: 'muted' }, ' ', markWords([x.root.title, parentOf(x.rel)].filter(Boolean).join('/'), v.words)) : null }));
  }
  function drawFoot() {
    const x = rows[current()]?.item;
    foot.replaceChildren(...(x ? [h('b', { class: 'fx-name', title: x.link }, x.name), ...actionsOf(x).map((a) => h('button', { class: 'mini', onclick: a.run }, a.label))]
      : [h('span', { class: 'muted' }, t('Click to select · Double-click or press Enter to open · Right-click for the menu'))]));
  }
  function draw() {
    if (!S.doc || S.ui.view !== 'files' || !list.isConnected) return;
    const c = conf(), ready = dataMap === S.ui.map, pool = inFilter(), hits = top(matched(pool, c), c);
    const f = S.ui.filter, on = !!(c.q || c.ext || c.rel || filterStats()?.active), mode = on ? filterModeOf(f) : '', flat = c.flat || mode === 'only';
    const v = { hits: on ? new Set(hits) : null, flat, mode, words: wordsOf(c), hl: on && hlOf(f) ? f?.hlColor || HL_COLOR : null };
    head.replaceChildren(...fileHead(c.sort, (sort) => set({ sort }), h('span', { class: 'fd-col' }, t('Linked to'))));
    const key = JSON.stringify([S.ui.map, c.q, c.ext, c.rel, { ...f, mode: null, hl: null, hlColor: null }, S.ui.branchFilters, S.ui.branchFocus, S.ui.selFilter]);
    if (key !== cond) { cond = key; shorten(); } // When the conditions change, start from the short list
    const dirOf = (x) => x.link.slice(0, -x.name.length), near = mode === 'kids' && !flat ? new Set(hits.map(dirOf)) : null;
    const shown = mode === 'dim' || mode === 'mark' ? files : near ? files.filter((x) => near.has(dirOf(x))) : hits;
    every = !ready ? [] : flat ? sortFiles(shown, c.sort).map((item) => ({ item })) : [...treeRows(shown, v.hits, c)];
    const isHit = (r) => !!v.hits && v.hits.has(r.item), placeOf = (r) => (r.more ? { link: r.more.link } : r.now ? peek : { link: r.item.link, deep: true });
    seq = every.flatMap((r, i) => (r.hidden ? r.hidden.map((item) => ({ item, i, place: placeOf(r) })) : isHit(r) ? [{ item: r.item, i }] : []));
    places = every.flatMap((r, i) => (r.hidden || r.now ? [{ item: r.hidden?.[0] || r.item, i, place: placeOf(r), now: r.now }] : []));
    rows = every.slice(0, showAll ? Math.max(page, every.findLastIndex(isHit) + 1) : page);
    const rest = every.length - rows.length, seen = rows.filter(isHit).length, restHits = seq.filter((x) => x.i >= rows.length).length;
    drawBar(c, pool, hits.length, seen, on);
    list.replaceChildren(...rows.map((r, i) => rowEl(r, i, c, v)),
      ...(rest ? [h('div', { class: 'fd-row fx-more', 'data-i': 'page' }, t('Show more'), restHits ? [' · ', tn('{count} matches further down', restHits)] : '')] : []),
      ...(rows.length ? [] : [h('p', { class: 'muted' }, !ready ? t('Loading… (the first time, folders with many files can take a few seconds)') : files.length ? t('No matching files.') : t('No files yet. Link a folder in the References tab on the left or add a file link to a node, and the files appear here.'))]));
    drawFoot();
    actions.refreshMatchStep();
  }
  /**
   * The entry of items (seq or places) after (dir = 1) or before (-1) index at. If there is none (-1), the one after or
   * before the selected row
   */
  function nextOf(items, at, dir) {
    if (at >= 0) return items[(at + dir + items.length) % items.length];
    const i = every.findIndex((r) => r.item?.link === conf().sel);
    return (dir > 0 ? items.find((x) => x.i >= i) : items.findLast((x) => x.i < i)) || items.at(dir > 0 ? 0 : -1);
  }
  const hitAt = () => { const { sel } = conf(); return seq.findIndex((x) => x.item.link === sel); };
  /**
   * Select and show a matching file. If it is hidden, open only its place (the previously opened place closes, keeping
   * the list short)
   */
  function goHit({ item, place }) {
    if (place) { peek = place; draw(); }
    const i = every.findIndex((r) => r.item === item || r.item?.link === item.link);
    if (i >= rows.length) { page = Math.ceil((i + 1) / PAGE) * PAGE; draw(); }
    if (rows[i]) pick(i, 'center');
  }
  /** Select (without rebuilding the list, only moving the color, so that double-clicks are not broken) */
  function pick(i, block = 'nearest') {
    list.querySelector('.fd-row.on')?.classList.remove('on');
    const el = list.children[i];
    el?.classList.add('on'); el?.scrollIntoView({ block });
    picking = true;
    setUI({ fileView: { ...conf(), sel: rows[i].item.link } });
    picking = false;
    drawFoot(); actions.refreshMatchStep();
  }
  const toggle = (r) => { if (r.deep) { opened.set(peek.link, true); peek = null; } opened.set(r.item.link, !r.open); draw(); }; // A place opened by stepping stays open once the user opens or closes it
  const rowOf = (e) => { const i = e.target.closest('[data-i]')?.dataset.i; return i === undefined ? null : { i: Number(i), r: rows[i], page: i === 'page' }; };
  list.addEventListener('pointerdown', () => { pressed = Date.now(); });
  list.addEventListener('click', (e) => {
    const hit = rowOf(e);
    if (!hit) return;
    if (hit.page) { page += PAGE; draw(); } else if (hit.r.more) { full.add(hit.r.more.link); draw(); } else { pick(hit.i); if (hit.r.item.kind === 'folder') toggle(hit.r); }
  });
  list.addEventListener('dblclick', (e) => { const x = rowOf(e)?.r?.item; if (x?.kind === 'file') actions.openLinkFile(x); });
  list.addEventListener('contextmenu', (e) => {
    const hit = rowOf(e);
    if (!hit?.r?.item) return;
    e.preventDefault(); pick(hit.i); actions.showMenu(e.clientX, e.clientY, actionsOf(hit.r.item));
  });

  api.on('ui', (p) => {
    if (!p || S.ui.view !== 'files') return;
    if (p.view) load(true); // When this view is opened
    else if (!picking && ['fileView', 'filter', 'branchFilters', 'branchFocus', 'selFilter'].some((k) => k in p)) draw();
  });

  api.registerView({
    id: 'files', name: t('Files'),
    filterTarget: {
      name: t('file'), note: NOTE, modes: MODES,
      dates: () => (dataMap === S.ui.map ? files : []).map((f) => f.mtime).filter(Boolean),
      matches: () => ({ active: !!(filterStats()?.active || ['q', 'ext', 'rel'].some((k) => conf()[k])), count: seq.length, pos: hitAt() + 1 }),
      step: (dir) => { if (seq.length) goHit(nextOf(seq, hitAt(), dir)); },
      stats: () => { const c = conf(); return { matched: top(matched(inFilter(), c), c).length, total: dataMap === S.ui.map ? matched(files, c).length : 0 }; },
    },
    mount: (el) => { el.append(bar, head, list, foot); },
    render: function render() {
      if (dataMap !== S.ui.map) { load(true); return; }
      clearTimeout(later);
      if (justPressed()) { later = setTimeout(render, 600); return; }
      draw();
      if (dataSig !== sigNow()) load(false);
    },
    // Nodes are not visible in this view, so keys that change nodes (Delete, Tab, and so on) stop here
    onKey: (e) => {
      const i = current(), r = rows[i], k = e.key;
      if (k === 'Escape' || /^F\d+$/.test(k) && k !== 'F2') return false;
      if (k === 'ArrowDown' || k === 'ArrowUp') { const d = k === 'ArrowDown' ? 1 : -1; let j = i + d; while (rows[j]?.more) j += d; if (rows[j]) pick(j); }
      else if ((k === 'ArrowRight' || k === 'ArrowLeft') && r?.item.kind === 'folder' && r.open === (k === 'ArrowLeft')) toggle(r);
      else if (k === 'Enter' && r && !e.repeat) { if (r.item.kind === 'folder') toggle(r); else actions.openLinkFile(r.item); }
      else if ((k === '@' || k === '＠') && r) askAI(r.item);
      else if (k === '/' || k === '／') search.focus();
      return true;
    },
  });

  document.head.append(h('style', { id: 'explorer-style' }, `
.view-files.on { display: flex; flex-direction: column; background: var(--panel); container-type: inline-size; }
.fx-bar .rc-pick { margin: 0; }
.fx-bar .rc-name { flex: none; }
.fx-bar, .fx-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; padding: 6px 10px; border-bottom: 1px solid var(--line); }
.fx-foot { gap: 4px; border-top: 1px solid var(--line); border-bottom: 0; min-height: 34px; }
.fx-name { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 6px; }
.fx-tools { display: contents; }
.fx-search { width: 270px; }
.fx-reload { min-width: 118px; } /* Keeps the next button in place when the text changes */
.fx-list .fd-row.hit { outline: none; box-shadow: inset 3px 0 var(--hl); }
.fx-cond { color: var(--accent); font-size: 12px; }
.fx-cond button { margin-left: 6px; }
.fx-list { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; }
.view-files .fd-row { grid-template-columns: minmax(0, 1fr) minmax(120px, 30%) 120px 100px 72px; }
.view-files .fd-head { overflow: hidden; scrollbar-gutter: stable; flex-shrink: 0; }
.view-files .fx-more { display: block; color: var(--accent); cursor: pointer; }
.fx-more.has-hits { background: var(--accent-bg); }
.fx-more small { display: block; padding-left: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-in { color: var(--accent); }
.fx-count b { color: var(--accent); }
.view-files .fd-row.late.late:not(.on) { background: var(--accent-bg); } /* Rows visible only while stepping through matches. Same color as the row that hid them */
/* When narrow (side panels open), drop columns to leave room for the name */
@container (max-width: 820px) { .view-files .fd-row { grid-template-columns: minmax(0, 1fr) minmax(80px, 26%) 112px; } .view-files :is(.fd-type, .fd-size), .view-files .fd-head > :nth-child(n + 4) { display: none; } }
@container (max-width: 480px) { .view-files .fd-row { grid-template-columns: minmax(0, 1fr) minmax(60px, 26%); } .view-files .fd-date, .view-files .fd-head > :nth-child(3) { display: none; } }
.fx-links { overflow: hidden; display: flex; gap: 4px; align-items: center; }
.fx-links button { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-missing { color: var(--warn); flex-shrink: 0; }
`));
  return () => document.getElementById('explorer-style')?.remove();
}
