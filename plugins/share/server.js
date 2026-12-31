// Import from GitHub (server part). One import at a time, kept in memory. The user (buttons of the window) and the AI
// (plugin_call) use the same tools, so both see the same window.
// - Network: only api.github.com and raw.githubusercontent.com, only reading, at one fixed commit, without signing in
// - The texts of skills never go to the AI in the terminal. judge.js checks them with an AI that has no tools
// - Only the user can say "I have read it" and "import it anyway"; the AI can operate only after the user pressed 💬
import fs from 'node:fs';
import path from 'node:path';
import { textFor, localizedError } from '../../shared/t.js';
import { judge } from './judge.js';

// The core reloads server.js in the same process. Version its helper too, so an update
// cannot pair the new server with a cached copy of logic.js that lacks its exports.
const logicFile = new URL('./logic.js', import.meta.url);
const { cleanMap, findShared, findSigns, LIMIT, mapPreview, parseAddress, plainText, ready, safeFileName, skillSummary, titleText } =
  await import(logicFile.href + '?v=' + fs.statSync(logicFile).mtimeMs);

const { t } = textFor(import.meta.url);
const HOSTS = new Set(['api.github.com', 'raw.githubusercontent.com']);
// The shelf with our examples lies beside the repository of the app, whose address is only in shared/brand.json
const SHELF = 'https://github.com/' + JSON.parse(fs.readFileSync(new URL('../../shared/brand.json', import.meta.url), 'utf8')).repository.split('/')[0] + '/shared-ideas';
const fresh = () => ({ ai: false, address: '', repo: '', items: [], use: 'this', busy: '', done: [], undone: false, last: null, point: null });

/** Read from GitHub with limits on time and size */
async function read(url, { accept = '', max = 8e6 } = {}) {
  if (!HOSTS.has(new URL(url).host)) throw new Error('host');
  let r;
  try { r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'mind-map-import', ...(accept ? { accept } : {}) } }); }
  catch { throw localizedError(t('Could not reach GitHub. Check the connection and the address.')); }
  if (r.status === 403 || r.status === 429) throw localizedError(t('GitHub limits how often it can be read. Try again in about an hour.'));
  if (!r.ok) throw localizedError(t('GitHub has no public repository or file at this address.'));
  const parts = []; let size = 0;
  for await (const c of r.body) { size += c.length; if (size > max) throw localizedError(t('A file on GitHub is too large to read.')); parts.push(c); }
  return Buffer.concat(parts).toString('utf8');
}
/** Run at most n at a time */
async function each(list, n, run) { const rest = [...list]; await Promise.all(Array.from({ length: n }, async () => { while (rest.length) await run(rest.shift()); })); }

export default function (api) {
  let s = fresh();
  const isUser = (ctx) => ctx.actor === 'user';
  const changed = (ctx, what, detail = {}) => { s.last = { by: isUser(ctx) ? 'user' : 'ai', what }; api.core.log('plugin_share', { what, by: ctx.actor, ...detail }); };
  const onlyUser = (ctx) => { if (!isUser(ctx)) throw localizedError(t('Only the user can do this, in the window.')); };
  const allowed = (ctx) => { if (!isUser(ctx) && !s.ai) throw localizedError(t('The user has not asked the AI to help with this import. Ask them to press a 💬 button in the Import from GitHub window.')); };
  const free = () => { if (s.busy) throw localizedError(t('Still working on the previous step. Wait a moment.')); };
  const get = (id) => { const x = s.items.find((i) => i.id === id); if (!x) throw localizedError(t('This item is not in the list: {id}', { id })); return x; };

  const forUser = (x) => ({ ...x, files: undefined, content: undefined, ready: ready(x) });
  /** For the AI: no text of strangers except one-line titles */
  const forAI = (x) => ({ id: x.id, kind: x.kind, titleFromGitHub: x.title, canImport: x.take, ...(x.why ? { why: x.why } : {}), selected: x.on, readyToImport: ready(x), ...(x.nodes ? { nodes: x.nodes } : {}), ...(x.left ? { leftOut: x.left } : {}),
    ...(x.kind === 'skill' && x.take ? { linesToReadWithCare: x.signs.length, checkedByAI: x.judge?.verdict || (x.judge?.error ? 'could not check: ' + x.judge.error : 'no'), ...(x.judge?.kinds?.length ? { problems: x.judge.kinds } : {}), userHasRead: !!x.read, userAcceptsRisk: !!x.accept } : {}) });
  const NEXT = {
    start: 'Explain that looking only reads the list from GitHub and saves nothing. Ask for the address if it is empty, then call look.',
    list: 'Say what is shared, in plain words, ask what the user wants, and call select. Maps are cleaned automatically and need no check. For skills, say that their text goes to a separate AI without tools, ask, call check, and explain the problems found. A skill with a problem can only be imported if the user ticks the box in the window; advise against it. Ask where skills are used (use: this map / later). Then say what will be saved, get a clear yes, and call import.',
    done: 'Say what was saved and where, and that undo takes it back.',
  };
  const stage = () => (s.done.length && !s.undone ? 'done' : s.items.length ? 'list' : 'start');
  const view = (ctx) => (isUser(ctx) ? { ...s, shelf: SHELF, stage: stage(), items: s.items.map(forUser) } : { stage: stage(), shelf: SHELF, address: s.address, busy: s.busy, use: s.use, items: s.items.map(forAI), imported: s.undone ? [] : s.done.map((d) => ({ kind: d.kind, titleFromGitHub: d.title, map: d.map })), ...(s.undone ? { undone: true } : {}), next: NEXT[stage()] });

  /** A step that takes time. The window shows it, and nothing else can start meanwhile */
  async function work(ctx, name, run) {
    free();
    const now = s;
    now.busy = name; changed(ctx, name);
    try { await run(now); }
    finally { now.busy = ''; changed(ctx, name + '_end'); }
    return view(ctx);
  }

  const tool = (name, description, params, run, required = []) => api.tool({ name, description, params, required, run });
  const S = { type: 'string' }, B = { type: 'boolean' }, IDS = { type: 'array', items: S };

  tool('state', t('State of the Import from GitHub window: step, items, what is selected and checked, and what to do next.'), {}, (_doc, _a, ctx) => view(ctx));

  tool('ai', t('The user lets the AI operate this window (on), or stops it.'), { on: B, address: S }, (_doc, a, ctx) => {
    onlyUser(ctx);
    s.ai = !!a.on;
    if (a.address !== undefined && !s.items.length) s.address = String(a.address).slice(0, 500);
    changed(ctx, 'ai');
    return view(ctx);
  }, ['on']);

  tool('look', t('Read what a public GitHub repository shares (maps and text-only skills). Saves nothing.'), { address: S }, (_doc, a, ctx) => {
    allowed(ctx); free();
    const at = parseAddress(a.address ?? s.address);
    if (!at) throw localizedError(t('Enter the address of a GitHub repository, such as https://github.com/name/repository'));
    s.address = String(a.address ?? s.address).trim();
    return work(ctx, 'look', async (now) => {
      const base = `https://api.github.com/repos/${at.owner}/${at.repo}`;
      const sha = (await read(`${base}/commits/${encodeURIComponent(at.ref || 'HEAD')}`, { accept: 'application/vnd.github.sha', max: 1000 })).trim();
      if (!/^[\da-f]{40}$/.test(sha)) throw localizedError(t('GitHub has no public repository or file at this address.'));
      const tree = JSON.parse(await read(`${base}/git/trees/${sha}?recursive=1`));
      const found = findShared(tree.tree || [], at.path), items = [], limit = { map: LIMIT.maps, skill: LIMIT.skills, extension: 20 }, seen = {};
      const raw = (f) => read(`https://raw.githubusercontent.com/${at.owner}/${at.repo}/${sha}/${f.path.split('/').map(encodeURIComponent).join('/')}`, { max: LIMIT.mapBytes });
      const chosen = found.filter((x) => (seen[x.kind] = (seen[x.kind] || 0) + 1) <= limit[x.kind]);
      await each(chosen.map((x, i) => [x, i]), 6, async ([x, i]) => {
        const item = { id: x.kind[0] + (i + 1), order: i, kind: x.kind, path: x.path, title: titleText(x.path.split('/').pop().replace(/(\.mindmap)?\.json$/i, '')) || x.path, take: x.take, why: x.why, on: false, size: x.files.reduce((n, f) => n + (f.size || 0), 0) };
        if (x.kind === 'map' && x.take) {
          let m = null;
          try { m = cleanMap(JSON.parse(await raw(x.files[0]))); } catch (err) { if (!(err instanceof SyntaxError || err instanceof RangeError)) throw err; if (err instanceof RangeError) Object.assign(item, { take: false, why: 'size' }); }
          if (m) Object.assign(item, { title: m.doc.title || item.title, nodes: m.nodes, html: m.html, left: m.left, content: m.doc, ...mapPreview(m.doc.root) });
          else if (item.take) return; // Another kind of JSON file, not a map
        }
        if (x.kind === 'skill' && x.take) {
          const parts = await Promise.all(x.files.map(async (f) => ({ name: f.path.slice(x.path === f.path ? 0 : x.path.length + 1), ...plainText(await raw(f)) })));
          item.summary = skillSummary(parts[0].text);
          const text = parts.map((p, k) => (k ? `\n\n===== ${p.name} =====\n` : '') + p.text).join('');
          Object.assign(item, { title: titleText(/^name:\s*(.+)$/m.exec(parts[0].text)?.[1]) || item.title, text, content: parts, hidden: parts.reduce((n, p) => n + p.hidden, 0), signs: findSigns(text), read: false, accept: false, judge: null });
        }
        items.push(item);
      });
      Object.assign(now, { items: items.sort((x, y) => x.order - y.order), repo: `${at.owner}/${at.repo}`, more: found.length - chosen.length || !!tree.truncated, done: [], undone: false, point: null });
    });
  });

  tool('select', t('Select or unselect items of the list. use = where imported skills are used: this (this map) or later (only stored).'), { ids: IDS, on: B, use: S }, (_doc, a, ctx) => {
    allowed(ctx); free();
    for (const x of (a.ids || []).map(get)) {
      if (!x.take && a.on !== false) throw localizedError(t('“{name}” cannot be imported.', { name: x.title }));
      x.on = a.on !== false;
    }
    if (a.use) s.use = a.use === 'later' ? 'later' : 'this';
    changed(ctx, 'select', a.ids ? { ids: a.ids } : {});
    return view(ctx);
  });

  tool('check', t('Let a separate AI without tools check skills (ids, or all selected ones). Their text is sent to it.'), { ids: IDS }, (_doc, a, ctx) => {
    allowed(ctx);
    if (!s.ai) throw localizedError(t('The AI is off for this import. Press a 💬 button first.'));
    const list = (a.ids ? a.ids.map(get) : s.items.filter((x) => x.on)).filter((x) => x.kind === 'skill' && x.take && !x.judge?.verdict);
    return work(ctx, 'check', () => each(list, 3, async (x) => { x.judge = await judge(x.text, { folder: path.join(api.root, 'state', 'share-check'), locale: ctx.locale }); }));
  });

  tool('mark', t('The user says that they have read a skill (read), or that they import it despite the warning (accept).'), { id: S, read: B, accept: B }, (_doc, a, ctx) => {
    onlyUser(ctx); free();
    const x = get(a.id);
    if (a.read !== undefined) x.read = !!a.read;
    if (a.accept !== undefined) x.accept = !!a.accept;
    changed(ctx, 'mark');
    return view(ctx);
  }, ['id']);

  tool('point', t('Highlight something in the window while explaining it: id of an item, or address, import.'), { target: S }, (_doc, a, ctx) => {
    allowed(ctx);
    s.point = { target: String(a.target).slice(0, 40), n: (s.point?.n || 0) + 1 };
    changed(ctx, 'point');
    return { ok: true };
  }, ['target']);

  tool('import', t('Save the selected items that are ready. Maps become new maps, and skills go into the data folder of this map. Ask the user for a clear yes first.'), {}, (_doc, _a, ctx) => {
    allowed(ctx); free();
    const list = s.items.filter((x) => x.on && ready(x));
    if (stage() !== 'list' || !list.length) throw localizedError(t('Nothing is ready to import. Select items and check the skills first.'));
    return work(ctx, 'import', async (now) => {
      now.done = [];
      const names = new Set(api.core.call('list_maps', {}, ctx.actor, ctx.locale).map((n) => String(n).toLowerCase()));
      const unused = (name, taken) => { let out = name; for (let i = 2; taken(out); i++) out = `${name}-${i}`; return out; };
      try {
        for (const x of list) {
          if (x.kind === 'map') { // The app writes spaces in names of maps as "-", so compare them in that form
            const name = unused(safeFileName(x.title, 'Imported-map').replace(/\s+/g, '-'), (n) => names.has(n.toLowerCase()));
            names.add(name.toLowerCase());
            const r = api.core.call('import_data', { format: 'json', mode: 'new', name, content: JSON.stringify(x.content) }, ctx.actor, ctx.locale);
            now.done.push({ kind: 'map', title: x.title, map: r.map, rootId: r.rootId });
          } else {
            const base = path.join(api.root, 'maps', ctx.map + '.data', 'skills');
            const name = unused(safeFileName(x.title, 'skill'), (n) => fs.existsSync(path.join(base, n)));
            const files = x.content.map((p, i) => ({ file: path.join(base, name, i ? path.join(...p.name.split('/').map((part) => safeFileName(part.replace(/\.(md|txt)$/i, ''), 'file') + (/\.(md|txt)$/i.exec(part)?.[0] || ''))) : 'SKILL.md'), text: p.text }));
            if (new Set(files.map((f) => f.file.toLowerCase())).size < files.length) throw localizedError(t('“{name}” cannot be imported.', { name: x.title }));
            now.done.push({ kind: 'skill', title: x.title, map: ctx.map, folder: path.join(base, name), files: files.map((f) => f.file) }); // First, so that Undo also removes a half-written skill
            for (const f of files) { fs.mkdirSync(path.dirname(f.file), { recursive: true }); fs.writeFileSync(f.file, f.text, { flag: 'wx' }); }
            api.core.call('add_ref', { map: ctx.map, path: files[0].file, role: now.use === 'this' ? 'skill' : 'source', description: t('Skill from github.com/{repo}: {name}', { repo: now.repo, name: x.title }).in(ctx.locale) }, ctx.actor, ctx.locale);
          }
        }
      } finally { for (const x of now.items) x.on = false; now.undone = false; now.point = null; }
    });
  });

  tool('undo', t('Take back this import. A copy of what is removed goes to the backups.'), {}, (_doc, _a, ctx) => {
    allowed(ctx); free();
    if (!s.done.length || s.undone) throw localizedError(t('There is nothing to take back.'));
    const maps = new Set(api.core.call('list_maps', {}, ctx.actor, ctx.locale));
    for (const d of [...s.done]) {
      // Only the imported map itself, not another one that has its name by now
      if (d.kind === 'map') { if (maps.has(d.map) && api.core.call('get_map', { map: d.map }, ctx.actor, ctx.locale).root.id === d.rootId) api.core.call('delete_map', { name: d.map }, ctx.actor, ctx.locale); }
      else {
        const id = 'file:' + path.relative(path.join(api.root, 'maps', d.map + '.data'), d.files[0]).replace(/\\/g, '/');
        try { api.core.call('remove_ref', { map: d.map, id }, ctx.actor, ctx.locale); } catch { /* The user has already removed it */ }
        for (const f of d.files) if (fs.existsSync(f)) { api.files.backupFile(f, { by: ctx.actor, reason: t('Import from GitHub taken back').in(ctx.locale), locale: ctx.locale }); fs.unlinkSync(f); }
        // Remove the folders only if nothing else is in them
        for (const dir of [...new Set([...d.files.map((f) => path.dirname(f)), d.folder, path.dirname(d.folder), path.dirname(path.dirname(d.folder))])].sort((x, y) => y.length - x.length)) { try { fs.rmdirSync(dir); } catch { /* Not empty */ } }
      }
    }
    s.undone = true; s.point = null;
    changed(ctx, 'undo');
    return view(ctx);
  });
}
