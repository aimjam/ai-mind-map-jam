// Shared keyboard rules for single-line / multiline editors (node text, notes, AI Hearing).
// Single-line: Enter confirms, Shift+Enter / Alt+Enter inserts a line break and switches to multiline mode.
// Multiline: Enter inserts a line break, Tab inserts a tab, Ctrl+Enter confirms.
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

export function insertPlainText(el, text) {
  if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) {
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    el.setRangeText(text, start, end, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  document.execCommand('insertText', false, text);
}

/**
 * Handle Enter / Shift+Enter / Alt+Enter / Ctrl+Enter / Tab / Esc for a single-line/multiline field.
 * Returns true if the key was handled.
 */
export function handleLineEditKey(e, { longMode = false, setLong, onConfirm, onCancel, onTab, composing = false, stop = true } = {}) {
  if (stop) e.stopPropagation();
  if (composing || e.isComposing || e.keyCode === 229) return false;
  const target = e.currentTarget || e.target;
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    onConfirm?.();
    return true;
  }
  if (e.key === 'Enter' && (e.shiftKey || e.altKey || longMode)) {
    e.preventDefault();
    insertPlainText(target, '\n');
    setLong?.(true);
    return true;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    onConfirm?.();
    return true;
  }
  if (e.key === 'Escape' && onCancel) {
    e.preventDefault();
    onCancel();
    return true;
  }
  if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
    if (longMode) {
      e.preventDefault();
      insertPlainText(target, '\t');
      return true;
    }
    if (onTab) {
      e.preventDefault();
      onTab(e.shiftKey);
      return true;
    }
  }
  return false;
}

/**
 * Build key hint rows matching node text and note editors. confirmKey: false leaves out the confirm key, for windows that
 * show it beside their button.
 */
export function lineEditHints(longMode, {
  confirmKey = null,
  confirmAction = null,
  cancelLabel = null,
  tabSingle = null,
  extra = [],
} = {}) {
  const act = confirmAction || localized('Confirm');
  const ck = confirmKey || localized('Ctrl+Enter / click outside');
  const primary = longMode
    ? [['Enter / Shift+Enter / Alt+Enter', localized('Insert a line break')], [tabSingle ? 'Tab / Shift+Tab' : 'Tab', localized('Insert a tab')]]
    : [['Enter', act], ['Shift+Enter / Alt+Enter', localized('Insert a line break and switch to multiline editing')], ...(tabSingle ? [['Tab / Shift+Tab', tabSingle]] : [])];
  const common = [...(confirmKey === false ? [] : [[ck, act]]), ...(cancelLabel === false ? [] : [['Esc', cancelLabel || localized('Cancel')]]), ...extra];
  return [...primary, ...common];
}
