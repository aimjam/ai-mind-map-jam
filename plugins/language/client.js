// Display language: the selection in the toolbar. The preference is in the screen state (ui.language), so it applies to
// all maps and windows. Its first value comes from "language" in config.json.
import { askConfirm } from '/app/dialog.js';
import { languagePreferences } from '/shared/i18n.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);
const labels = { auto: t('Automatic'), ja: t('日本語'), en: t('English') };

export default function (api) {
  const { S, actions, h, notify, setUI } = api;
  const preference = () => S.ui.language || 'auto';

  /** Switch the language. If a node is being edited, first ask whether to save it. */
  async function change({ target }) {
    const requested = target.value;
    target.value = preference(); // Until the server has saved the new value
    target.disabled = true;
    const draft = actions.editing;
    if (draft) draft.pauseBlur = true;
    try {
      if (draft?.dirty() && !(await askConfirm(t('Change display language'), t('Save the node you are editing and switch the display language?'), t('Save and switch')))) {
        draft.el.focus({ preventScroll: true });
        return;
      }
      if (draft && !(await draft.finish(true, null, { keepEmpty: true }))) return;
      await setUI({ language: requested }, { type: 'language' });
      notify(t('Language setting saved'), 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      if (draft) draft.pauseBlur = false;
      target.disabled = false;
    }
  }

  api.barItem({
    id: 'select', where: 'toolbar-right',
    render: () => h('select', { 'data-testid': 'language', 'data-keep-draft': true, title: t('Display language'), 'aria-label': t('Display language'), onchange: change },
      languagePreferences.map((value) => h('option', { value, selected: value === preference() }, labels[value]))),
  });
}
