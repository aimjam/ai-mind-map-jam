// Input for changing a name or label in place, the shared part for editing without a dialog.
// It works the same everywhere: Enter confirms, Esc cancels, and a click outside confirms. Enter during text
// conversion (IME) does not confirm.
// Used for group names (labels on the map, groups tab), relation labels, and others.
import { h } from '/app/core.js';
import { awayConfirmationPending, trackWindowDraft } from '/app/window.js';

/**
 * Build and return the input. The caller places it and then calls input.start().
 * @param {{value?:string, placeholder?:string, className?:string, style?:object, allowEmpty?:boolean,
 * commit?:'changed'|'always',
 * onSave:(v:string)=>void, onDone?:(input:HTMLInputElement)=>void}} opt
 * onSave is called only if a changed value was confirmed (for renaming).
 * commit: 'always' is for creating and saving: Enter confirms even the initial value, and a click outside confirms
 * unless empty.
 * onDone is called last in either case (by default, it removes the input).
 */
export function inlineInput({ value = '', placeholder = '', className = '', style = null, allowEmpty = true, commit = 'changed', onSave, onDone }) {
  const input = h('input', { class: 'inline-edit ' + className, value, placeholder, style, autocomplete: 'off', spellcheck: 'false' });
  const initial = input.value;
  let done = false;
  const finish = (save, enter = false) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    const ok = commit === 'always' ? enter || v !== '' : v !== initial.trim();
    if (save && ok && (allowEmpty || v)) onSave(v);
    if (onDone) onDone(input); else input.remove();
  };
  input.addEventListener('pointerdown', (e) => e.stopPropagation()); // Do not trigger dragging or selecting in the diagram or card below
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('dblclick', (e) => e.stopPropagation());
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // Keep typed letters from acting as shortcuts
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true, true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => { if (!awayConfirmationPending(input)) finish(true); });
  input.start = () => { input.focus(); input.select(); };
  return trackWindowDraft(input, () => !done && input.value !== initial);
}

/** Replace an element, such as a button with a name, by an input in place, and put it back afterwards */
export function editInPlace(el, opt) {
  const input = inlineInput({ ...opt, onDone: (i) => { if (i.isConnected) i.replaceWith(el); } });
  input.style.width = Math.max(110, el.getBoundingClientRect().width + 28) + 'px';
  el.replaceWith(input);
  input.start();
  return input;
}
