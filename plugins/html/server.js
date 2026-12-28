// HTML viewer (server part): reads HTML files in the data folder maps/<map name>.data/ for the screen part, when the
// HTML tag (EMBED_TAG.html) has the file type.
// Never reads outside the data folder. AI agents and people write the HTML directly as files (this tool only reads)
import fs from 'node:fs';
import path from 'node:path';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export default function (api) {
  const dirOf = (map) => path.join(api.root, 'maps', map + '.data');
  const fileOf = (map, name) => {
    const dir = dirOf(map), f = path.resolve(dir, String(name || '').trim());
    if (!name || path.relative(dir, f).startsWith('..') || path.isAbsolute(path.relative(dir, f))) throw localizedError(t('Put HTML files under maps/<map-name>.data/: {value1}', { value1: name }));
    return f;
  };
  api.tool({
    name: 'read_html', description: t('Read an HTML file within this map\'s internal files.'),
    params: { file: { type: 'string' } }, required: ['file'],
    run: (_doc, a, ctx) => {
      const f = fileOf(ctx.map, a.file);
      const st = fs.statSync(f, { throwIfNoEntry: false });
      if (!st) throw localizedError(t('File not found: maps/{value1}.data/{value2}. Check Internal files in the References tab.', { value1: ctx.map, value2: a.file }));
      if (st.size > 2e6) throw localizedError(t('HTML file exceeds the 2 MB limit'));
      return { html: fs.readFileSync(f, 'utf8').replace(/^﻿/, ''), mtime: st.mtimeMs };
    },
  });
  api.tool({
    name: 'html_mtime', description: t('Read the modification time of an internal HTML file.'),
    params: { files: { type: 'array', items: { type: 'string' } } },
    run: (_doc, a, ctx) => Object.fromEntries((a.files || []).map((n) => { try { return [n, fs.statSync(fileOf(ctx.map, n), { throwIfNoEntry: false })?.mtimeMs ?? null]; } catch { return [n, null]; } })),
  });
}
