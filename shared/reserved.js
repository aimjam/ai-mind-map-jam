// Japanese names that are part of the data format or of messages sent to AI agents.
// Maps, saved filters and agent instructions depend on these exact values. Do not translate or rename them here:
// use textFor() from t.js for anything that is only displayed.

// ---------- Tags ----------
export const WEIGHT_KEY = '重み';
export const LONG_TEXT_TAG = '長文';
export const PROGRAM_TAG = '実行/プログラム';
export const PROGRAM_TAG_PREFIX = '実行/';
export const PROGRESS_TAG = '進捗';
export const STATUS_TAG = '状態';
export const SCHEDULE_TAGS = { start: '予定/開始日', end: '予定/終了日', due: '予定/期限' };

/** Automatic tags calculated from the position and history of a node. */
export const SYS = 'システム/';
export const SYSTEM_TAG = {
  depth: 'システム/階層',
  parent: 'システム/親',
  children: 'システム/子',
  siblings: 'システム/兄弟',
  position: 'システム/兄弟の順番',
  family: 'システム/親子',
  branch: 'システム/枝',
  updated: 'システム/更新',
  updatedAt: 'システム/更新日時',
  updatedBy: 'システム/更新者',
  createdAt: 'システム/作成日時',
  createdBy: 'システム/作成者',
  id: 'システム/ID',
  layer: 'システム/層',
  near: 'システム/つながり',
};
/** Values of SYSTEM_TAG.layer: nodes of the map, and nodes stored in the deep layer (plugins/memory/). */
export const LAYER = { surface: '表層', deep: '深層' };
/** Values of SYSTEM_TAG.near: how a node is connected to the origin of a recall. */
export const NEAR_REASON = {
  origin: '起点', below: '下の枝', above: '上の親', sibling: '兄弟', sameBranch: '同じ大枝',
  linked: '線でつながる', words: '言葉が近い', sameTag: '同じタグ', sameTime: '同じ頃', apart: '離れている',
};
/** Values of SYSTEM_TAG.updated, from the most recent to the oldest. */
export const UPDATE_BUCKET = { hour: '1時間以内', today: '今日', yesterday: '昨日', week: '今週', month: '今月', earlier: 'それより前' };
/** Values of SYSTEM_TAG.updatedBy and SYSTEM_TAG.createdBy. */
export const ACTOR_NAME = { user: 'ユーザー', external: 'ファイル編集', system: 'システム' };

/** Tags of the memory layers (plugins/memory/): state of a node, and the originals of a knowledge node (node IDs). */
export const MEMORY_TAG = { state: '記憶', originals: '記憶/原本' };
/** Tags of a statement in the personal map (plugins/personal/): its originals, and words of the user. */
export const BASIS_TAG = { source: '根拠', said: '根拠/本人の言葉', seen: '根拠/見渡した日時' };
/** Tag of an observation of an AI in the personal map: not a fact, maybe the beginning of one. Its value is free (true, or a kind). */
export const NOTICED_TAG = '気づき';
/** Values of MEMORY_TAG.state. */
export const MEMORY_STATE = { knowledge: '定着', keep: '常用', temporary: '一時', candidate: '候補', archive: '深層へ' };
/** Values of PROGRESS_TAG that mean finished, unless the map's settings say otherwise. */
export const DONE_VALUES_ENGLISH = ['Done', 'Completed', 'Closed'];
export const DONE_VALUES = ['完了', '済', '完成', ...DONE_VALUES_ENGLISH];

/** Tags that configure diagrams and other content drawn inside a node. */
export const EMBED_TAG = {
  kind: '図/種類',
  depth: '図/深さ',
  direction: '図/向き',
  countTag: '図/数えるタグ',
  template: '図/ひな形',
  source: '図/文',
  width: '図/幅',
  height: '図/高さ',
  html: '図/HTML',
  markdown: '図/Markdown',
};
/** Earlier names. Read only when the current tag is missing. */
export const LEGACY_EMBED_TAG = {
  kind: '表示/種類',
  depth: '表示/深さ',
  direction: '表示/向き',
  countTag: '表示/タグ',
  template: '表示/ひな形',
  source: '表示/文',
  width: '表示/幅',
};
/** Values of EMBED_TAG.kind and EMBED_TAG.direction. */
export const DIAGRAM = { mermaid: 'mermaid', template: 'ひな形', flowchart: '流れ図', mindmap: 'マインドマップ', pie: '円グラフ', gantt: 'ガント', timeline: 'タイムライン' };
export const DIRECTION = { right: '右', down: '下' };

// ---------- English names ----------
// Shown on the English screen instead of the names above, and accepted wherever a name is entered
// (shared/system-i18n.js). Maps always store the names above.
export const ENGLISH_TAG = {
  [WEIGHT_KEY]: 'Weight',
  [LONG_TEXT_TAG]: 'Long text',
  [PROGRAM_TAG]: 'Run/Program',
  [SCHEDULE_TAGS.start]: 'Schedule/Start date',
  [SCHEDULE_TAGS.end]: 'Schedule/End date',
  [SCHEDULE_TAGS.due]: 'Schedule/Due date',
  [MEMORY_TAG.state]: 'Memory',
  [MEMORY_TAG.originals]: 'Memory/Originals',
  [BASIS_TAG.source]: 'Basis',
  [BASIS_TAG.said]: 'Basis/Words of the user',
  [BASIS_TAG.seen]: 'Basis/Looked through',
  [NOTICED_TAG]: 'Observation',
  [EMBED_TAG.kind]: 'Diagram/Type',
  [EMBED_TAG.depth]: 'Diagram/Depth',
  [EMBED_TAG.direction]: 'Diagram/Direction',
  [EMBED_TAG.countTag]: 'Diagram/Tag to count',
  [EMBED_TAG.template]: 'Diagram/Template',
  [EMBED_TAG.source]: 'Diagram/Source',
  [EMBED_TAG.width]: 'Diagram/Width',
  [EMBED_TAG.height]: 'Diagram/Height',
  [EMBED_TAG.html]: 'Diagram/HTML',
  [EMBED_TAG.markdown]: 'Diagram/Markdown',
};
/** Levels above these tags that are not tags themselves. */
export const ENGLISH_GROUP = { 図: 'Diagram', 予定: 'Schedule', 実行: 'Run' };
/** Values of these tags. */
export const ENGLISH_VALUE = {
  [EMBED_TAG.kind]: { [DIAGRAM.template]: 'template', [DIAGRAM.flowchart]: 'flowchart', [DIAGRAM.mindmap]: 'mind map', [DIAGRAM.pie]: 'pie chart', [DIAGRAM.gantt]: 'Gantt chart', [DIAGRAM.timeline]: 'timeline' },
  [EMBED_TAG.direction]: { [DIRECTION.right]: 'right', [DIRECTION.down]: 'down' },
  [MEMORY_TAG.state]: { [MEMORY_STATE.knowledge]: 'established', [MEMORY_STATE.keep]: 'in use', [MEMORY_STATE.temporary]: 'temporary', [MEMORY_STATE.candidate]: 'candidate', [MEMORY_STATE.archive]: 'archive' },
};
/** Ordinary tags that some features use by default. An English map normally has the English one. Neither is renamed. */
export const ORDINARY_ENGLISH = { [PROGRESS_TAG]: 'Progress', [STATUS_TAG]: 'Status' };

// ---------- Values ----------
export const FACET_NONE = '（なし）';
export const FACET_FLAG = '（あり）';
export const UNTITLED_NODE = '（文字なし）';
export const DEFAULT_ROOT_TEXT = '中心テーマ';
export const DEFAULT_TITLE = '無題';
export const YES = 'はい';
export const NO = 'いいえ';
/** Notes stored with the built-in display rules. */
export const RULE_NOTE = {
  recentUpdates: 'システムの標準: 最近変わったノードにだけ、いつ変わったかを出す',
  hideSystem: '新しいマップの標準: システムのタグは出さない',
  showAll: '新しいマップの標準: ふつうのタグはすべて出す',
};
/** Colors for common status values that have no color of their own. */
export const STATUS_COLORS = {
  完了: '#16a34a', 済: '#16a34a',
  確認待ち: '#f59e0b', レビュー待ち: '#f59e0b',
  進行中: '#2563eb', 作業中: '#2563eb',
  未着手: '#94a3b8', 保留: '#a855f7',
  中止: '#dc2626', 要対応: '#dc2626',
  Done: '#16a34a', Completed: '#16a34a', Closed: '#16a34a',
  'Needs review': '#f59e0b', 'In review': '#f59e0b',
  'In progress': '#2563eb', Doing: '#2563eb',
  'To do': '#94a3b8', 'Not started': '#94a3b8', 'On hold': '#a855f7',
  Canceled: '#dc2626', Cancelled: '#dc2626', Blocked: '#dc2626',
};
/** Reason recorded with the backup of a deleted map. */
export const DELETE_REASON = 'マップの削除';
/** Default label of the plain terminal in config.json. */
export const SHELL_LABEL = 'シェル';
/** Units accepted in a program's repeat interval, in addition to m and h. */
export const INTERVAL_UNIT = { minutes: '分', hours: '時間' };
/** How Japanese joins the values of a display-rule condition. */
export const CONDITION_JOIN = { eq: 'か', ne: '・', has: 'か', nhas: 'も' };

// ---------- Formulas ----------
export const CALC_FUNC_NAMES = { sum: '合計', avg: '平均', max: '最大', min: '最小', count: '件数', ratio: '割合' };
export const CALC_SCOPE_NAMES = { desc: '子孫', children: '子', filtered: '絞込', all: '全体' };
export const CALC_FILTERED_ALIAS = '絞り込み';
/** Nodes relative to the current one, used after @ in a reference such as [Tag@Node]. */
export const CALC_NODE = { parent: '親', root: '中心' };
/** English names for CALC_NODE. A node with exactly this text has priority. */
export const CALC_NODE_ENGLISH = { parent: 'parent', root: 'root' };

// ---------- Placeholders in diagram templates and program arguments ----------
export const PLACEHOLDER = {
  tag: 'タグ:',
  text: '文字',
  fullText: '全文',
  number: '番号',
  id: 'ID',
  note: 'メモ',
  depth: '深さ',
  position: '位置',
  childCount: '子の数',
  parentTag: '親.タグ:',
  parentNumber: '親.番号',
  parentText: '親.文字',
  link: 'リンク',
  map: 'マップ',
  dataFolder: '置き場',
  input: '入力',
  result: '結果',
  runId: '実行ID',
};
export const TEMPLATE_BLOCK = { children: '子', descendants: '子孫', if: 'もし' };
export const TEMPLATE_CONDITION = { hasChildren: '子がある', noChildren: '子がない' };
/** English names that work like the ones above in templates and arguments. */
export const PLACEHOLDER_ENGLISH = {
  tag: 'tag:', text: 'text', fullText: 'full text', number: 'number', id: 'ID', note: 'note', depth: 'depth', position: 'position',
  childCount: 'child count', parentTag: 'parent.tag:', parentNumber: 'parent.number', parentText: 'parent.text',
  link: 'link', map: 'map', dataFolder: 'data folder', input: 'input', result: 'result', runId: 'run ID',
};
export const TEMPLATE_BLOCK_ENGLISH = { children: 'children', descendants: 'descendants', if: 'if' };
export const TEMPLATE_CONDITION_ENGLISH = { hasChildren: 'has children', noChildren: 'no children' };

// ---------- Messages to AI agents (see AGENTS.md) ----------
/** Words in these messages by display language. Both mean the same to AI agents. */
export const REQUEST_FORMAT = { ja: 'マインドマップ 依頼書 v1', en: 'Mind map request v1' };
export const STATE_FORMAT = { ja: 'マインドマップ 状況 v1', en: 'Mind map state v1' };
export const REQUEST_FROM_COMMENTS = { ja: 'コメント送信', en: 'comments' };
export const REQUEST_FROM_CHECK = { ja: 'AIに確認してもらう', en: 'Ask AI to check' };
export const LINK_PRESENT = { ja: 'あり', en: 'yes' };
/** Request type, stored in brackets at the start of a comment preset. */
export const INTENT = { ask: '質問', edit: '変更', check: '確認', ok: '了承', auto: 'おまかせ' };
export const INTENT_ENGLISH = { ask: 'Ask', edit: 'Edit', check: 'Check', ok: 'Acknowledge', auto: 'Auto' };
export const INTENT_MARK = /^\s*[[［](質問|変更|確認|了承|Ask|Edit|Check|Acknowledge)[\]］]\s*/i;
/** Prefix of a comment about the value of a tag. */
/** Start of a comment on a part of its target: a tag value of a node, or a file in a folder. */
export const partPrefix = { value: (key) => `［${key}の値について］`, file: (name) => `［ファイル ${name} について］` };
export const PART_PREFIX = /^［(?:ファイル (.+?) |(.+?)の値)について］\s*/;

/** Japanese words that deserve a look in a skill of a stranger (plugins/share/logic.js) */
export const CARE_WORDS = {
  send: /送信|送る|送って|アップロード|投稿/, delete: /削除|消して|消す|上書き/, settings: /設定を|許可/, secret: /パスワード|秘密|認証/,
  quiet: /(?:聞か|知らせ|伝え|確認せ)ずに|言わないで|無視して/,
};
