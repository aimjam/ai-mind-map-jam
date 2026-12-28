// Runs external programs (browser part)
// - Nodes: a node with PROGRAM_TAG (program names separated by commas) shows ▶ to run them and the state of the last
// run (⏳ ✅ ❌).
// - Context menu: a submenu with all programs that are set to appear there.
// - References tab (plugins/refs/): service('runner') supplies ▶, settings, and approval state for program cards, and
// the sections for programs of this computer
// and for running and past runs. Without the references plugin there is no such tab, only the context menu and ▶ on
// nodes.
// - Before running: if the program is not approved on this computer (new, or its file or settings changed), show its
// details and ask. If set, confirm every run.
// - Status: check list_runs every second while running, otherwise every 5 seconds (plugin_call is not recorded in the
// history). A finished run sends the plugin_runner event.
import { askConfirm, openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { openLocalLink } from '/app/launch.js';
import { openFileDialog } from '/app/filedialog.js';
import { walk, attrDisplay } from '/shared/model.js';
import { service, tagText } from '/app/core.js';
import { openTagPicker } from '/app/pickers.js';
import { PROGRAM_TAG, PROGRAM_TAG_PREFIX } from '/shared/reserved.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
const runnerStateLabels = {
  queued: localized('Queued'),
  running: localized('Running'),
  done: localized('Finished'),
  failed: localized('Failed'),
  timeout: localized('Timed out'),
  stopped: localized('Stopped'),
  interrupted: localized('Interrupted'),
};
const runnerTriggerLabels = {
  button: localized('Node button'),
  menu: localized('Context menu'),
  card: localized('References tab'),
  ai: localized('AI'),
  change: localized('Data change'),
  every: localized('Interval'),
  daily: localized('Daily time'),
};

export default function (api) {
  const { S, h, notify, on, act, call, fmtDate, keyHints } = api;
  const TAG = PROGRAM_TAG;
  api.tagDef({ key: TAG, type: 'text', desc: localized('Show ▶ on the node for programs registered under References. Separate names with commas.') }); // List it in the plugin tags of the tag window and suggest it while typing
  const INPUTS = [['node', localized('This node only')], ['branch', localized('Node and descendants')], ['map', localized('Entire map')], ['none', localized('No input')]];
  const SCOPES = [['map', localized('Entire map')], ['branch', localized('Only this node and its descendants')], ['none', localized('Log only')]];
  const CWDS = [['program', localized('Program folder')], ['data', localized('Map data folder (maps/<map-name>.data/)')]];
  const option = (items, value) => items.find(([id]) => id === value)?.[1] ?? value;
  const STATE = { queued: '⏳', running: '⏳', done: '✅', failed: '❌', timeout: '⌛', stopped: '⏹', interrupted: '⚠' };
  const stateLabel = (state) => STATE[state] ? [STATE[state], runnerStateLabels[state]] : ['', state];
  const TRIGGERS = ['button', 'menu', 'card', 'ai', 'change', 'every', 'daily'];
  const triggerLabel = (trigger) => TRIGGERS.includes(trigger) ? runnerTriggerLabels[trigger] : trigger;

  // ---------- Data: programs and run records ----------
  let programs = null, runs = [], loadedMap = null, timer = null, subs = new Set();
  const tool = (name, args) => api.callTool(name, args);
  // Redraw the references tab and map only when the lists really change. Redrawing at every check would discard
  // fields being edited in the tab.
  let lastSig = '';
  const changed = () => {
    const sig = JSON.stringify([programs, runs, S.ui.map]);
    if (sig === lastSig) return;
    lastSig = sig;
    for (const f of subs) { try { f(); } catch { /* Ignore redraw errors */ } }
    redrawMap();
  };
  let lastMarks = '';
  function redrawMap() {
    const sig = JSON.stringify(marksSig());
    if (sig === lastMarks) return;
    lastMarks = sig;
    api.views.get(S.ui.view)?.render?.();
  }
  let loadingP = false;
  async function loadPrograms() {
    if (loadingP) return;
    loadingP = true;
    try { programs = await tool('list_programs', {}); loadedMap = S.ui.map; } catch { programs = []; loadedMap = S.ui.map; }
    loadingP = false;
    changed();
  }
  async function loadRuns() {
    try { runs = await tool('list_runs', { limit: 60 }); } catch { /* The plugin stopped, or the core is restarting */ }
    changed();
    schedule();
  }
  const active = () => runs.some((r) => r.state === 'queued' || r.state === 'running');
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (document.hidden && !active()) schedule(); else loadRuns(); }, active() ? 1000 : 5000);
  }
  const ensure = () => { if (programs === null || loadedMap !== S.ui.map) loadPrograms(); };
  on('doc', (ch) => { if (!ch || ch.full || ch.top) loadPrograms(); });
  on('ui', (p) => { if (p && 'map' in p) { programs = null; runs = []; loadPrograms(); loadRuns(); } });
  on('events', (e) => {
    if (e?.type !== 'plugin_runner' || !e.detail) return;
    const d = e.detail;
    if (d.map && d.map !== S.ui.map) return;
    // Notify about manual runs, runs by AI agents, runs that returned a notification, and failures. Successful
    // automatic runs stay quiet.
    const quiet = ['change', 'every', 'daily'].includes(d.trigger) && d.state === 'done' && !d.notify && !d.applyError;
    // The dialog shows the result of a test run, so the notification only says that the map did not change
    if (d.test && d.run) { const [icon, label] = stateLabel(d.state); notify(localized('🧪 Test run of “{value1}”: {value2}{value3}. Map data was unchanged.', { value1: (d.program), value2: (icon), value3: (label) }), d.state === 'done' ? 'info' : 'warn'); }
    else if (d.state && d.state !== 'skipped' && d.run && !quiet) {
      const [icon, label] = stateLabel(d.state);
      const msg = d.notify || localized('{icon} “{name}”: {state}', { icon, name: d.program, state: label }) + (d.error && d.state !== 'done' ? `: ${d.error}` : '') + (d.applyError ? localized(' (could not apply results: {value1})', { value1: (d.applyError) }) : d.applied ? localized(' ({value1} changes applied)', { value1: (d.applied.ops) }) : '');
      notify(msg, d.level || (d.state === 'done' && !d.applyError ? 'success' : d.state === 'done' ? 'warn' : 'error'));
    }
    loadRuns(); loadPrograms();
  });
  loadPrograms(); loadRuns();

  // Short name: the file name without its extension. Shown beside ▶ on nodes and usable as a tag value.
  const fileOf = (s) => String(s || '').split(/[\\/]/).pop();
  const shortOf = (p) => fileOf(p.path).replace(/\.[^.]+$/, '');
  const shortName = (v) => fileOf(v).replace(/\.(exe|com|ps1|py|js|mjs|cjs|bat|cmd)$/i, '');
  /** Whether a name, for example a tag value, refers to the program: its ID, name, file name, or short name. */
  const matches = (p, v) => { const s = String(v).trim().toLowerCase(); return [p.id, p.name, fileOf(p.path), shortOf(p)].some((x) => String(x).toLowerCase() === s); };
  const byName = (name) => (programs || []).find((p) => p.id === name || p.name === name) || (programs || []).find((p) => matches(p, name));
  const tagPrograms = (n) => { const v = n.meta?.attrs?.[TAG]; if (v === undefined || v === null || v === true) return []; return String(v).split(/[,、]/).map((x) => x.trim()).filter(Boolean); };
  /** Nodes that show ▶ for the program, because the value of PROGRAM_TAG refers to it. */
  const nodesUsing = (p) => { const out = []; if (S.doc) walk(S.doc.root, (n) => { if (tagPrograms(n).some((v) => matches(p, v))) out.push(n); }); return out; };
  const lastRunOf = (nodeId) => runs.find((r) => r.nodeId === nodeId && !r.test); // Test runs do not appear on the node
  function marksSig() { const out = {}; for (const r of runs) if (r.nodeId && !r.test && !(r.nodeId in out)) out[r.nodeId] = r.state; return [out, (programs || []).map((p) => p.name)]; }

  // ---------- Running ----------
  const sizeCmd = (pv) => [pv.cmd, ...(pv.cmdArgs || [])].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
  const CHECK_ICON = { ok: '✓', info: 'ℹ', warn: '⚠', error: '✕' };
  const checkList = (list) => (list?.length ? h('ul', { class: 'run-checks' }, list.map((c) => h('li', { class: 'lv-' + c.level }, h('span', { class: 'ck' }, CHECK_ICON[c.level] || '・'), c.text))) : null);
  /**
   * Buttons for the program file, as on its card in the references tab: open, folder, edit (internal files), and
   * backups. onEdited is called after an edit is saved.
   */
  function fileButtons(pv, onEdited) {
    const files = service('files'), refs = service('refs');
    const rel = pv.scope === 'internal' ? String(pv.id).replace(/^file:/, '') : null;
    return [
      h('button', { class: 'mini', disabled: !pv.exists, title: localized('Open in a desktop app. If blocked, show the reason.'), onclick: () => openLocalLink(pv.path, { title: pv.name }) }, localized('Open')),
      h('button', { class: 'mini', disabled: !pv.exists, title: localized('Open the containing folder'), onclick: () => act('open_path', { path: pv.path, folder: true }) }, localized('📁 Folder')),
      rel && files?.isText(rel) ? h('button', { class: 'mini', title: localized('Edit the file here. Saving creates a backup and requires approval again before the next run.'), onclick: () => files.edit(rel, { onSaved: onEdited }) }, localized('Edit…')) : null,
      refs?.openBackups ? h('button', { class: 'mini', title: localized('View or restore backups created before edits and deletion'), onclick: () => refs.openBackups({ title: pv.name, path: pv.path, kind: 'file', internal: pv.scope === 'internal' }) }, localized('Backups')) : null,
    ];
  }
  /** Wait for a test run to end by reading the records again. Returns the details of the finished run. */
  async function waitRun(id, limitSec) {
    const until = Date.now() + (limitSec + 15) * 1000;
    while (Date.now() < until) {
      const d = await tool('get_run', { id });
      if (d.state !== 'queued' && d.state !== 'running') return d;
      await new Promise((r) => setTimeout(r, 500));
    }
    return tool('get_run', { id });
  }
  /**
   * Dialog before running: the program, checks made without running, sample of the data, file buttons (open, folder,
   * edit, backups),
   * settings (saving them updates the dialog), test run (runs without writing to the map and shows what a real run
   * would change), and run.
   */
  function openRunDialog(p, id, trigger, pv, autoTest) {
    const body = h('div'), testBox = h('div', { class: 'run-test' });
    let starting = false, testing = false, approving = false, closed = false;
    const row = (label, value) => h('div', { class: 'run-kv' }, h('span', { class: 'muted' }, label), h('span', {}, value));
    const refresh = async () => { if (closed) return; try { pv = await tool('program_preview', { program: p.id, nodeId: id }); } catch (err) { notify(err.message, 'error'); return; } render(); loadPrograms(); };
    const approveFirst = async () => {
      if (pv.approved) return true;
      if (approving) return false;
      approving = true;
      try { await tool('approve_program', { program: p.id }); pv.approved = true; return true; }
      catch (err) { notify(err.message, 'error'); return false; }
      finally { approving = false; }
    };
    const runNow = async () => {
      if (pv.error || starting || testing) return;
      starting = true;
      if (!(await approveFirst())) { starting = false; return; }
      if (closed) return;
      dlg.close();
      await startReal(p, id, trigger);
    };
    const testNow = async () => {
      if (pv.error || starting || testing) return;
      testing = true;
      if (!(await approveFirst())) { testing = false; return; }
      if (closed) return;
      render();
      testBox.replaceChildren(h('p', { class: 'muted' }, localized('🧪 Test run in progress. Map data stays unchanged.')));
      try {
        const r = await tool('run_program', { program: p.id, nodeId: id, confirmed: true, trigger, test: true });
        loadRuns();
        showTest(await waitRun(r.id, pv.run.timeout));
      } catch (err) { testBox.replaceChildren(h('p', { class: 'run-warn' }, err.message)); }
      testing = false;
      await refresh();
    };
    const showTest = (d) => {
      const [icon, label] = stateLabel(d.state);
      // replaceChildren does not accept arrays or null, so flatten and drop empty items
      const parts = (...xs) => xs.flat().filter(Boolean);
      testBox.replaceChildren(...parts(
        h('div', { class: 'ds-title' }, localized('🧪 Test run result: {value1} {value2}', { value1: (icon), value2: (label) }) + (d.ms != null ? localized(' ({value1} sec)', { value1: ((d.ms / 1000).toFixed(1)) }) : '') + localized(' · Map data unchanged')),
        checkList(d.checks),
        d.preview?.length ? [h('div', { class: 'ds-title' }, localized('Preview of changes ({value1})', { value1: (d.preview.length) })), h('ul', { class: 'run-preview' }, d.preview.map((t) => h('li', {}, t)))] : null,
        d.notify ? h('p', { class: 'muted small' }, localized('Program notice: ') + d.notify) : null,
        h('details', { open: !d.preview?.length }, h('summary', {}, localized('Output') + (d.truncated ? localized(' (truncated)') : '')), h('pre', { class: 'run-out' }, d.stdout || localized('(none)'))),
        d.stderr ? h('details', { open: true }, h('summary', {}, localized('Error output')), h('pre', { class: 'run-out err' }, d.stderr)) : null,
        d.result ? h('details', {}, h('summary', {}, localized('Returned result instructions (JSON)')), h('pre', { class: 'run-out' }, d.result)) : null));
    };
    // Layout, consistent with other windows and the references tab:
    // heading and description; program card like that in the references tab (name, type, approval, path, buttons);
    // run details (three main lines with the settings button, and the command, working folder, and data under a
    // "details" section);
    // checks (one line if there are no problems); run, test, and cancel; key hints; result of the test run.
    const short = () => fileOf(pv.path);
    const titleText = () => (pv.approved ? localized('Run “{value1}”', { value1: (short()) }) : localized('Allow “{value1}” to run on this computer?', { value1: (short()) }));
    function render() {
      const need = !pv.approved;
      const hadFocus = body.contains(document.activeElement);
      const title = dlg?.body.querySelector(':scope > .list-row > b');
      if (title) title.textContent = titleText();
      // Button for asking the AI, as on cards in the references tab (from the comments plugin). Only for references,
      // so not for programs of this computer.
      const ai = pv.scope !== 'pc' ? api.targetActionParts({ kind: 'ref', id: pv.id }) : { buttons: [], below: null };
      const issues = (pv.checks || []).filter((c) => c.level === 'warn' || c.level === 'error');
      const infos = (pv.checks || []).filter((c) => c.level === 'info');
      body.replaceChildren(...[ // Flatten arrays and drop null, which replaceChildren does not accept
        pv.description ? h('p', { class: 'muted run-desc' }, pv.description) : null,
        need ? h('p', { class: 'run-warn' }, localized('⚠ {value1}. Approve only if you recognize the program and its contents. Approval is local and resets when the file or settings change. Test runs also require approval.', { value1: (pv.approvalLabel || localized('This computer has no approval for this program')) })) : null,
        // Program card, as in the references tab
        h('div', { class: 'ref-card role-program run-card' },
          h('div', { class: 'list-row' },
            h('span', { class: 'ref-icon' }, '⚙'),
            h('span', { class: 'grow ref-title' }, short()),
            h('span', { class: 'tag run-kind' }, pv.kind),
            h('span', { class: 'muted small' }, pv.scopeLabel)),
          h('div', { class: 'ref-path', title: pv.path }, h('bdi', {}, pv.path)),
          h('div', { class: 'list-row ref-btns' }, fileButtons(pv, refresh), ...ai.buttons),
          ai.below),
        // Run details
        h('div', { class: 'ds-title' }, localized('Run details')),
        row(localized('Source node'), pv.nodeText || localized(' (root)')),
        row(localized('Input data'), option(INPUTS, pv.run.input) + (pv.run.input !== 'none' ? localized(' ({value1} nodes)', { value1: (pv.inputCount) }) : '')),
        row(localized('Where results can apply'), option(SCOPES, pv.run.scope)),
        h('details', { class: 'run-more' }, h('summary', {}, localized('Details (command, working folder, and input)')),
          row(localized('Command'), h('code', { class: 'run-cmd' }, pv.error ? pv.error : sizeCmd(pv))),
          row(localized('Working folder'), h('bdi', {}, pv.cwd)),
          pv.inputSample ? [h('div', { class: 'muted small' }, localized('Input data (JSON)')), h('pre', { class: 'run-out' }, pv.inputSample)] : null),
        // Checks: one line without problems, otherwise only the warnings, with information dimmed
        h('div', { class: 'ds-title' }, localized('Checks')),
        issues.length ? checkList(issues) : checkList([{ level: 'ok', text: localized('No issues found') }]),
        infos.length ? h('div', { class: 'run-infos' }, checkList(infos)) : null,
        h('div', { class: 'btns run-actions' },
          h('button', { disabled: !!pv.error || testing, title: localized('Run the program and preview its results without applying changes. The run is marked 🧪 in history.'), onclick: testNow }, (testing ? localized('🧪 Running test…') : need ? localized('🧪 Allow and test') : localized('🧪 Run test'))),
          need ? h('button', { onclick: async () => { if (await approveFirst()) { notify(localized('Approved. The program has not run yet.'), 'success'); refresh(); } } }, localized('Approve only')) : null,
          h('button', { class: 'run-settings-btn', title: localized('Set arguments, input, confirmation, automatic triggers, and write scope. Saving refreshes this dialog.'), onclick: () => openSettings(pv, { onSaved: refresh }) }, localized('Run settings…')),
          h('button', { onclick: () => dlg.close() }, localized('Cancel')),
          confirmAction(h('button', { disabled: !!pv.error || starting || testing, onclick: runNow }, need ? localized('Approve and run') : localized('▶ Run')))),
        keyHints([['Alt+T', localized('Test run')], ['Esc', localized('Cancel')]])].flat().filter(Boolean));
      if (hadFocus) dlg.w.focus({ preventScroll: true });
    }
    const dlg = openDialog({
      cls: 'run-dialog', title: titleText(), modal: true,
      isBusy: () => starting || testing || approving,
      content: h('div', {}, body, testBox),
      onClose: () => { closed = true; offDoc?.(); },
      onKey: (e) => {
        if (e.altKey && e.key.toLowerCase() === 't' && !e.isComposing && dlg.w.contains(e.target)) { e.preventDefault(); testNow(); return true; }
        return false;
      },
    });
    if (!dlg) return;
    render();
    // Redraw when the map changes, for example after a comment to AI is added, but wait while the user is typing in
    // the dialog
    const offDoc = on('doc', () => {
      if (closed) return;
      const a = document.activeElement;
      if (a && dlg.w.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) return;
      render();
    });
    // Opened from the test button on the card: test at once. If not approved yet, let the user review and press the
    // button, so that nothing is approved silently.
    if (autoTest && pv.approved && !pv.error) testNow();
  }
  /** Start a real run, after confirmation or if none is needed. */
  async function startReal(p, id, trigger) {
    try {
      const r = await tool('run_program', { program: p.id, nodeId: id, confirmed: true, trigger });
      notify(localized('▶ Started “{value1}”', { value1: (p.name) }), 'info');
      runs = [r, ...runs.filter((x) => x.id !== r.id)];
      changed(); schedule();
      loadPrograms();
    } catch (err) { notify(err.message, 'error'); }
  }
  /**
   * Run a program (trigger: button | menu | card). nodeId defaults to the selected node, or the root.
   * test: true opens the dialog and starts a test run at once. If it is approved, has no problems, and needs no
   * confirmation, it runs without the dialog.
   */
  async function run(p, nodeId, trigger = 'card', { test = false } = {}) {
    if (typeof p === 'string') { if (!programs) await loadPrograms(); const q = byName(p); if (!q) { notify(localized('Program “{value1}” was not found. Set its role to Program in References or register it on this computer.', { value1: (p) }), 'error'); return; } p = q; }
    if (!p.exists) { notify(localized('File for “{value1}” was not found: {value2}', { value1: (p.name), value2: (p.path) }), 'error'); return; }
    const id = nodeId ?? (S.ui.selection || [])[0] ?? null;
    let pv;
    try { pv = await tool('program_preview', { program: p.id, nodeId: id }); } catch (err) { notify(err.message, 'error'); return; }
    if (!test && pv.approved && !pv.run.confirm && !pv.error) { await startReal(p, id, trigger); return; }
    openRunDialog(p, id, trigger, pv, test);
  }
  const stop = (r) => tool('stop_run', { id: r.id }).then(() => loadRuns(), (e) => notify(e.message, 'error'));

  // ---------- Details of a run record ----------
  async function openRun(r) {
    let d;
    try { d = await tool('get_run', { id: r.id }); } catch (err) { notify(err.message, 'error'); return; }
    const [icon, label] = stateLabel(d.state);
    openDialog({
      cls: 'run-dialog run-detail', title: localized('{icon} “{name}”: {state}', { icon, name: d.name, state: label }),
      content: h('div', {},
        h('div', { class: 'run-kv' }, h('span', { class: 'muted' }, localized('Trigger')), h('span', {}, `${triggerLabel(d.trigger)} · ${fmtDate(d.at)}` + (d.ms != null ? localized(' · {value1} sec', { value1: ((d.ms / 1000).toFixed(1)) }) : '') + (d.code != null ? localized(' · Exit code {value1}', { value1: (d.code) }) : ''))),
        d.nodeId ? h('div', { class: 'run-kv' }, h('span', { class: 'muted' }, localized('Node')), h('button', { class: 'linklike', onclick: () => { api.select([d.nodeId]); api.emit('cmd', { name: 'focus', id: d.nodeId }); } }, d.nodeText || d.nodeId)) : null,
        h('div', { class: 'run-kv' }, h('span', { class: 'muted' }, localized('Program')), h('code', { class: 'run-cmd' }, d.command || '')),
        d.error ? h('p', { class: 'run-warn' }, d.error) : null,
        d.applied ? h('p', { class: 'muted' }, localized('Applied {value1} program changes to the map.', { value1: (d.applied.ops) })) : null,
        d.applyError ? h('p', { class: 'run-warn' }, localized('Could not apply results: ') + d.applyError) : null,
        h('div', { class: 'ds-title' }, localized('Output') + (d.truncated ? localized(' (truncated)') : '')), h('pre', { class: 'run-out' }, d.stdout || localized('(none)')),
        d.stderr ? [h('div', { class: 'ds-title' }, localized('Error output')), h('pre', { class: 'run-out err' }, d.stderr)] : null,
        h('div', { class: 'btns' }, d.state === 'queued' || d.state === 'running' ? h('button', { onclick: () => stop(d) }, localized('⏹ Stop')) : null)),
    });
  }

  // ---------- Run settings ----------
  function openSettings(p, { onSaved = null } = {}) {
    const cur = { ...p.run, args: [...p.run.args] };
    let msg = h('p', { class: 'run-warn' });
    const sel = (k, list) => h('select', { onchange: (e) => { cur[k] = e.target.value; } }, list.map(([v, l]) => h('option', { value: v, selected: cur[k] === v }, l)));
    const chk = (k, label, title) => h('label', { class: 'ds-check', title: title || '' }, h('input', { type: 'checkbox', checked: !!cur[k], onchange: (e) => { cur[k] = e.target.checked; autoNote(); } }), ' ' + label);
    const txt = (k, ph) => h('input', { type: 'text', value: cur[k] || '', placeholder: ph, oninput: (e) => { cur[k] = e.target.value; } });
    const field = (label, el, help) => h('label', { class: 'field' }, h('span', { class: 'flabel' }, label), el, help ? h('span', { class: 'muted small' }, help) : null);
    const pc = p.scope === 'pc';
    const name = pc ? h('input', { type: 'text', value: p.name }) : null, desc = pc ? h('input', { type: 'text', value: p.description || '' }) : null;
    const args = h('textarea', { rows: 4, value: cur.args.join('\n'), placeholder: localized('One per line, for example {{text}}'), oninput: (e) => { cur.args = e.target.value.split(/\r?\n/); } });
    const note = h('p', { class: 'muted small' });
    const autoNote = () => { note.textContent = cur.confirm ? localized('Confirm every run disables automatic triggers and AI runs.') : localized('Automatic triggers and AI can run without confirmation when enabled.'); };
    autoNote();
    let saving = false, hasDraft = () => false;
    const save = async () => {
      if (saving) return;
      saving = true;
      try {
        await tool('set_program', { program: p.id, run: { ...cur, args: cur.args }, ...(pc ? { name: name.value, description: desc.value } : {}) });
        notify(localized('Saved run settings'), 'success'); dlg.close(); loadPrograms(); onSaved?.();
      } catch (err) { msg.textContent = err.message; }
      finally { saving = false; }
    };
    const dlg = openDialog({
      cls: 'run-dialog', title: localized('Run settings for “{value1}”', { value1: (p.name) }),
      hasDraft: () => hasDraft(), isBusy: () => saving,
      content: h('div', { class: 'run-form' },
        pc ? [field(localized('Display name'), name), field(localized('Description'), desc)] : null,
        field(localized('Arguments (one per line)'), args, localized('Placeholders: {{text}} {{full text}} {{ID}} {{note}} {{link}} {{tag:Owner}} {{map}} {{data folder}} {{input}} (input JSON file) {{result}} (result file)')),
        h('div', { class: 'run-cols' },
          field(localized('Input data (JSON on stdin and in the MINDMAP_INPUT file)'), sel('input', INPUTS)),
          field(localized('Where results can apply'), sel('scope', SCOPES))),
        h('div', { class: 'run-cols' },
          field(localized('Working folder'), sel('cwd', CWDS)),
          field(localized('Timeout (seconds)'), h('input', { type: 'number', min: 5, max: 3600, value: String(cur.timeout), oninput: (e) => { cur.timeout = Number(e.target.value) || 300; } }))),
        chk('confirm', localized('Confirm every run'), localized('Show a confirmation each time you run this program manually')),
        chk('button', localized('Show in the node context menu')),
        chk('ai', localized('Allow AI to run when Confirm every run is off')),
        h('div', { class: 'ds-title' }, localized('Automatic triggers (open map only)')),
        h('div', { class: 'run-cols' },
          field(localized('When data changes'), txt('when', localized('Example: Progress=Done')), localized('Run when a node starts matching a tag condition. Examples: Progress=Done,Complete or Progress!=Done. Use Due date to match when that tag is added.')),
          field(localized('Interval'), txt('every', localized('Example: 30m / 2h')), localized('At least one minute')),
          field(localized('Daily time'), txt('daily', localized('Example: 09:00')))),
        note, msg,
        h('div', { class: 'btns' }, h('button', { onclick: () => dlg.close() }, localized('Cancel')), confirmAction(h('button', { onclick: save }, localized('Save')))),
        h('details', { class: 'run-help' }, h('summary', {}, localized('How to return results to the map')),
          h('p', { class: 'muted small' }, localized('Return JSON by writing the MINDMAP_RESULT file, printing a line starting with @mindmap, or printing only the JSON. Changes apply as one operation. Press Ctrl+Z to undo a manual run.')),
          h('pre', { class: 'run-out' }, localized('{\n  "node": { "attrs": { "Count": 3 }, "note": "Work note" },\n  "children": ["Child 1", { "text": "Child 2", "tags": ["⭐"] }],\n  "ops": [{ "tool": "set_meta", "args": { "id": "target-id", "attrs": { "Progress": "Done" } } }],\n  "notify": "Finished"\n}')),
          h('p', { class: 'muted small' }, localized('Tools available to ops: add_node / add_outline / update_node / set_meta / delete_node / move_node / sort_children / set_collapsed / add_relation / create_group / define_attr. See plugins/runner/samples/ for examples.')))),
    });
    const inputValue = (el) => el.type === 'checkbox' ? el.checked : el.value;
    const initial = Array.from(dlg.w.querySelectorAll('.run-form input, .run-form textarea, .run-form select'), (el) => [el, inputValue(el)]);
    hasDraft = () => initial.some(([el, value]) => inputValue(el) !== value);
  }

  // ---------- Parts for the references tab ----------
  const statusLine = (p) => {
    const last = runs.find((r) => r.program === p.id && !r.test);
    const [icon, label] = last ? stateLabel(last.state) : [];
    return h('div', { class: 'muted run-status' },
      p.approved ? h('span', { class: 'run-ok', title: localized('Approved on this computer') }, localized('✓ Approved')) : h('span', { class: 'run-need', title: localized('Click ▶ to review the program and approve it') }, '⚠ ' + (p.approvalLabel || localized('Needs approval'))),
      ` · ${p.kind}`, p.run.confirm ? localized(' · Confirm every run') : localized(' · No confirmation'), !p.run.confirm && p.run.ai ? localized(' · AI allowed') : '',
      p.run.when ? localized(' · Change “{value1}”', { value1: (p.run.when) }) : '', p.run.every ? localized(' · Every {value1}', { value1: (p.run.every) }) : '', p.run.daily ? localized(' · Daily at {value1}', { value1: (p.run.daily) }) : '',
      last ? [localized(' · Last: '), h('button', { class: 'linklike', title: localized('View details'), onclick: () => openRun(last) }, `${icon}${label} ${fmtDate(last.endedAt || last.at)}`)] : null);
  };
  /** Buttons and lines added to a program card in the references tab. */
  function cardParts(ref) {
    ensure();
    const p = (programs || []).find((x) => x.id === ref.id);
    if (!p) return { buttons: [], below: null };
    return {
      buttons: [
        h('button', { class: 'mini run-play', disabled: !p.exists, title: localized('Run on the selected node or on the root when nothing is selected'), onclick: () => run(p, undefined, 'card') }, p.running ? localized('⏳ Running') : localized('▶ Run')),
        h('button', { class: 'mini', disabled: !p.exists, title: localized('Test the program and preview the results without applying changes'), onclick: () => run(p, undefined, 'card', { test: true }) }, localized('🧪 Test')),
        h('button', { class: 'mini', title: localized('Arguments, input, confirmation, automatic triggers, and write scope'), onclick: () => openSettings(p) }, localized('Run settings…')),
      ],
      below: [statusLine(p), usersLine(p)],
    };
  }
  /** Line on the card with the nodes that show ▶ for it. Click one to go there. */
  function usersLine(p) {
    const list = nodesUsing(p);
    return h('div', { class: 'muted ref-users' }, list.length
      ? [localized('Nodes with a ▶ button: '), list.map((n, i) => [i ? ', ' : '', h('button', { class: 'linklike', title: localized('Go to this node'), onclick: () => { api.select([n.id]); api.emit('cmd', { name: 'focus', id: n.id }); } }, String(n.text || localized('(no text)')).split('\n')[0])])]
      : localized('No nodes have a ▶ button. Set “{value1}” to “{value2}” on a node to show “▶ {value3}”.', { value1: (TAG), value2: (shortOf(p)), value3: (shortOf(p)) }));
  }
  /** Card of a program for this computer, like a reference card. */
  function pcCard(p) {
    return h('div', { class: 'ref-card role-program' + (p.exists ? '' : ' missing') },
      h('div', { class: 'list-row' },
        h('span', { class: 'ref-icon' }, '⚙'),
        h('button', { class: 'linklike grow ref-title', title: localized('Click to edit the display name, description, or settings'), onclick: () => openSettings(p) }, p.name),
        h('button', { class: 'mini', title: localized('Unregister the program and keep its file'), onclick: async () => {
          if (await askConfirm(localized('Unregister program'), localized('Unregister “{value1}” from this computer?\nThe file will stay on disk.', { value1: (p.name) }), localized('Unregister'))) {
            tool('remove_pc_program', { id: p.id }).then(loadPrograms, (e) => notify(e.message, 'error'));
          }
        } }, '×')),
      p.description ? h('div', { class: 'ref-desc auto' }, p.description) : null,
      h('div', { class: 'ref-path', title: p.path }, h('bdi', {}, p.path)),
      p.exists ? null : h('div', { class: 'ref-warn' }, localized('⚠ The program file may have moved or been deleted. You can save its settings. To run it, restore the file first.')),
      h('div', { class: 'list-row ref-btns' },
        h('span', { class: 'grow' }),
        ...cardParts(p).buttons,
        h('button', { class: 'mini', disabled: !p.exists, title: localized('Open the containing folder'), onclick: () => act('open_path', { path: p.path, folder: true }) }, localized('📁 Folder'))),
      statusLine(p), usersLine(p));
  }
  async function addPc() {
    const items = await openFileDialog({ title: localized('Choose a program for this computer'), note: localized('Select a program (.exe, .ps1, .py, .js, .bat, or .cmd) for any map. Registration is saved on this computer outside Git.'), ok: localized('Register') });
    for (const it of items || []) { try { await tool('add_pc_program', { path: it.path }); notify(localized('Registered “{value1}”', { value1: (it.path.split(/[\\/]/).pop()) }), 'success'); } catch (err) { notify(err.message, 'error'); } }
    loadPrograms();
  }
  async function openRunnerSettings() {
    let s;
    try { s = await tool('runner_settings', {}); } catch (err) { notify(err.message, 'error'); return; }
    const par = h('input', { type: 'number', min: 1, max: 10, value: String(s.maxParallel) }), py = h('input', { type: 'text', value: s.python });
    const initialPar = par.value, initialPy = py.value;
    let saving = false;
    const save = async () => {
      if (saving) return;
      saving = true;
      try { await tool('runner_settings', { maxParallel: Number(par.value), python: py.value }); notify(localized('Saved'), 'success'); dlg.close(); }
      catch (err) { notify(err.message, 'error'); }
      finally { saving = false; }
    };
    const dlg = openDialog({
      cls: 'run-dialog', title: localized('Run settings for this computer'),
      hasDraft: () => par.value !== initialPar || py.value !== initialPy, isBusy: () => saving,
      content: h('div', { class: 'run-form' },
        h('label', { class: 'field' }, h('span', { class: 'flabel' }, localized('Concurrent runs (additional runs queue)')), par),
        h('label', { class: 'field' }, h('span', { class: 'flabel' }, localized('Python executable for .py files')), py, h('span', { class: 'muted small' }, localized('Example: python, py, or C:\\Python312\\python.exe'))),
        h('div', { class: 'btns' }, h('button', { onclick: () => dlg.close() }, localized('Cancel')),
          confirmAction(h('button', { onclick: save }, localized('Save'))))),
    });
  }
  /** Sections below the references tab: programs of this computer, and running and past runs. */
  function sections() {
    ensure();
    const pcs = (programs || []).filter((p) => p.scope === 'pc');
    const recent = runs.slice(0, 15);
    return [
      h('h3', { class: 'ref-h role-program', title: localized('Programs available to any map on this computer. Saved outside Git.') }, localized('Programs on this computer ({value1})', { value1: (pcs.length) }), h('span', { class: 'ref-help' }, localized('Available to any map')),
        h('button', { class: 'mini ref-h-btn', title: localized('Choose a program file to register'), onclick: addPc }, localized('+ Add'))),
      pcs.length ? pcs.map(pcCard) : h('p', { class: 'muted' }, localized('No programs registered. For a map-specific program, set the file’s role to Program in References.')),
      h('h3', { class: 'ref-h role-program' }, localized('Run history ({value1} active)', { value1: (runs.filter((r) => r.state === 'queued' || r.state === 'running').length) }),
        h('button', { class: 'mini ref-h-btn', title: localized('Set concurrent run limit and Python executable'), onclick: openRunnerSettings }, localized('Settings…'))),
      recent.length ? h('div', { class: 'run-list' }, recent.map((r) => {
        const [icon, label] = stateLabel(r.state);
        const live = r.state === 'queued' || r.state === 'running';
        return h('div', { class: 'run-row' + (live ? ' live' : '') },
          h('span', { class: 'run-icon', title: label }, icon),
          h('button', { class: 'linklike grow', title: localized('View details, output, and errors'), onclick: () => openRun(r) }, r.test ? '🧪 ' : '', r.name, r.test ? h('span', { class: 'muted' }, localized(' (test)')) : null, r.nodeText ? h('span', { class: 'muted' }, ` ← ${r.nodeText}`) : null),
          h('span', { class: 'muted small', title: triggerLabel(r.trigger) }, `${fmtDate(r.endedAt || r.at)}${r.ms != null ? localized(' {value1} sec', { value1: ((r.ms / 1000).toFixed(1)) }) : ''}`),
          live ? h('button', { class: 'mini', onclick: () => stop(r) }, '⏹') : null);
      })) : h('p', { class: 'muted' }, localized('No runs yet.')),
    ];
  }
  /**
   * Short facts sent with a comment to AI about a program: current run settings, latest run and test run, location of
   * the guide, and steps. Kept to a few lines.
   */
  function aiBrief(id) {
    const p = (programs || []).find((x) => x.id === id);
    if (!p) return [];
    const r = p.run;
    const auto = [r.when && localized('Change “{value1}”', { value1: (r.when) }), r.every && localized('Every {value1}', { value1: (r.every) }), r.daily && localized('Daily at {value1}', { value1: (r.daily) })].filter(Boolean).join(' · ');
    const L = [localized('Run settings: Input={value1} / Write scope={value2} / Arguments={value3} / Confirm every run={value4} / AI={value5}{value6} / Approval={value7}', { value1: (option(INPUTS, r.input)), value2: (option(SCOPES, r.scope)), value3: (r.args.length ? r.args.join(' ') : localized('None')), value4: (r.confirm ? 'ON' : 'OFF'), value5: (r.ai && !r.confirm ? localized('Allowed') : localized('Disallowed')), value6: (auto ? localized(' / Automatic=') + auto : ''), value7: (p.approved ? localized('Approved') : p.approvalLabel || localized('Unapproved')) })];
    const fmt = (x) => { const [icon, st] = stateLabel(x.state); return `${icon} ${st} (${fmtDate(x.endedAt || x.at)})` + (x.error && x.state !== 'done' ? `: ${String(x.error).slice(0, 120)}` : '') + (x.applyError ? localized(' Could not apply results: {value1}', { value1: (String(x.applyError).slice(0, 120)) }) : '') + ` → plugin_call runner.get_run {"id":"${x.id}"}`; };
    const last = runs.find((x) => x.program === id && !x.test), lastTest = runs.find((x) => x.program === id && x.test);
    if (last) L.push(localized('Last run: ') + fmt(last));
    if (lastTest) L.push(localized('Last test run: ') + fmt(lastTest));
    L.push(localized('Read plugins/runner/README.md before writing or editing a program. Changes to the file or settings require new approval on this computer. Verify with a test run.'));
    return L;
  }
  api.service('runner', {
    aiBrief,
    get role() { return ['program', localized('Program'), localized('Executable or script for External programs. Click ▶ to run it, or use Run settings… to configure arguments and triggers.')]; },
    cardParts, sections, run,
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); },
  });

  // ---------- Nodes: ▶ and state in the chip of PROGRAM_TAG, and the context menu ----------
  // The ordinary chip (and those of other tags with the same prefix) is hidden and replaced by a mark after the chips
  // that looks the same (class tag, color --tc).
  // Clicking its name opens the tag window at that tag, as usual. It follows the display rules and the tags toggle in
  // the toolbar.
  api.hideTags({ id: 'runner-tags', match: (k) => k.startsWith(PROGRAM_TAG_PREFIX) }); // ui-rule-ok: T2 replaces the ordinary chip with one that looks the same and has ▶ (follows the display rules)
  // The value can hold several names separated by commas, so keep an ordinary text field instead of a select
  const stopEv = (e) => e.stopPropagation();
  const showChip = (n) => {
    if (!tagPrograms(n).length || api.displaySettings().tags === false) return false;
    try { return !!attrDisplay(S.doc, TAG, n.meta.attrs[TAG], api.nodeCtx(n.id)); } catch { return true; }
  };
  const openEditor = (e, n) => {
    e.stopPropagation();
    const anchor = e.currentTarget.closest('[data-id]') || e.currentTarget;
    if (!(S.ui.selection || []).includes(n.id) || S.ui.selection.length > 1) api.select([n.id]);
    openTagPicker(anchor, { focusKey: TAG });
  };
  const stateBtn = (last) => { const st = stateLabel(last.state); return h('button', { class: 'run-state', title: localized('“{value1}” {value2} ({value3}). Click for details.', { value1: (last.name), value2: (st[1]), value3: (fmtDate(last.endedAt || last.at)) }), onpointerdown: stopEv, onclick: (e) => { e.stopPropagation(); openRun(last); } }, st[0]); };
  api.decorate({
    id: 'run-mark', where: 'marks',
    match: (n) => tagPrograms(n).length > 0 || runs.some((r) => r.nodeId === n.id && (r.state === 'queued' || r.state === 'running')),
    key: (n) => { const l = lastRunOf(n.id); return [showChip(n), api.tagColor(TAG), tagText(TAG)].join('|') + '|' + tagPrograms(n).map((v) => { const p = byName(v); return p ? p.id + ':' + p.description + ':' + p.approved : '?' + v; }).join(',') + '|' + (l ? l.id + l.state : ''); },
    render: (n) => {
      const last = lastRunOf(n.id), names = tagPrograms(n);
      const live = last && (last.state === 'queued' || last.state === 'running');
      if (!showChip(n)) return live ? h('span', { class: 'run-mark' }, stateBtn(last)) : null; // Show ⏳ during a run even if the chip is hidden
      const label = tagText(TAG);
      return h('span', { class: 'tag run-tag', 'data-key': TAG, style: { '--tc': api.tagColor(TAG) }, title: localized('{value1}: {value2}. Click the name to edit the tag.', { value1: (TAG), value2: (names.join(', ')) }),
        onpointerdown: stopEv, onmousedown: stopEv, ondblclick: stopEv, onclick: (e) => openEditor(e, n) },
        h('span', { class: 'run-tag-label' }, label),
        names.map((name) => {
          const p = byName(name);
          const title = p ? `${shortOf(p)} (${p.kind} · ${p.scopeLabel})` + (p.description ? '\n' + p.description : '') + `\n${p.path}` + (p.approved ? '' : localized('\n⚠ Approval is required on this computer. Click to review.')) + localized('\nClick to run')
            : localized('“{value1}” is unregistered. Set its role to Program in References or register it on this computer.', { value1: (name) });
          return h('button', { class: 'run-play-mark' + (p ? '' : ' missing'), title, onclick: (e) => { e.stopPropagation(); run(name, n.id, 'button'); } }, '▶ ' + (p ? shortOf(p) : shortName(name)));
        }),
        last ? stateBtn(last) : null);
    },
  });
  // Submenu for running programs: hovering opens the list beside the context menu (sub of the app menu)
  api.menuItem({
    id: 'run', label: localized('Run a program'),
    when: () => (programs || []).some((p) => p.run.button),
    sub: (n) => (programs || []).filter((p) => p.run.button).map((p) => ({
      label: `${p.approved ? '▶' : '⚠'} ${shortOf(p)} (${p.kind})${p.description ? '　' + p.description.slice(0, 30) + (p.description.length > 30 ? '…' : '') : ''}`,
      run: () => run(p, n.id, 'menu'),
    })),
  });

  // ---------- Styles ----------
  document.getElementById('runner-style')?.remove();
  document.head.append(h('style', { id: 'runner-style' }, `
.run-mark { display: inline-flex; gap: 2px; align-items: center; vertical-align: middle; }
.run-mark .run-state, .run-tag .run-state { border: none; background: none; padding: 0 1px; font-size: 11px; line-height: 14px; cursor: pointer; color: inherit; }
/* Program tag chip: same look as other chips (.tag, tag color --tc). The ▶ button matches the value part (.tag b). */
.tag.run-tag { cursor: pointer; padding-right: 3px; }
.tag.run-tag .run-play-mark { font: inherit; font-weight: 700; line-height: 14px; padding: 0 5px; border-radius: 6px; cursor: pointer; color: inherit;
  border: 1px solid transparent; background: color-mix(in srgb, var(--tc) 24%, var(--panel)); }
.tag.run-tag .run-play-mark:hover { background: color-mix(in srgb, var(--tc) 40%, var(--panel)); border-color: color-mix(in srgb, var(--tc) 60%, var(--panel)); }
.tag.run-tag .run-play-mark.missing { font-weight: 400; background: none; border: 1px dashed color-mix(in srgb, var(--tc) 45%, var(--panel)); opacity: .75; }
/* Mix the program color with the theme background and muted text so it is no stronger than other role colors. */
.ref-card.role-program { border-left-color: color-mix(in srgb, var(--warn) 30%, var(--line)); }
.ref-h.role-program { color: color-mix(in srgb, var(--warn-text) 35%, var(--muted)); }
.ref-card .run-status { font-size: 10.5px; margin-top: 2px; }
.ref-card .run-status .run-ok { color: color-mix(in srgb, var(--ok-text) 45%, var(--muted)); }
.ref-card .run-status .run-need { color: color-mix(in srgb, var(--warn-text) 40%, var(--muted)); }
.ref-card .run-play { color: color-mix(in srgb, var(--ok-text) 50%, var(--text)); }
.run-list { border: 1px solid var(--line); border-radius: 6px; padding: 2px 4px; margin: 4px 0; }
.run-row { display: flex; align-items: center; gap: 5px; padding: 2px 0; border-bottom: 1px solid var(--line-soft); font-size: 11.5px; }
.run-row:last-child { border-bottom: none; } .run-row.live { background: color-mix(in srgb, var(--warn) 8%, var(--panel)); }
.run-row .linklike { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.run-row .small, .run-form .small { font-size: 10.5px; }
.run-dialog { width: min(640px, 92vw); max-height: 86vh; overflow: auto; }
.run-dialog .run-kv { display: grid; grid-template-columns: 9em 1fr; gap: 6px; font-size: 12px; padding: 2px 0; align-items: baseline; }
.run-dialog .run-kv > span:last-child { overflow-wrap: anywhere; }
.run-dialog .run-cmd { font-size: 11.5px; overflow-wrap: anywhere; white-space: pre-wrap; }
.run-dialog .run-warn { color: var(--warn-text); background: var(--warn-bg); border: 1px solid var(--warn-line); border-radius: 6px; padding: 5px 8px; font-size: 12px; }
.run-dialog .run-warn:empty { display: none; } /* Save error: no box while it is empty */
.run-dialog .run-out { max-height: 260px; overflow: auto; font-size: 11.5px; background: var(--bg-subtle); border: 1px solid var(--line); border-radius: 6px; padding: 6px; white-space: pre-wrap; overflow-wrap: anywhere; margin: 2px 0 8px; }
.run-dialog .run-out.err { color: var(--danger-text); }
.run-form .run-cols { display: flex; gap: 10px; flex-wrap: wrap; } .run-form .run-cols > .field { min-width: 160px; }
.run-form textarea { font-family: var(--mono, monospace); font-size: 12px; }
.run-form .ds-check { display: block; margin: 3px 0; font-size: 12px; }
.run-help summary { cursor: pointer; font-size: 12px; color: var(--muted); margin-top: 6px; }
/* Confirmation: check and test results, with theme colors softened by the muted text color */
.run-dialog .run-checks { list-style: none; margin: 2px 0 6px; padding: 0; font-size: 12px; }
.run-dialog .run-checks li { display: flex; gap: 6px; padding: 1px 0; align-items: baseline; }
.run-dialog .run-checks .ck { flex: none; width: 1.2em; text-align: center; font-weight: 700; }
.run-dialog .run-checks .lv-ok .ck { color: color-mix(in srgb, var(--ok-text) 70%, var(--muted)); }
.run-dialog .run-checks .lv-info .ck { color: var(--muted); }
.run-dialog .run-checks .lv-warn { color: color-mix(in srgb, var(--warn-text) 70%, var(--text)); }
.run-dialog .run-checks .lv-error { color: var(--danger-text); }
.run-dialog .run-preview { margin: 2px 0 6px; padding-left: 18px; font-size: 12px; }
.run-dialog .run-desc { margin: -2px 0 8px; font-size: 12px; }
.run-dialog .run-card { margin: 4px 0 10px; }
.run-dialog .run-card .ref-title { font-size: 13px; }
.run-dialog .run-card .run-kind { --tc: var(--muted); }
.run-dialog .run-sec-h { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; }
.run-dialog .ds-title { margin: 8px 0 3px; font-size: 11.5px; font-weight: 700; color: var(--text-sub); } /* Same as headings on the Display tab */
.run-dialog .run-sec-h .ds-title { margin: 0; }
.run-dialog .run-kv { grid-template-columns: 8em 1fr; padding: 1px 0 1px 4px; }
.run-dialog .run-more { margin: 2px 0 0 4px; }
.run-dialog .run-more .run-kv { padding-left: 0; }
.run-dialog .run-infos .run-checks { color: var(--muted); font-size: 11.5px; margin-top: -2px; }
.run-dialog .run-actions { margin-top: 12px; }
.run-dialog .run-actions .run-settings-btn { margin-left: 10px; }
.run-dialog details summary { cursor: pointer; font-size: 12px; color: var(--muted); margin: 4px 0 2px; }
.run-dialog .run-test { border-top: 1px solid var(--line); margin-top: 8px; padding-top: 4px; }
.run-dialog .run-test:empty { display: none; }
`));
  return () => { clearTimeout(timer); document.getElementById('runner-style')?.remove(); };
}
