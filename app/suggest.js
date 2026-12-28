// List of suggested values below an input (instead of datalist of the browser, in the style of this app)
// attachSuggest(input, () => ['Done', 'In progress', …], { multi: true })
// multi: fields with several values separated by ",", such as "equals any of" in the display rules.
// Right after opening, all suggestions appear, and choosing one adds or removes the value (✓ marks the values
// present).
// Typing narrows them by the last part, and choosing one replaces that part.
// Choosing sends input and change events, so that oninput and onchange of the field work as usual.
// ↑↓ moves, Enter chooses, and Esc closes.
import { h } from '/app/core.js';

let open = null; // { input, list, close }

const SEP = /\s*[,、]\s*/;
const partsOf = (s) => String(s || '').split(SEP).map((x) => x.trim()).filter(Boolean);

export function attachSuggest(input, getChoices, { multi = false } = {}) {
  let typed = false, active = -1, items = [], dirty = false;
  const show = () => {
    const all = (getChoices() || []).map(String);
    if (!all.length) { close(); return; }
    const cur = input.value;
    const last = multi ? (cur.split(SEP).pop() || '') : cur;
    const have = new Set(multi ? partsOf(cur) : cur ? [cur] : []);
    const q = typed ? last.trim().toLowerCase() : '';
    items = q ? all.filter((v) => v.toLowerCase().includes(q)) : all;
    if (!items.length) { close(); return; }
    if (active >= items.length) active = items.length - 1;
    if (!open || open.input !== input) { closeAny(); open = { input, list: h('div', { class: 'suggest', role: 'listbox' }), close }; document.body.append(open.list); }
    const list = open.list;
    list.replaceChildren(...items.map((v, i) => h('div', {
      class: 'suggest-item' + (i === active ? ' active' : '') + (have.has(v) ? ' on' : ''), role: 'option',
      onmousedown: (e) => e.preventDefault(), // Keep the focus in the input
      onclick: () => pick(v),
    }, h('span', { class: 'sg-check' }, have.has(v) ? '✓' : ''), h('span', { class: 'sg-text' }, v))));
    place();
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  };
  const place = () => {
    if (!open || open.input !== input) return;
    const r = input.getBoundingClientRect(), list = open.list;
    list.style.minWidth = Math.max(160, r.width) + 'px';
    list.style.left = Math.max(8, Math.min(innerWidth - list.offsetWidth - 8, r.left)) + 'px';
    const below = r.bottom + 4, h0 = list.offsetHeight;
    list.style.top = (below + h0 > innerHeight - 8 && r.top - h0 - 4 > 8 ? r.top - h0 - 4 : below) + 'px';
  };
  const pick = (v) => {
    if (multi) {
      if (typed) { const ps = input.value.split(SEP); ps[ps.length - 1] = v; input.value = partsOf(ps.join(',')).join(', '); }
      else { const ps = partsOf(input.value); input.value = (ps.includes(v) ? ps.filter((x) => x !== v) : [...ps, v]).join(', '); }
    } else input.value = v;
    typed = false;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // Fields with several values stay open for further choices, and send change once when the list closes
    if (multi) { dirty = true; show(); } else { close(); input.dispatchEvent(new Event('change', { bubbles: true })); }
  };
  function close() {
    if (open?.input === input) { open.list.remove(); open = null; }
    active = -1;
    if (dirty) { dirty = false; input.dispatchEvent(new Event('change', { bubbles: true })); }
  }
  input.setAttribute('autocomplete', 'off');
  input.addEventListener('focus', () => { typed = false; active = -1; show(); });
  input.addEventListener('click', () => { if (!open || open.input !== input) { typed = false; show(); } });
  input.addEventListener('input', (e) => { if (!e.isTrusted) return; typed = true; active = -1; show(); });
  input.addEventListener('blur', () => setTimeout(close, 0));
  // Handle keys before onkeydown of the field itself (Enter confirms, for example)
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const isOpen = open?.input === input;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) { show(); return; }
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      show();
    } else if (e.key === 'Enter' && isOpen && active >= 0) {
      e.preventDefault(); e.stopImmediatePropagation(); pick(items[active]);
    } else if (e.key === 'Escape' && isOpen) {
      e.preventDefault(); e.stopPropagation(); close();
    }
  }, true);
  return input;
}

function closeAny() { open?.close(); }
// Close on scrolling and resizing, because the position no longer matches
addEventListener('resize', closeAny);
document.addEventListener('scroll', (e) => { if (open && !open.list.contains(e.target)) closeAny(); }, true);
