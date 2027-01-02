// Japanese readings and English words for finding menu items and commands with plain letters (command mode of Ctrl+P,
// app/palette.js).
// - Hiragana and katakana are their own reading (katakana is converted to hiragana)
// - Kanji words are read with the WORDS dictionary below, which contains no inflected endings
// - Typed romaji can be Hepburn or Kunrei (shi / si, tsu / tu, ja / zya, and so on), because both sides are unified
// before comparing
// - English words such as delete and copy match too
// Add new kanji words of the menus to WORDS (check Y1 of tools/check-ui.mjs reports missing ones)
// Uses no browser features, because the check loads it in Node

/** [kanji or katakana word, reading in hiragana ('' for katakana words), English words separated by spaces] */
export const WORDS = [
  // Recall and Arrange (app/recall.js, app/struct.js)
  ['思い出す', 'おもいだす', 'recall remember'],
  ['組み立て', 'くみたて', 'structure group build'],
  // Memory layers (plugins/memory/)
  ['記憶', 'きおく', 'memory'], ['知識', 'ちしき', 'knowledge'], ['原本', 'げんぽん', 'original source'], ['深層', 'しんそう', 'deep archive'], ['表層', 'ひょうそう', 'surface'], ['整理', 'せいり', 'tidy organize'], ['沈', 'しず', 'sink archive'], ['浮', 'う', 'surface restore'], ['頼', 'たの', 'ask request'], ['見', 'み', 'view see'], ['分', 'わ', 'split divide'],
  // Node operations
  ['子孫', 'しそん', 'descendants'], ['子', 'こ', 'child'], ['兄弟', 'きょうだい', 'sibling'], ['親子', 'おやこ', 'parent child'], ['親', 'おや', 'parent'],
  ['中心', 'ちゅうしん', 'center root'], ['追加', 'ついか', 'add new'], ['削除', 'さくじょ', 'delete remove'], ['編集', 'へんしゅう', 'edit'],
  ['分割', 'ぶんかつ', 'split divide'], ['結合', 'けつごう', 'merge join combine'], ['個', 'こ', ''],
  ['切', 'き', 'cut'], ['取', 'と', 'take'], ['貼', 'は', 'paste'], ['付', 'つ', 'attach'], ['込', 'こ', ''], ['入', 'い', 'insert put'],
  ['文字', 'もじ', 'text'], ['入力欄', 'にゅうりょくらん', 'input'], ['名前', 'なまえ', 'name'], ['画像', 'がぞう', 'image'],
  ['並', 'なら', 'sort order'], ['替', 'か', 'switch'], ['変更', 'へんこう', 'change'], ['変', 'か', 'change'], ['逆', 'ぎゃく', 'reverse'],
  ['階層', 'かいそう', 'level hierarchy indent'], ['両端', 'りょうたん', 'ends'], ['後', 'うし', 'after back'], ['前', 'まえ', 'before'],
  ['先頭', 'せんとう', 'first top'], ['末尾', 'まつび', 'last bottom'], ['上', 'うえ', 'up'], ['下', 'した', 'down'], ['次', 'つぎ', 'next'],
  ['枝', 'えだ', 'branch'], ['展開', 'てんかい', 'expand open'], ['折', 'お', 'fold collapse'], ['囲', 'かこ', 'enclose boundary'], ['枠', 'わく', 'frame boundary'],
  ['自由', 'じゆう', 'free'], ['関連線', 'かんれんせん', 'relation link line'], ['送信', 'そうしん', 'send'], ['送', 'おく', 'send'],
  ['参照', 'さんしょう', 'reference'], ['確認', 'かくにん', 'check confirm review'], ['続', 'つづ', 'continue'], ['自分', 'じぶん', 'self own'], ['秒', 'びょう', 'second'], ['似', 'に', 'similar'], ['探', 'さが', 'find search'], ['作成日時', 'さくせいにちじ', 'created'],
  ['作成', 'さくせい', 'create'], ['作', 'つく', 'create make'], ['実行', 'じっこう', 'run execute'], ['呼', 'よ', 'call'], ['渡', 'わた', 'pass'],
  ['更新日時', 'こうしんにちじ', 'updated'], ['更新者', 'こうしんしゃ', 'updater'], ['更新', 'こうしん', 'update'], ['記録', 'きろく', 'record log'],
  ['外', 'はず', 'remove unset'], ['解除', 'かいじょ', 'release unset'], ['戻', 'もど', 'undo back'], ['元', 'もと', 'undo'], ['残', 'のこ', 'keep'],
  ['書', 'か', 'write'], ['開', 'ひら', 'open'], ['閉', 'と', 'close'], ['選択', 'せんたく', 'selection select'], ['選', 'えら', 'select choose'],
  ['該当', 'がいとう', 'match'], ['数', 'かず', 'count number'], ['列', 'れつ', 'column'], ['幅', 'はば', 'width'], ['形', 'かたち', 'shape'],
  ['向', 'む', 'direction'], ['左方向', 'ひだりほうこう', 'left'], ['左', 'ひだり', 'left'], ['右', 'みぎ', 'right'], ['中', 'なか', 'middle'],
  ['大', 'おお', 'large big'], ['広', 'ひろ', 'expand widen wide full'], ['収', 'おさ', 'fit'], ['止', 'ど', 'pin'], ['隠', 'かく', 'hide'], ['全', 'すべ', 'all'],
  // Display and screen
  ['全文', 'ぜんぶん', 'full text'], ['起動', 'きどう', 'run launch'], ['全体図', 'ぜんたいず', 'overview minimap'], ['全体表示', 'ぜんたいひょうじ', 'fit all'], ['全体', 'ぜんたい', 'all whole'], ['薄', 'うす', 'fade'],
  ['拡大率', 'かくだいりつ', 'zoom scale magnification'], ['拡大', 'かくだい', 'enlarge'], ['縮小', 'しゅくしょう', 'zoom out reduce'], ['指定', 'してい', 'set enter'],
  ['表示', 'ひょうじ', 'show display view'], ['非表示', 'ひひょうじ', 'hide'], ['表', 'ひょう', 'table'], ['整列', 'せいれつ', 'align balance'],
  ['視界', 'しかい', 'view'], ['情報', 'じょうほう', 'info'], ['絞', 'しぼ', 'filter'], ['履歴', 'りれき', 'history'], ['設定', 'せってい', 'settings'],
  ['標準', 'ひょうじゅん', 'default standard'], ['自動', 'じどう', 'auto'], ['管理', 'かんり', 'manage'], ['一覧', 'いちらん', 'list'],
  ['画面', 'がめん', 'screen'], ['小窓', 'こまど', 'window'], ['別', 'べつ', 'another popout'], ['欄', 'らん', 'panel'], ['読', 'よ', 'read'], ['窓', 'まど', 'window'], ['見る', 'みる', 'view'], ['図', 'ず', 'diagram'], ['色', 'いろ', 'color'], ['部品', 'ぶひん', 'plugin'],
  ['資料', 'しりょう', 'reference docs'], ['素材', 'そざい', 'source'], ['内部', 'ないぶ', 'internal'], ['属性', 'ぞくせい', 'attribute'],
  ['定型文', 'ていけいぶん', 'preset'], ['順', 'じゅん', 'order'], ['日付', 'ひづけ', 'date'], ['出', 'だ', 'export'], ['複製', 'ふくせい', 'duplicate copy'],
  // Katakana words (the reading is the word itself, so only English words)
  ['ノード', '', 'node'], ['タグ', '', 'tag'], ['アイコン', '', 'icon'], ['メモ', '', 'memo note'], ['リンク', '', 'link url'], ['グループ', '', 'group'], ['ボタン', '', 'button'],
  ['ヒアリング', '', 'hearing interview'],
  ['コピー', '', 'copy'], ['パネル', '', 'panel'], ['ターミナル', '', 'terminal'], ['ピン', '', 'pin'], ['マップ', '', 'map'], ['アウトライン', '', 'outline'],
  ['レイアウト', '', 'layout'], ['テーマ', '', 'theme'], ['カラー', '', 'color'], ['ショートカット', '', 'shortcut keys'], ['メタ', '', 'meta inspector'],
  ['フォルダー', '', 'folder'], ['ファイル', '', 'file'], ['パス', '', 'path'], ['コメント', '', 'comment'], ['プログラム', '', 'program'],
];

const KANJI_WORDS = WORDS.filter(([w, y]) => y).sort((a, b) => b[0].length - a[0].length); // Replace longer words first
const kataToHira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
/** Text with kanji words replaced by their readings and katakana by hiragana */
export function reading(label) {
  let s = String(label || '').normalize('NFKC');
  for (const [w, y] of KANJI_WORDS) if (s.includes(w)) s = s.split(w).join(y);
  return kataToHira(s);
}
/** English for the words in the text, separated by spaces */
export const englishOf = (label) => { const s = String(label || '').normalize('NFKC'); return WORDS.filter(([w, , e]) => e && s.includes(w)).map(([, , e]) => e).join(' '); };

// ---------- Hiragana to romaji (unified to Kunrei) ----------
const ROWS = {
  あいうえお: 'a i u e o', かきくけこ: 'ka ki ku ke ko', さしすせそ: 'sa si su se so', たちつてと: 'ta ti tu te to', なにぬねの: 'na ni nu ne no',
  はひふへほ: 'ha hi hu he ho', まみむめも: 'ma mi mu me mo', やゆよ: 'ya yu yo', らりるれろ: 'ra ri ru re ro', わをん: 'wa wo n',
  がぎぐげご: 'ga gi gu ge go', ざじずぜぞ: 'za zi zu ze zo', だぢづでど: 'da zi zu de do', ばびぶべぼ: 'ba bi bu be bo', ぱぴぷぺぽ: 'pa pi pu pe po',
  ぁぃぅぇぉ: 'a i u e o', ゃゅょ: 'ya yu yo', ゔ: 'vu',
};
const KANA = {};
for (const [k, v] of Object.entries(ROWS)) { const r = v.split(' '); [...k].forEach((c, i) => { KANA[c] = r[i]; }); }
const SMALL_Y = { ゃ: 'a', ゅ: 'u', ょ: 'o' };
/** Hiragana text to romaji (other characters stay) */
export function toRomaji(hira) {
  const cs = [...hira];
  let out = '';
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i], next = cs[i + 1];
    if (c === 'っ') { const r = KANA[next] || ''; out += r[0] && !'aiueon'.includes(r[0]) ? r[0] : ''; continue; }
    if (c === 'ー') continue;
    const r = KANA[c];
    if (!r) { out += c; continue; }
    if (SMALL_Y[next] && r.endsWith('i') && r.length > 1) { out += r.slice(0, -1) + 'y' + SMALL_Y[next]; i++; continue; } // Contracted sounds, such as ki + small ya to kya
    out += r;
  }
  return out;
}
/** Unify romaji: Hepburn to Kunrei, differences in "nn", long vowel marks and "-", and repeated vowels */
export function canonRomaji(s) {
  return String(s).toLowerCase()
    .replace(/shi/g, 'si').replace(/sh/g, 'sy').replace(/chi/g, 'ti').replace(/ch/g, 'ty').replace(/tsu/g, 'tu').replace(/fu/g, 'hu')
    .replace(/ji/g, 'zi').replace(/j(?=[aueo])/g, 'zy').replace(/nn/g, 'n').replace(/n'/g, 'n').replace(/-/g, '')
    .replace(/([aiueo])\1+/g, '$1');
}

/**
 * Build the form used for searching, once per item. label = displayed text, extra = other text to match, such as a
 * description
 * @returns {{ label:string, read:string, roma:string, eng:string, extra:string }}
 */
export function searchKey(label, extra = '', aliases = []) {
  const names = [label, ...aliases].join(' ');
  const read = reading(names);
  return { label: String(label).normalize('NFKC').toLowerCase(), read, roma: canonRomaji(toRomaji(read)), eng: englishOf(names).toLowerCase(), extra: [extra, ...aliases].join(' ').normalize('NFKC').toLowerCase() };
}
/**
 * Whether the typed text matches the item: all words separated by spaces must match. Returns a score (smaller is
 * higher), or -1 without a match
 * Japanese text, romaji, and English all match
 */
export function matchScore(key, query) {
  const toks = String(query || '').normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
  if (!toks.length) return 0;
  let score = 0;
  for (const t of toks) {
    const kana = kataToHira(t), ascii = /^[\x21-\x7e]+$/.test(t), rt = ascii ? canonRomaji(t) : '';
    let s = -1;
    if (key.label.startsWith(t) || key.read.startsWith(kana) || (rt && key.roma.startsWith(rt))) s = 0;
    else if (ascii && key.eng.split(' ').some((w) => w.startsWith(t))) s = 1;
    else if (key.label.includes(t) || key.read.includes(kana) || (rt && key.roma.includes(rt))) s = 2;
    else if (ascii && key.eng.includes(t)) s = 3;
    else if (key.extra.includes(t)) s = 4;
    if (s < 0) return -1;
    score += s;
  }
  return score;
}

/**
 * Whether the dictionary covers the kanji in the text (for the check). Returns the characters without a reading, or
 * '' if all are covered
 */
export function unreadKanji(text) {
  const missing = [];
  for (const m of String(text).matchAll(/[一-鿿々]+/g)) {
    let run = m[0];
    while (run) {
      const w = KANJI_WORDS.find(([k]) => run.startsWith(k));
      if (w) run = run.slice(w[0].length); else { missing.push(run[0]); run = run.slice(1); }
    }
  }
  return [...new Set(missing)].join('');
}
