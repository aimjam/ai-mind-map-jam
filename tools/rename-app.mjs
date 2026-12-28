/**
 * Changes the name of the app in one step.
 *
 *   node tools/rename-app.mjs --name "New name" [--short "Short name"] [--reading-ja …] [--reading-en …] [--tagline-ja …] [--tagline-en …] [--repository owner/name]
 *
 * shared/brand.json is the only place that holds these values. This tool changes that file and rewrites the
 * documents that show the values. Everything else (screen, package, downloads, requests to AI agents, notices) does
 * without the name, so please keep it that way.
 * The short name is for running text. Without --short, a new name is also the short name.
 * Afterwards, tools/check-changes.mjs runs only a light check for files in which nothing but these values changed.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const brandFile = 'shared/brand.json';
const documents = ['README.md', 'docs/CONCEPT.md', 'docs/GALLERY.md', 'site/index.html', 'site/gallery.html'];
/** Records of the past, which keep the earlier name. The last ones exist only in a personal copy. */
const records = ['docs/CHANGELOG.md', 'maps', 'docs/sync-state.json', 'docs/I18N_DESIGN.md'];

const lowerFirst = (text) => text[0].toLowerCase() + text.slice(1);
const shortOf = (brand) => brand.short ?? brand.name;
const pairsOf = (from, to) => [
  [from.tagline.ja, to.tagline.ja], [from.tagline.en, to.tagline.en], [lowerFirst(from.tagline.en), lowerFirst(to.tagline.en)],
  [from.reading.ja, to.reading.ja], [from.reading.en, to.reading.en], [from.repository, to.repository],
  [shortOf(from), shortOf(to)], [from.name, to.name], // the name comes last, because it counts when both are the same
];
/** Matches whole words, so that a short name is not found inside another word. */
const matching = (texts) => new RegExp('(?<![A-Za-z0-9])(?:' + texts.map((text) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')).join('|') + ')(?![A-Za-z0-9])', 'g');

/** Replace all values of one brand with those of another, in a single pass. */
export function replaceBrand(text, from, to) {
  const pairs = new Map(pairsOf(from, to));
  return text.replace(matching([...pairs.keys()].sort((a, b) => b.length - a.length)), (found) => pairs.get(found));
}

function rename(root, values) {
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  const write = (file, text) => writeFileSync(path.join(root, file), text);
  const from = JSON.parse(read(brandFile));
  const to = {
    name: values.name ?? from.name,
    short: values.short ?? values.name ?? shortOf(from),
    reading: { ja: values['reading-ja'] ?? from.reading.ja, en: values['reading-en'] ?? from.reading.en },
    tagline: { ja: values['tagline-ja'] ?? from.tagline.ja, en: values['tagline-en'] ?? from.tagline.en },
    repository: values.repository ?? from.repository,
  };
  if (pairsOf(from, to).some(([, text]) => !text.trim() || /[<>&"\r\n]/.test(text))) throw new Error('Values must not be empty or contain < > & " or line breaks');
  if (!/^[A-Za-z0-9-]+\/[\w.-]+$/.test(to.repository)) throw new Error('Write the repository as owner/name');
  const files = documents.filter((file) => existsSync(path.join(root, file)));
  // A name that is also an ordinary word in the documents could not be told apart at the next change
  const added = [to.name, to.short].filter((text) => ![from.name, shortOf(from)].includes(text));
  const taken = added.length ? files.filter((file) => matching(added).test(read(file))) : [];
  if (taken.length) throw new Error('"' + added.join('" or "') + '" already appears in ' + taken.join(', ') + '. Choose another name or change that text first');

  const changed = files.filter((file) => {
    const before = read(file), after = replaceBrand(before, from, to);
    if (after !== before) write(file, after);
    return after !== before;
  });
  write(brandFile, JSON.stringify(to, null, 2) + '\n');
  // The settings for publishing lie beside the project and exist only on the computer that publishes
  const settings = ['../agent', '../../agent'].map((folder) => path.join(root, folder, 'release-settings.json')).find(existsSync);
  if (settings && to.repository !== from.repository) {
    const [githubOwner, githubRepository] = to.repository.split('/');
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), githubOwner, githubRepository }, null, 2) + '\n');
  }
  let left = [];
  const removed = [...new Set([from.name, shortOf(from)])].filter((text) => ![to.name, to.short].includes(text));
  if (removed.length) {
    try {
      left = execFileSync('git', ['-c', 'core.quotepath=false', 'grep', '-lwIF', ...removed.flatMap((text) => ['-e', text]), '--', '.', ...records.map((file) => ':!' + file)], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
    } catch (err) { if (err.status !== 1) left = ['Could not search for the earlier name: ' + err.message]; } // 1 means that nothing was found
  }
  return { from: from.name, to: to.name, short: to.short, changed: [brandFile, ...changed], left };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const names = ['name', 'short', 'reading-ja', 'reading-en', 'tagline-ja', 'tagline-en', 'repository'];
    const { values } = parseArgs({ options: Object.fromEntries(names.map((name) => [name, { type: 'string' }])) });
    if (!Object.keys(values).length) throw new Error('Use at least one of ' + names.map((name) => '--' + name).join(', '));
    const result = rename(fileURLToPath(new URL('..', import.meta.url)), values);
    console.log(JSON.stringify(result, null, 2));
    if (result.left.length) process.exitCode = 1;
  } catch (err) { console.error(err.message); process.exitCode = 2; }
}
