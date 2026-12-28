// Display text. Code holds English text, and the translation happens when the text is shown.
import { findRow, indexTable, lookupText } from './text-table.js';
import sharedRows from './locales/table.json' with { type: 'json' };

const tables = new Map([['shared', indexTable(sharedRows)]]);
const base = new URL('..', import.meta.url).href;
const reported = new Set();
let displayLocale = () => 'ja';

/** Set the display language, or a function that returns it. */
export function setTextLocale(locale) { displayLocale = typeof locale === 'function' ? locale : () => locale; }
export function registerTable(area, rows) { tables.set(area, indexTable(rows)); }

/** Return the project path of a module URL. */
export const sourceFile = (url) => (url.startsWith(base) ? url.slice(base.length) : url).replace(/[?#].*$/, '');

function searchTables(file) {
  const plugin = /^plugins\/([^/]+)\//.exec(file)?.[1];
  return [plugin && tables.get(plugin), tables.get('shared')].filter(Boolean);
}

/** Text that reads the current language each time it becomes a string. */
export class DisplayText extends String {
  constructor(en, { vars, count, place, optional = false }) {
    super(en);
    Object.defineProperty(this, 'source', { value: { en, vars, count, place, optional } });
  }

  /** Supply values for the placeholders. */
  with(vars) { return new DisplayText(this.source.en, { ...this.source, vars: { ...this.source.vars, ...vars } }); }

  /** Add where the text is shown, such as { role: 'button' }. */
  at(place) { return new DisplayText(this.source.en, { ...this.source, place: { ...place, ...this.source.place } }); }

  in(locale = displayLocale()) {
    const { en, vars, count, place, optional } = this.source;
    const text = lookupText(searchTables(place.file), locale, en, place, count);
    if (text === undefined && locale !== 'en' && !optional && !reported.has(place.file + '\0' + en)) {
      reported.add(place.file + '\0' + en);
      console.warn('Missing translation', { locale, file: place.file, text: en });
    }
    return (text ?? en).replace(/\{([A-Za-z_]\w*)\}/g, (token, name) => {
      if (!vars || !Object.hasOwn(vars, name)) return token;
      const value = vars[name];
      return value instanceof DisplayText ? value.in(locale) : String(value);
    });
  }

  toString() { return this.in(); }
  valueOf() { return this.in(); }
  [Symbol.toPrimitive]() { return this.in(); }
}

/** Create the text functions for one source file. */
export function textFor(url) {
  const place = { file: sourceFile(url) };
  return {
    t: (en, vars) => new DisplayText(en, { vars, place }),
    tn: (en, count, vars) => new DisplayText(en, { vars: { ...vars, count }, count, place }),
  };
}

/** Text that is stored outside the code, such as an extension's name. Missing translations are allowed. */
export const storedText = (en, file) => new DisplayText(en ?? '', { place: { file }, optional: true });

export const showAs = (value, role) => value instanceof DisplayText ? value.at({ role }) : value;

/** Whether a translation of the text depends on the area of the screen. */
export const dependsOnArea = ({ source: { en, place } }) => !!findRow(searchTables(place.file), en)?.when?.some((entry) => entry.area !== undefined);

/** Return the text in one language. Ordinary strings stay as they are. */
export const textIn = (value, locale) => value instanceof DisplayText ? value.in(locale) : value ?? '';

/** Return an error's message in one language. */
export const errorIn = (error, locale) => error.text instanceof DisplayText ? error.text.in(locale) : error.message;

/** Convert text to plain data, so that the receiver can show it in its own language. */
export function packText(text) {
  if (!(text instanceof DisplayText)) return undefined;
  const { en, vars, count, place } = text.source;
  return { en, count, file: place.file, vars: vars && Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, value instanceof DisplayText ? { text: packText(value) } : value])) };
}

export function unpackText({ en, vars, count, file }) {
  return new DisplayText(en, { count, place: { file },
    vars: vars && Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, value?.text?.en ? unpackText(value.text) : value])) });
}

/** An error whose message can also be shown in another language. */
export const localizedError = (text) => Object.assign(new Error(String(text)), { text });
