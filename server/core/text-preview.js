// For file links on nodes. Reads only files that contain text, up to a limit.
import fs from 'node:fs';
import { isLocalLink } from '../../shared/model.js';
import { isBinaryName, resolvePath } from './refs.js';
import { checkNetworkPath } from './network-paths.js';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

const MAX_BYTES = 1024 * 1024;
const NON_TEXT = /[\u0000-\u0008\u000B\u000E-\u001F\u007F-\u009F]/u;

function decodeText(bytes) {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : '';
  const hasUtf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const encodings = utf16 ? [utf16] : hasUtf8Bom ? ['utf-8'] : ['utf-8', 'shift_jis'];
  for (const encoding of encodings) {
    let text;
    try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { continue; }
    if (!NON_TEXT.test(text) && !/^(?:%PDF-|GIF8[79]a)/.test(text)) return text;
    break;
  }
  throw localizedError(t('Could not read this file as text'));
}

export function readLocalText(link) {
  if (!isLocalLink(link)) throw localizedError(t('Specify a local file'));
  const file = resolvePath(link);
  checkNetworkPath(file);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw localizedError(t('File not found'));
  if (isBinaryName(file)) throw localizedError(t('This file type cannot be shown as text'));
  if (stat.size > MAX_BYTES) throw localizedError(t('File exceeds the 1 MB limit'));
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(MAX_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > MAX_BYTES) throw localizedError(t('File exceeds the 1 MB limit'));
    return decodeText(buffer.subarray(0, size));
  } finally { fs.closeSync(fd); }
}

export function isLocalTextFile(link) {
  try { readLocalText(link); return true; } catch { return false; }
}
