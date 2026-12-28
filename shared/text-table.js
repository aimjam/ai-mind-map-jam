// Looks up display text by its English source and the place where it appears.

export const CONDITIONS = Object.freeze(['file', 'area', 'role', 'id']);
/** Kinds of elements that show text. */
export const ROLES = Object.freeze(['button', 'label', 'tooltip', 'placeholder', 'title', 'message', 'confirm']);

/** Index the rows of one table by English text. */
export function indexTable(rows) {
  const table = new Map();
  for (const row of rows) {
    if (table.has(row.en)) throw new Error('Duplicate text: ' + row.en);
    table.set(row.en, row);
  }
  return table;
}

/** Find a row in the given tables, usually an extension's table and then the shared one. */
export const findRow = (tables, en) => tables.map((table) => table.get(en)).find(Boolean);

/** Translate a text, or return undefined if the tables do not contain it. */
export function lookupText(tables, locale, en, place = {}, count) {
  const row = findRow(tables, en);
  if (!row) return undefined;
  if (locale === 'en') return count === 1 && row.enOne ? row.enOne : en;
  const match = row.when?.find((entry) => entry[locale] !== undefined
    && CONDITIONS.every((name) => entry[name] === undefined || entry[name] === place[name]));
  return match?.[locale] ?? row[locale];
}
