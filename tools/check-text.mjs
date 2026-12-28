// Checks English source text, its translation tables and the documents kept in both languages.
// node tools/check-text.mjs           check everything
// node tools/check-text.mjs --tables  check only the tables
// node tools/check-text.mjs --all     list every issue and unused row
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { ancestor } from 'acorn-walk';
import { CONDITIONS, ROLES } from '../shared/text-table.js';

const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const word = /\p{L}{2}/u;
/** Placeholders to fill in. Words in double braces, such as {{text}} in help on templates, are part of the text. */
const placeholders = (text) => [...new Set(text.replace(/(?<!\{)\{\{[A-Za-z_]\w*\}\}(?!\})/g, '').match(/\{[A-Za-z_]\w*\}/g))].sort().join(' ');
const pluginOf = (file) => /^plugins\/([^/]+)\//.exec(file)?.[1];

/** Files that contain Japanese by design. */
const japaneseFiles = new Set([
  'shared/brand.json', // name, reading and tagline of the app
  'shared/reserved.js', // names in map data and AI messages
  'app/yomi.js', // readings for menu search
  'app/index.html', 'server/recovery.html', // startup and recovery text, in both languages, must work without the tables
]);
const skipped = /\/(?:locales|vendor)\//;
/** Developer documents. Japanese names used as data may appear only in code spans and blocks. */
const documents = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'docs/CHANGELOG.md', 'docs/DATA_FORMAT.md', 'docs/EXTERNAL_AGENT.md', 'docs/UI_RULES.md', 'plugins/README.md', 'plugins/runner/README.md'];

/** A personal copy of the app: its own guide docs/LOCAL.md exists. The changelog, README, start scripts and site there belong to its owner. */
const isPersonal = (root) => existsSync(path.join(root, 'docs/LOCAL.md'));

export function trackedSources(root) {
  const git = spawnSync('git', ['ls-files', '-z', '--', 'app', 'shared', 'server', 'plugins'], { cwd: root, windowsHide: true, encoding: 'utf8' });
  if (git.error || git.status !== 0) throw new Error('Cannot list tracked source files', { cause: git.error || git.stderr });
  return git.stdout.split('\0').filter((file) => /\.(?:m?js|css|html|json)$/.test(file) && !skipped.test(file) && existsSync(path.join(root, file))).sort();
}

export function readTables(root) {
  const plugins = readdirSync(path.join(root, 'plugins')).sort().map((name) => [name, 'plugins/' + name + '/locales/table.json']);
  return new Map([['shared', 'shared/locales/table.json'], ...plugins].filter(([, file]) => existsSync(path.join(root, file)))
    .map(([area, file]) => [area, { file, rows: JSON.parse(readFileSync(path.join(root, file), 'utf8')) }]));
}

/** Check rows, conditions and placeholders. */
export function auditTables(tables, languages = ['ja']) {
  const issues = [], ids = new Set();
  for (const { file, rows } of tables.values()) {
    const seen = new Set();
    for (const { en, enOne, when = [], ...columns } of rows) {
      const issue = (type) => issues.push({ type, file, text: en });
      if (typeof en !== 'string' || !en.trim()) { issue('empty-text'); continue; }
      if (seen.has(en)) issue('duplicate-text');
      seen.add(en);
      const variants = languages.map((language) => columns[language]);
      const conditions = new Set();
      for (const entry of when) {
        const place = CONDITIONS.filter((name) => entry[name] !== undefined).map((name) => name + '=' + entry[name]).join(' ');
        if (!place) issue('missing-condition');
        if (entry.role !== undefined && !ROLES.includes(entry.role)) issue('unknown-role');
        if (conditions.has(place)) issue('duplicate-condition');
        conditions.add(place);
        if (entry.id !== undefined) { if (ids.has(entry.id)) issue('duplicate-id'); ids.add(entry.id); }
        const texts = languages.filter((language) => entry[language] !== undefined).map((language) => entry[language]);
        if (!texts.length) issue('missing-translation');
        variants.push(...texts);
      }
      for (const text of variants) {
        if (typeof text !== 'string' || !text.trim()) issue('missing-translation');
        else if (placeholders(text) !== placeholders(en)) issue('different-placeholders');
      }
      if (enOne !== undefined && (!enOne.trim() || placeholders(enOne) !== placeholders(en))) issue('different-placeholders');
    }
  }
  return issues;
}

// Places where a plain string is shown to people and must go through t().
const labelFields = new Set(['title', 'placeholder', 'label', 'aria-label', 'alt', 'textContent', 'innerText']);
/** Names and file paths that are the same in every language. */
const sameText = /^[\s✓-]*(?:ON|OFF|ID|Markdown|maps\/ \.data\/|\.json)\s*$/;
const labelCalls = new Map([['h', 2], ['setText', 1], ['setAttr', 2], ['notify', 0], ['askConfirm', 0], ['askYesNo', 0], ['alert', 0], ['confirm', 0], ['createTextNode', 0], ['localizedError', 0]]);
const oneLabel = new Set(['notify', 'setText', 'setAttr']); // The arguments after the text are fixed names
const nameOf = (node) => node?.name ?? node?.value ?? node?.property?.name ?? node?.property?.value;
const isStyle = (call) => nameOf(call.callee) === 'h' && ['style', 'code', 'kbd'].includes(call.arguments[0]?.value);

function isLabel(parents) {
  for (let i = parents.length - 1; i > 0; i--) {
    const node = parents[i], parent = parents[i - 1];
    if (parent.type === 'Property') return parent.value === node && labelFields.has(nameOf(parent.key));
    if (parent.type === 'AssignmentExpression') return parent.right === node && labelFields.has(nameOf(parent.left));
    if (parent.type === 'CallExpression') {
      const from = labelCalls.get(nameOf(parent.callee)), index = parent.arguments.indexOf(node);
      if (from === undefined || index < from || isStyle(parent)) return false;
      return !oneLabel.has(nameOf(parent.callee)) || index === from;
    }
    if (parent.type === 'ConditionalExpression' && parent.test === node) return false;
    if (!['ConditionalExpression', 'LogicalExpression', 'TemplateLiteral', 'ArrayExpression'].includes(parent.type)
      && !(parent.type === 'BinaryExpression' && parent.operator === '+')) return false;
  }
  return false;
}

const blank = (text) => text.replace(/[^\n]/g, ' ');

/** Check calls, untranslated labels and leftover Japanese in source files. */
export function auditSources(sources, tables) {
  const issues = [], used = new Set(), ids = new Set();
  const texts = new Map([...tables].map(([area, { rows }]) => [area, new Set(rows.map(({ en }) => en))]));
  for (const [file, source] of sources) {
    const issue = (type, line, text) => issues.push({ type, file, line, text });
    const areas = [pluginOf(file), 'shared'].filter((area) => texts.has(area));
    const find = (text) => {
      const area = areas.find((name) => texts.get(name).has(text));
      if (area) used.add(area + '\0' + text);
      return area !== undefined;
    };
    const checkComment = (text, line) => { if (japanese.test(text)) issue('japanese-comment', line, text.trim().slice(0, 120)); };
    const findJapanese = (text) => {
      if (!japaneseFiles.has(file)) text.split('\n').forEach((line, index) => {
        if (japanese.test(line)) issue('japanese-text', index + 1, line.trim().slice(0, 120));
      });
    };
    if (/^plugins\/[^/]+\/plugin\.json$/.test(file)) {
      const { name, description } = JSON.parse(source);
      for (const text of [name, description]) if (text && !find(text)) issue('missing-text', 1, text);
      continue;
    }
    if (!/\.m?js$/.test(file)) {
      findJapanese(source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (text, start) => { checkComment(text, source.slice(0, start).split('\n').length); return blank(text); }));
      continue;
    }
    let remaining = source;
    const hide = (start, end) => { remaining = remaining.slice(0, start) + blank(source.slice(start, end)) + remaining.slice(end); };
    const syntax = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true,
      onComment: (_block, text, start, end, from) => { checkComment(text, from.line); hide(start, end); } });
    const translators = new Map([['t', 't'], ['tn', 'tn']]), calls = [], labels = [];
    let local = false;
    ancestor(syntax, {
      VariableDeclarator({ id, init }) {
        if (init?.type !== 'CallExpression' || init.callee.name !== 'textFor' || id.type !== 'ObjectPattern') return;
        const [arg] = init.arguments;
        local ||= arg?.type === 'MemberExpression' && arg.object.type === 'MetaProperty' && arg.property.name === 'url';
        if (!id.properties.some(({ key, value }) => key.name === 't' && value.name === 't')) translators.delete('t');
        for (const { key, value } of id.properties) translators.set(value.name, key.name);
      },
    });
    ancestor(syntax, {
      CallExpression(node) { if (translators.has(node.callee.name)) calls.push(node); },
      Literal(node, _state, parents) { if (typeof node.value === 'string' && word.test(node.value) && isLabel(parents)) labels.push([node, node.value]); },
      TemplateLiteral(node, _state, parents) {
        const text = node.quasis.map(({ value }) => value.cooked).join(' ');
        if (word.test(text) && isLabel(parents)) labels.push([node, text]);
      },
    });
    for (const [node, text] of labels) if (!japanese.test(text) && !sameText.test(text) && !(file.startsWith('server/') && /^[a-z-]+$/.test(text))) issue('direct-label', node.loc.start.line, text.trim().slice(0, 120));
    if (calls.length && !local) issue('missing-text-for', calls[0].loc.start.line);
    for (const { arguments: args, callee, loc } of calls) {
      const [first] = args, line = loc.start.line;
      if (first?.type !== 'Literal' || typeof first.value !== 'string') { issue('text-is-not-literal', line); continue; }
      // Table text may name stored Japanese tags, such as those that select a diagram type.
      if (find(first.value)) hide(first.start, first.end);
      else issue('missing-text', line, first.value);
      const options = args[translators.get(callee.name) === 't' ? 1 : 2];
      const id = options?.properties?.find((entry) => entry.key?.name === 'id')?.value?.value;
      if (id !== undefined) { if (ids.has(id)) issue('duplicate-id', line, id); ids.add(id); }
    }
    findJapanese(remaining);
  }
  const unused = [...tables].flatMap(([area, { file, rows }]) => rows.filter(({ en }) => !used.has(area + '\0' + en)).map(({ en }) => ({ file, text: en })));
  return { issues, unused };
}

/** Find Japanese outside code in developer documents. */
export function auditDocuments(root) {
  return documents.filter((file) => !(isPersonal(root) && file === 'docs/CHANGELOG.md')).flatMap((file) => readFileSync(path.join(root, file), 'utf8').replace(/^```[\s\S]*?^```|(`+)[^`].*?\1/gm, blank).split('\n')
    .flatMap((text, index) => japanese.test(text) ? [{ type: 'japanese-text', file, line: index + 1, text: text.trim().slice(0, 120) }] : []));
}

/** Check documents that hold their own Japanese and English text. */
export function auditPairs(root) {
  const issues = [], read = (file) => readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
  const compare = (file, ja, en) => {
    for (const name of new Set([...ja, ...en])) if (!ja.includes(name) || !en.includes(name)) issues.push({ type: 'missing-pair', file, text: name });
  };
  const headings = (file) => read(file).replace(/^```[\s\S]*?^```/gm, '').match(/^#+ /gm).map((mark, index) => index + ' ' + mark.trim());
  const shared = !isPersonal(root);
  if (shared) compare('README.md', headings('README.md'), headings('README.en.md'));
  for (const file of shared ? ['start.sh', 'start.bat'] : []) {
    const hint = /^\s*(?:#|rem) i18n: (\w+)\.(ja|en|both)$/, lines = read(file).split('\n'), found = { ja: [], en: [] };
    for (const [index, line] of lines.entries()) {
      const [, name, language] = hint.exec(line) ?? [];
      if (name) for (const each of language === 'both' ? ['ja', 'en'] : [language]) found[each].push(name);
      if (/^\s*echo (?!off$)/.test(line) && !hint.test(lines[index - 1])) issues.push({ type: 'direct-label', file, line: index + 1, text: line.trim() });
    }
    compare(file, found.ja, found.en);
  }
  const site = (file) => {
    const source = read(file);
    const rest = source.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<([a-z]\w*)\b[^>]*\bdata-copy="[^"]*"[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>|\{\{[\w.]+\}\}/g, '\n');
    for (const line of rest.split('\n')) if (word.test(line)) issues.push({ type: 'direct-label', file, text: line.trim() });
    return Array.from(source.matchAll(/\bdata-copy="([^"]*)"/g), ([, name]) => name);
  };
  // The guide site is in English and not in the downloads. Translations in folders with a language code must have the same texts.
  if (existsSync(path.join(root, 'site/index.html'))) {
    const english = site('site/index.html');
    for (const { name } of readdirSync(path.join(root, 'site'), { withFileTypes: true }).filter((entry) => existsSync(path.join(root, 'site', entry.name, 'index.html')))) compare('site/' + name, site('site/' + name + '/index.html'), english);
  }
  for (const file of ['app/index.html', 'server/recovery.html']) {
    for (const [, script] of read(file).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
      ancestor(parse(script, { ecmaVersion: 'latest', sourceType: 'module' }), {
        VariableDeclarator({ id, init }) {
          if (id.name !== 'words') return;
          const [ja, en] = ['ja', 'en'].map((language) => init.properties.find(({ key }) => nameOf(key) === language).value)
            .map(({ elements, properties }) => (elements ?? properties).map((entry, index) => elements ? String(index) : nameOf(entry.key)));
          compare(file, ja, en);
        },
      });
    }
  }
  return issues;
}

/** Check everything. Pass the file list when root is not a Git checkout. */
export function auditAll(root, files = trackedSources(root)) {
  const tables = readTables(root);
  const result = auditSources(files.map((file) => [file, readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')]), tables);
  return { ...result, tables, issues: [...auditTables(tables), ...result.issues, ...auditDocuments(root), ...auditPairs(root)] };
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const root = fileURLToPath(new URL('..', import.meta.url)), all = process.argv.includes('--all');
  const tables = readTables(root);
  const { issues, unused = [] } = process.argv.includes('--tables') ? { issues: auditTables(tables) } : auditAll(root);
  console.log(JSON.stringify({
    rows: [...tables.values()].reduce((sum, { rows }) => sum + rows.length, 0), unused: all ? unused : unused.length,
    counts: issues.reduce((counts, { type }) => ({ ...counts, [type]: (counts[type] || 0) + 1 }), {}),
    issues: all ? issues : issues.slice(0, 20),
  }, null, 2));
  if (issues.length) process.exitCode = 1;
}
