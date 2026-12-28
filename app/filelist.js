// Shared parts for file lists: columns (name, modified, type, size), sorting by clicking the headings, and file sizes.
// Used by the file dialog (app/filedialog.js), the node picker (app/nodepick.js, marks only), and the Files view
// (plugins/explorer/). Styles: .fd-row and others in app/style.css
import { h, fmtDate } from '/app/core.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

const COLS = [['name', localized('Name')], ['mtime', localized('Modified')], ['kind', localized('Type')], ['size', localized('Size')]];
export const sizeText = (n) => (n == null ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
/** Extension in lower case without the dot, or '' */
export const extOf = (name) => (String(name).includes('.') ? String(name).split('.').pop().toLowerCase() : '');

/** Sorted copy. sort = { key: column ID, dir: 1|-1 }. Folders always come first */
export function sortFiles(list, { key, dir }) {
  const val = (e) => (key === 'mtime' ? e.mtime || '' : key === 'size' ? (e.size ?? -1) : key === 'kind' ? (e.kind === 'folder' ? '' : extOf(e.name)) : e.name);
  return [...list].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    const x = val(a), y = val(b);
    const c = typeof x === 'number' ? x - y : key === 'mtime' ? (x < y ? -1 : x > y ? 1 : 0) : nameOrder.compare(x, y);
    return c * dir;
  });
}
const nameOrder = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });

/** Mark the parts of the text that match the search words (lower case) */
export const markWords = (text, words) => (words.length ? text.split(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')).map((s, i) => (i % 2 ? h('mark', {}, s) : s)) : text);

/** Heading contents. Clicking calls onSort(new sort). extra: headings of columns after the name */
export function fileHead(sort, onSort, extra = null) {
  const cols = COLS.map(([k, label]) => h('button', { class: 'fd-col' + (sort.key === k ? ' on' : ''), onclick: () => onSort({ key: k, dir: sort.key === k ? -sort.dir : 1 }) },
    label + (sort.key === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : '')));
  if (extra) cols.splice(1, 0, extra);
  return cols;
}
/**
 * Contents of one row. e = { name, kind: 'file'|'folder', mtime, size }. icon: mark, name: shown instead of the name
 * (for example with matches marked), extra: columns after the name, after: contents following the name
 */
export function fileCells(e, { icon = e.kind === 'folder' ? '📁' : '📄', name = e.name, extra = null, after = null } = {}) {
  const ext = extOf(e.name);
  return [
    h('span', { class: 'fd-name' }, icon + ' ', name, after),
    extra,
    h('span', { class: 'fd-date muted' }, e.mtime ? fmtDate(e.mtime) : ''),
    h('span', { class: 'fd-type muted' }, e.kind === 'folder' ? localized('Folder') : ext ? localized('{type} file', { type: ext.toUpperCase() }) : localized('File')),
    h('span', { class: 'fd-size muted' }, e.kind === 'file' ? sizeText(e.size) : ''),
  ].filter(Boolean);
}
