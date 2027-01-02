// Remembers which display text each part of the screen shows. Used to switch the language without rebuilding the
// screen, and by comment mode to tell the AI where a text comes from.
// The place of a text has two parts here: role (kind of element, given by the caller) and area (nearest data-area,
// such as a panel, a view, or a window). Both can be conditions in locales/table.json ("when").
import { DisplayText, dependsOnArea } from '/shared/t.js';
import { hasIcon, withIcons } from '/app/icons.js';

const records = new WeakMap(); // Text node or element -> Map(attribute name, or TEXT for a text node -> { text, shown })
const TEXT = '';
const iconText = new WeakMap(); // Element of a text with icons -> text shown
const read = (node, name) => (name !== TEXT ? node.getAttribute(name) : iconText.has(node) ? iconText.get(node) : node.data);

export const areaOf = (node) => (node.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest('[data-area]')?.dataset.area;

function show(node, name, record) {
  const { text } = record;
  record.shown = String(dependsOnArea(text) ? text.at({ area: areaOf(node) }) : text);
  if (read(node, name) === record.shown) return;
  if (name === TEXT && iconText.has(node)) { iconText.set(node, record.shown); node.replaceChildren(...withIcons(record.shown)); }
  else if (name === TEXT) node.data = record.shown; else node.setAttribute(name, record.shown);
}

// The area is known only once the element is on the screen, so show such texts again right after they are added
let waiting = [];
function settle(retry) {
  const list = waiting; waiting = [];
  for (const entry of list) {
    if (entry[0].isConnected) show(...entry);
    else if (retry) waiting.push(entry);
  }
  if (waiting.length) requestAnimationFrame(() => settle(false));
}

function remember(node, name, text) {
  const record = { text, shown: null };
  if (!records.has(node)) records.set(node, new Map());
  records.get(node).set(name, record);
  show(node, name, record);
  if (dependsOnArea(text) && !node.isConnected) {
    if (!waiting.length) queueMicrotask(() => settle(true));
    waiting.push([node, name, record]);
  }
}

/** Set an attribute. Display text is remembered. */
export function setAttr(el, name, value, role) {
  if (value instanceof DisplayText) remember(el, name, value.at({ role }));
  else el.setAttribute(name, value);
}

/** Create a text node for display text, or an element if the text has icons. Values, such as names from a map, keep their emoji. */
export function textNode(text, role) {
  const { en, vars } = text.source, icons = hasIcon(en) && !Object.values(vars || {}).some((v) => hasIcon(String(v)));
  const node = icons ? document.createElement('span') : document.createTextNode('');
  if (icons) iconText.set(node, '');
  remember(node, TEXT, text.at({ role }));
  return node;
}

/** Replace the contents of an element with one text, like textContent. */
export function setText(el, value, role = 'label') {
  if (value instanceof DisplayText) el.replaceChildren(textNode(value, role));
  else el.textContent = value;
}

/** Records of a node that are still on the screen. Text that was changed in another way since then is left out. */
const current = (node) => [...records.get(node) || []].filter(([name, { shown }]) => read(node, name) === shown);

function* nodesIn(root) {
  yield root;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) yield walker.currentNode;
}

/** Show the remembered texts in the current language. */
export function retranslate(root = document.body) {
  for (const node of nodesIn(root)) for (const [name, record] of current(node)) show(node, name, record);
}

/** Sources of the texts shown in an element: [{ en, file, area, role }], without duplicates. */
export function textSources(root, limit = 3) {
  const found = new Map();
  for (const node of nodesIn(root)) {
    for (const [, { text }] of current(node)) {
      const { en, place } = text.source;
      const source = { en, file: place.file, area: areaOf(node), role: place.role };
      found.set(JSON.stringify(source), source);
      if (found.size === limit) return [...found.values()];
    }
  }
  return [...found.values()];
}
