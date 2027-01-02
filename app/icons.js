// Line icons of the app, in one style and in the colors of the theme (.app-icon in app/style.css).
// Comments have an outlined speech bubble, AI Hearing a filled one. Emoji that users put on nodes stay emoji.
const line = (d, width = 1.4) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const BUBBLE = line('M4 2.2h8A2.3 2.3 0 0 1 14.3 4.5V9a2.3 2.3 0 0 1-2.3 2.3H7.8l-2.9 2.5v-2.5H4A2.3 2.3 0 0 1 1.7 9V4.5A2.3 2.3 0 0 1 4 2.2z');
const SHAPES = {
  comment: BUBBLE + line('M4.9 5.4h6.2M4.9 8.1h3.8', 1.3),
  commentAdd: BUBBLE + line('M8 4.4v4.8M5.6 6.8h4.8', 1.5),
  hearing: '<path fill="currentColor" d="M3.5 1.5h9a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1-2.5 2.5H8l-3.6 3v-3h-.9A2.5 2.5 0 0 1 1 9.5V4a2.5 2.5 0 0 1 2.5-2.5z"/>'
    + '<path d="M6 5.2a2 2 0 1 1 3 1.7c-.7.4-1 .7-1 1.3" fill="none" stroke="var(--panel)" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="10.1" r=".95" fill="var(--panel)"/>',
  sleep: line('M8.2 2h5l-5 5.6h5M2.4 8.6h3.9l-3.9 4.6h3.9', 1.6),
};

/** A new SVG element. name: comment, commentAdd, hearing, or sleep. */
export function icon(name) {
  const box = document.createElement('template');
  box.innerHTML = `<svg class="app-icon" viewBox="0 0 16 16" aria-hidden="true">${SHAPES[name]}</svg>`;
  return box.content.firstChild;
}

// In the texts of the app, these emoji stand for the icons (app/textplace.js)
const IN_TEXT = /([+＋]\s*💬|💬\s*[+＋]|💬|💤)/u;
export const hasIcon = (text) => IN_TEXT.test(text);
/** Text as a list of strings and icons */
export const withIcons = (text) => text.split(new RegExp(IN_TEXT, 'gu')).filter(Boolean)
  .map((part) => (!hasIcon(part) ? part : icon(part === '💤' ? 'sleep' : part === '💬' ? 'comment' : 'commentAdd')));
/** The same for an element that is already built, such as the guide of the first setup */
export function useIcons(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), found = [];
  while (walker.nextNode()) if (hasIcon(walker.currentNode.data)) found.push(walker.currentNode);
  for (const node of found) node.replaceWith(...withIcons(node.data));
  return root;
}
