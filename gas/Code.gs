/**
 * フットサル部 管理アプリ ― バックエンド（Google Apps Script）
 *
 * 構成：
 *   GitHub Pages（画面） ──fetch(POST)──▶ このGAS（API） ──▶ スプレッドシート（DB）
 *
 * 画面側からは {action: 'xxx', token: '...', ...} というJSONが届き、
 * API表（API オブジェクト）から対応する関数を呼び出して JSON を返します。
 */

// ===== 設定 =====
// 旧シートのID・メンバー名入りの実績データは PrivateData.gs にあります（GitHubには上げないファイル）
// ログインはその日の24時まで（日をまたいだら再ログイン）
const TZ = 'Asia/Tokyo';

// ===== シート定義（1行目が見出し。列を増やすときはここに追記するだけ） =====
const SCHEMA = {
  // level＝熟練度(1〜5)  birth_year＝生まれ年（年齢は毎年変わるので生まれ年で保存し、表示や計算のときに年齢へ換算）
  Members:    ['id', 'name', 'pass_hash', 'salt', 'gender', 'level', 'title', 'role', 'active', 'created_at', 'birth_year', 'avatar', 'title_pending', 'not_first', 'referrer_id', 'email'],
  // email：パスワード再設定のメールを送る先（任意。本人と管理者にしか見えない）
  Sessions:   ['token', 'member_id', 'expires_at'],
  // published_at：チーム・対戦表をメンバーに配信した日時（空＝下書き。管理者にしか見えない）
  // stage：その日の何部目の試合か（リーグ→トーナメント→… と切り替えるたびに増える）。format はいまの部の形式（空＝まだ選んでいない）
  Events:     ['id', 'date', 'start_time', 'place', 'fee_default', 'status', 'format', 'note', 'created_at', 'published_at', 'stage', 'teams_fixed'],
  Attendance: ['id', 'event_id', 'member_id', 'status', 'fee', 'paid', 'paid_at', 'updated_at', 'fee_note'],
  // stage：その日の第何部のチームか（リーグ戦を終えて組み直すと、次の部のチームになる。空欄は第1部）
  Teams:      ['event_id', 'team_key', 'bib_color', 'member_id', 'stage'],
  Matches:    ['id', 'event_id', 'type', 'round', 'slot', 'home', 'away', 'home_score', 'away_score',
               'home_pk', 'away_pk', 'youtube_url', 'next_match_id', 'next_side', 'updated_at',
               'stage', 'status', 'home_members', 'away_members', 'label'],
               // status：''＝これから／'live'＝試合中／'done'＝終了
               // home_members / away_members：試合履歴で手入力したその試合の出場メンバー（カンマ区切りのID。空欄＝その部のチームのメンバー）
               // label：手入力の試合の呼び名（決勝・準決勝など。空欄＝自動）
  // アプリ導入前のチーム分け実績（KUMIWAKEなど）。相性ランキングとチーム分けの重複回避にだけ使う
  TeamHistory: ['id', 'date', 'session', 'team', 'member_id', 'source'],
  Goals:      ['id', 'event_id', 'match_id', 'member_id', 'team_key', 'created_at'], // 1行＝1ゴール
  Ledger:     ['id', 'date', 'kind', 'category', 'amount', 'note', 'created_at'],
  Titles:     ['title', 'fee', 'sort'],
  Settings:   ['key', 'value'],
};

const DEFAULT_SETTINGS = {
  club_name: 'フットサル部',
  bib_colors: JSON.stringify(['オレンジ', '黄色', '青', 'ピンク', '緑', '白']),
  default_fee: '500',
  opening_balance: '0',
};

const DEFAULT_TITLES = [
  { title: '部長', fee: 0, sort: 1 },
  { title: '副部長', fee: '', sort: 2 },
  { title: '元部長', fee: '', sort: 3 },
];

const LEVEL_MIN = 1, LEVEL_MAX = 5, LEVEL_DEFAULT = 3;

// =====================================================================
//  入口
// =====================================================================
function doGet() {
  return json_({ ok: true, message: 'Futsal Club API is running' });
}

function doPost(e) {
  let res;
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fn = API[req.action];
    if (!fn) throw new Error('不明な操作です: ' + req.action);
    // 同時書き込みでシートが壊れないよう、1リクエストずつ処理する
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      resetCache_(); // 前のリクエストの読み込みメモは使わない（ロックを取った後なので最新の状態から読む）
      res = { ok: true, data: fn(req) };
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    res = { ok: false, error: err.message };
  }
  return json_(res);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** 最初に1回だけエディタから実行：シート作成と初期値の投入 */
function setup() {
  // シート作成＋見出し行を最新の列定義にそろえる（列を追加したバージョンに更新したときも、もう一度実行すればOK）
  Object.keys(SCHEMA).forEach(name => {
    sheet_(name).getRange(1, 1, 1, SCHEMA[name].length).setValues([SCHEMA[name]]).setFontWeight('bold').setBackground('#ffd8a8');
  });
  if (readAll_('Titles').length === 0) appendMany_('Titles', DEFAULT_TITLES);
  const s = readAll_('Settings');
  Object.keys(DEFAULT_SETTINGS).forEach(k => {
    if (!s.find(r => r.key === k)) append_('Settings', { key: k, value: DEFAULT_SETTINGS[k] });
  });
  Logger.log('セットアップ完了');
}

// =====================================================================
//  API 一覧
// =====================================================================
const API = {
  // --- ログイン前でも使える ---
  publicInfo: () => ({ settings: getSettings_(), titles: titlesList_(), referrers: referrerList_() }),

  // --- アカウント ---
  register: req => register_(req),
  login: req => login_(req),
  logout: req => { deleteWhere_('Sessions', s => s.token === req.token); return true; },
  bootstrap: req => buildData_(auth_(req)),
  batch: req => batch_(req),
  changePassword: req => changePassword_(req),
  // パスワードを忘れた人：メールアドレス宛てに再設定リンクを送る → リンクから新しいパスワードを決める
  requestPasswordReset: req => requestPasswordReset_(req),
  resetPasswordByLink: req => resetPasswordByLink_(req),
  updateMyProfile: req => updateMyProfile_(req),
  setAvatar: req => setAvatar_(req),
  approveTitle: req => approveTitle_(req),

  // --- メンバー本人 ---
  rsvp: req => rsvp_(req),
  declareNotFirst: req => declareNotFirst_(req),

  // --- 管理者 ---
  saveEvent: req => saveEvent_(req),
  deleteEvent: req => deleteEvent_(req),
  setAttendance: req => setAttendance_(req),
  setPayment: req => setPayment_(req),
  makeTeams: req => makeTeams_(req),
  publishTeams: req => publishTeams_(req),
  fixTeams: req => publishTeams_(Object.assign({}, req, { publish: true, fix: true })), // 「OK！このチームで決定」
  moveMember: req => moveMember_(req),
  makeMatches: req => makeMatches_(req),
  saveTeams: req => saveTeams_(req),
  saveMatches: req => saveMatches_(req),
  addMatch: req => addMatch_(req),
  saveMatchRecord: req => saveMatchRecord_(req),
  deleteMatch: req => deleteMatch_(req),
  importHistoryTeams: req => importHistoryTeams_(req),
  testPush: req => testPush_(req),
  endStage: req => endStage_(req),
  setMatchStatus: req => setMatchStatus_(req),
  saveScore: req => saveScore_(req),
  addGoal: req => addGoal_(req),
  setYoutube: req => setYoutube_(req),
  saveLedger: req => saveLedger_(req),
  deleteLedger: req => deleteLedger_(req),
  addMember: req => addMemberByAdmin_(req),
  updateMember: req => updateMember_(req),
  resetPassword: req => resetPassword_(req),
  sendResetMail: req => sendResetMail_(req),
  mergeMembers: req => mergeMembers_(req),
  saveSettings: req => saveSettings_(req),
  saveTitles: req => saveTitles_(req),

  // --- オーナー ---
  setRole: req => setRole_(req),
  transferOwner: req => transferOwner_(req),
};

// =====================================================================
//  シート操作ヘルパー
// =====================================================================
/**
 * データベースのスプレッドシートを開く。
 * スプレッドシートに紐づいたスクリプトなら getActiveSpreadsheet() で取れるが、
 * 単独のスクリプトとして作られた場合は null になるので、PrivateData.gs の SPREADSHEET_ID で開く。
 */
let ss__ = null;
// =====================================================================
//  まとめて送る（batch）
//   画面側は操作をすぐ画面に反映し、送信待ちに貯めて数秒ごとにまとめて送ってくる。
//   ・1件ずつ順番に実行し、失敗した操作は理由を返す（ほかの操作は続ける）
//   ・各操作には受付番号（opid）が付いている。通信が切れて同じものが再送されても二重に実行しない
//   ・画面データは最後に1回だけ作って返す
// =====================================================================
const BATCHABLE = {
  rsvp: 1, declareNotFirst: 1, updateMyProfile: 1, setAvatar: 1,
  setAttendance: 1, setPayment: 1, saveEvent: 1, deleteEvent: 1,
  saveTeams: 1, moveMember: 1, saveMatches: 1, addMatch: 1, deleteMatch: 1, endStage: 1, setMatchStatus: 1,
  saveScore: 1, addGoal: 1, setYoutube: 1, importHistoryTeams: 1, saveMatchRecord: 1,
  saveLedger: 1, deleteLedger: 1, addMember: 1, updateMember: 1, approveTitle: 1, saveSettings: 1, saveTitles: 1,
};

function batch_(req) {
  const me = auth_(req);
  const ops = Array.isArray(req.ops) ? req.ops.slice(0, 200) : [];
  const store = typeof CacheService !== 'undefined' ? CacheService.getScriptCache() : null;
  const done = [], errors = [];
  BATCH_ = true;
  try {
    ops.forEach(op => {
      const key = op.opid ? 'op:' + me.id + ':' + op.opid : '';
      if (key && store && store.get(key)) { done.push(op.opid); return; } // 受付済み（再送）なので何もしない
      try {
        if (!BATCHABLE[op.action]) throw new Error('まとめて送れない操作です：' + op.action);
        API[op.action](Object.assign({}, op, { token: req.token }));
      } catch (e) {
        errors.push({ opid: op.opid, action: op.action, error: e.message });
      }
      if (key && store) store.put(key, '1', 21600); // 6時間は「受付済み」として覚えておく
      done.push(op.opid);
    });
  } finally {
    BATCH_ = false;
  }
  const fresh = readAll_('Members').find(m => m.id === me.id) || me;
  return { data: buildData_(fresh), done: done, errors: errors };
}

function ss_() {
  if (ss__) return ss__;
  ss__ = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss__) {
    if (typeof SPREADSHEET_ID === 'undefined' || !SPREADSHEET_ID) throw new Error('SPREADSHEET_ID が設定されていません（PrivateData.gs）');
    ss__ = SpreadsheetApp.openById(SPREADSHEET_ID);
  }
  return ss__;
}

// ---------------------------------------------------------------------
//  読み込みメモ：1回のリクエストの中では、同じシートを何度も読みに行かない
//   スプレッドシートの読み書きは Apps Script でいちばん遅い処理。
//   読んだ結果をメモしておき、書き込んだときはメモも一緒に書き換えて、常に「シートと同じ中身」を保つ
// ---------------------------------------------------------------------
let CACHE_ = {}, SHEETS_ = {};
function resetCache_() { CACHE_ = {}; SHEETS_ = {}; }
/** シートに書いたあと読み直したときと同じ形（文字列）にそろえる */
function cell_(v) {
  if (v === undefined || v === null) return '';
  if (v === true) return 'TRUE';
  if (v === false) return 'FALSE';
  return typeof v === 'number' ? String(v) : v;
}

function sheet_(name) {
  if (SHEETS_[name]) return SHEETS_[name];
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    // 全セルを「書式なしテキスト」に。'2026-12-10' や '19:00' が勝手に日付型へ変換されるのを防ぐ
    sh.getRange(1, 1, sh.getMaxRows(), SCHEMA[name].length).setNumberFormat('@');
    sh.getRange(1, 1, 1, SCHEMA[name].length).setValues([SCHEMA[name]]).setFontWeight('bold').setBackground('#ffd8a8');
    sh.setFrozenRows(1);
  }
  SHEETS_[name] = sh;
  return sh;
}

function normalize_(v) {
  if (v instanceof Date) {
    const hasTime = v.getHours() || v.getMinutes();
    return Utilities.formatDate(v, TZ, hasTime ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd');
  }
  return v;
}

function readAll_(name) {
  if (!CACHE_[name]) {
    const sh = sheet_(name);
    const last = sh.getLastRow();
    const cols = SCHEMA[name];
    CACHE_[name] = last < 2 ? [] : sh.getRange(2, 1, last - 1, cols.length).getValues()
      .map((r, i) => {
        const o = { _row: i + 2 };
        cols.forEach((c, j) => { o[c] = normalize_(r[j]); });
        return o;
      })
      .filter(o => cols.some(c => o[c] !== ''));
  }
  // 呼び出し側が書き換えてもメモが壊れないよう、1行ずつコピーして渡す
  return CACHE_[name].map(o => Object.assign({}, o));
}

function rowOf_(name, obj) {
  return SCHEMA[name].map(c => (obj[c] === undefined || obj[c] === null) ? '' : obj[c]);
}

function append_(name, obj) {
  appendMany_(name, [obj]); // appendRow だと書式なしテキストが効かない行が出るため、こちらに統一
}

function appendMany_(name, objs) {
  if (!objs.length) return;
  const sh = sheet_(name);
  const start = sh.getLastRow() + 1;
  sh.getRange(start, 1, objs.length, SCHEMA[name].length)
    .setNumberFormat('@')
    .setValues(objs.map(o => rowOf_(name, o)));
  if (CACHE_[name]) {
    objs.forEach((o, i) => {
      const r = { _row: start + i };
      SCHEMA[name].forEach(c => { r[c] = cell_(o[c]); });
      CACHE_[name].push(r);
    });
  }
}

function update_(name, row, patch) {
  const cols = SCHEMA[name];
  const sh = sheet_(name);
  const range = sh.getRange(row, 1, 1, cols.length);
  // メモに行があれば、シートを読みに行かずにそこから1行を組み立てる（読み込み1回ぶん速い）
  const memo = CACHE_[name] && CACHE_[name].find(o => o._row === row);
  const cur = memo ? cols.map(c => memo[c]) : range.getValues()[0];
  cols.forEach((c, j) => { if (patch[c] !== undefined) cur[j] = patch[c] === null ? '' : patch[c]; });
  range.setValues([cur]);
  if (memo) cols.forEach((c, j) => { memo[c] = cell_(cur[j]); });
}

/** 条件に合う行を削除（残す行だけを書き戻す方式。1行ずつ deleteRow するより速い） */
function deleteWhere_(name, pred) {
  const all = readAll_(name);
  const keep = all.filter(r => !pred(r));
  if (keep.length === all.length) return;
  const sh = sheet_(name);
  const n = SCHEMA[name].length;
  sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), n).clearContent();
  if (keep.length) sh.getRange(2, 1, keep.length, n).setValues(keep.map(o => rowOf_(name, o)));
  CACHE_[name] = keep.map((o, i) => Object.assign(o, { _row: i + 2 })); // 詰めたあとの行番号でメモを作り直す
}

function now_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss"); }
function bool_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

// =====================================================================
//  認証
// =====================================================================
function hash_(password, salt) {
  // パスワードはそのまま保存せず、ソルト付きでハッシュ化を繰り返した値だけを保存する
  let h = salt + ':' + password;
  for (let i = 0; i < 300; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8));
  }
  return h;
}

function createSession_(memberId) {
  const token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  // 期限は「日本時間の翌日0時」。日付が変わるとこのトークンは使えなくなる
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const exp = new Date(new Date(today + 'T00:00:00+09:00').getTime() + 86400000).toISOString();
  // 期限切れセッションの掃除も兼ねる
  deleteWhere_('Sessions', s => new Date(s.expires_at) < new Date());
  append_('Sessions', { token: token, member_id: memberId, expires_at: exp });
  return token;
}

function auth_(req, need) {
  if (!req.token) throw new Error('LOGIN_REQUIRED');
  const s = readAll_('Sessions').find(x => x.token === req.token);
  if (!s || new Date(s.expires_at) < new Date()) throw new Error('LOGIN_REQUIRED');
  const m = readAll_('Members').find(x => x.id === s.member_id);
  if (!m || !bool_(m.active)) throw new Error('LOGIN_REQUIRED');
  if (need === 'admin' && !isAdmin_(m)) throw new Error('管理者のみの操作です');
  if (need === 'owner' && m.role !== 'owner') throw new Error('オーナーのみの操作です');
  return m;
}

function isAdmin_(m) { return m.role === 'admin' || m.role === 'owner'; }

/** 本人が入力するプロフィール項目のチェック（登録時と設定画面で共通） */
function profileFromReq_(req) {
  if (req.gender !== '男' && req.gender !== '女') throw new Error('性別を選んでください');
  const by = parseInt(req.birth_year, 10);
  const thisYear = new Date().getFullYear();
  if (!(by >= thisYear - 90 && by <= thisYear - 5)) throw new Error('生まれ年を選んでください');
  const level = parseInt(req.level, 10);
  if (!(level >= LEVEL_MIN && level <= LEVEL_MAX)) throw new Error('フットサル熟練度を選んでください');
  const title = String(req.title || '').trim();
  if (title && !titlesList_().some(t => t.title === title)) throw new Error('役職が一覧にありません');
  return { gender: req.gender, birth_year: by, level: level, title: title };
}

/**
 * 役職の反映ルール：参加費が変わる役職（金額が設定されている役職）は管理者の承認が必要。
 * それ以外（金額が空欄の役職・役職なし）はすぐ反映する。
 * 戻り値は Members に書き込む { title, title_pending }
 */
function titlePatch_(requested, current) {
  current = current || '';
  if (!requested) return { title: '', title_pending: '' };               // 「なし」はすぐ反映（割引がなくなる方向なので）
  if (requested === current) return { title: current, title_pending: '' };
  const t = titlesList_().find(x => x.title === requested);
  if (t && t.fee !== null) return { title: current, title_pending: requested }; // 承認待ちにする
  return { title: requested, title_pending: '' };
}

/** 新規登録の「紹介者」の選択肢：アカウント登録済みで在籍中のメンバー（名前だけ） */
function referrerList_() {
  return readAll_('Members').filter(m => m.pass_hash && bool_(m.active))
    .map(m => ({ id: m.id, name: m.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}

/**
 * 紹介者の入力値を確認する。
 *  'none' … 「（初参加ではない）」を選んだ → { not_first: true }
 *  メンバーID … その人を紹介者にする（初参加扱いは自動判定）
 */
function referrerFromReq_(req, selfId) {
  const r = String(req.referrer === undefined ? '' : req.referrer);
  if (!r) throw new Error('紹介者を選んでください（初参加でない人は「（初参加ではない）」）');
  if (r === 'none') return { not_first: true, referrer_id: '' };
  const m = readAll_('Members').find(x => x.id === r && bool_(x.active));
  if (!m || m.id === selfId) throw new Error('紹介者が見つかりません');
  return { not_first: false, referrer_id: m.id };
}

function titlesList_() {
  return readAll_('Titles').map(t => ({ title: t.title, fee: num_(t.fee), sort: Number(t.sort) || 99 }))
    .sort((a, b) => a.sort - b.sort);
}

function register_(req) {
  const name = String(req.name || '').trim();
  const pw = String(req.password || '');
  if (!name) throw new Error('名前を入力してください');
  if (name.length > 20) throw new Error('名前は20文字以内にしてください');
  if (pw.length < 4) throw new Error('パスワードは4文字以上にしてください');
  const members = readAll_('Members');
  const existing = members.find(m => m.name === name);
  // 名前の重複を先に確認（入力ミスより先に「もう登録済み」と伝えた方が分かりやすい）
  if (existing && existing.pass_hash) throw new Error('その名前はすでに登録されています。ログインしてください');
  const prof = profileFromReq_(req);
  const ref = referrerFromReq_(req, existing ? existing.id : '');
  const email = emailFromReq_(req.email);
  if (email) prof.email = email; // 任意。入れた人だけ
  const salt = Utilities.getUuid();
  let memberId;

  const hasOwner = members.some(m => m.role === 'owner');
  if (existing) {
    // 旧データから取り込んだ「アカウント未作成」のメンバーなら、そのまま引き継げる。
    // まだオーナーがいなければ、引き継いだ人をオーナーにする（旧データ取り込み後の最初の登録者）
    const becomeOwner = !hasOwner;
    update_('Members', existing._row, Object.assign({ pass_hash: hash_(pw, salt), salt: salt, active: true }, prof, ref,
      becomeOwner ? { title: prof.title, title_pending: '', role: 'owner' } : titlePatch_(prof.title, existing.title)));
    memberId = existing.id;
  } else {
    memberId = newId_('M');
    append_('Members', {
      id: memberId, name: name, pass_hash: hash_(pw, salt), salt: salt, gender: prof.gender,
      level: prof.level, birth_year: prof.birth_year,
      // 最初の登録者（オーナー）は承認する人がいないので、選んだ役職をそのまま反映
      title: hasOwner ? titlePatch_(prof.title, '').title : prof.title,
      title_pending: hasOwner ? titlePatch_(prof.title, '').title_pending : '',
      role: hasOwner ? 'member' : 'owner', // 最初の登録者がオーナー
      active: true, created_at: now_(), not_first: ref.not_first, referrer_id: ref.referrer_id, email: email,
    });
  }
  return { token: createSession_(memberId) };
}

function login_(req) {
  const name = String(req.name || '').trim();
  const m = readAll_('Members').find(x => x.name === name && bool_(x.active));
  const pw = String(req.password || '');
  // 管理者が登録した人（パスワード未設定）は、パスワード空欄でログインできる
  const ok = m && (m.pass_hash ? hash_(pw, m.salt) === m.pass_hash : pw === '');
  if (!ok) throw new Error('名前またはパスワードが違います');
  return { token: createSession_(m.id) };
}

function changePassword_(req) {
  const me = auth_(req);
  // パスワード未設定の人（管理者が登録した人）は、今のパスワードなしで設定できる
  if (me.pass_hash && hash_(String(req.oldPassword || ''), me.salt) !== me.pass_hash) throw new Error('今のパスワードが違います');
  if (String(req.newPassword || '').length < 4) throw new Error('パスワードは4文字以上にしてください');
  const salt = Utilities.getUuid();
  update_('Members', me._row, { pass_hash: hash_(req.newPassword, salt), salt: salt });
  return buildData_(me);
}

/** 本人によるプロフィール変更（マイページの設定画面から） */
function updateMyProfile_(req) {
  const me = auth_(req);
  const prof = profileFromReq_(req);
  const name = String(req.name || me.name).trim();
  if (!name) throw new Error('名前を入力してください');
  if (name !== me.name && readAll_('Members').some(m => m.name === name)) throw new Error('同じ名前のメンバーがいます');
  // オーナーは自分で承認できる立場なので即反映。それ以外は参加費が変わる役職だけ承認待ち
  const tp = me.role === 'owner' ? { title: prof.title, title_pending: '' } : titlePatch_(prof.title, me.title);
  const patch = Object.assign({ name: name }, prof, tp);
  if (req.email !== undefined) patch.email = emailFromReq_(req.email);
  update_('Members', me._row, patch);
  const updated = Object.assign({}, me, patch);
  recalcUpcomingFees_(updated);
  return buildData_(updated);
}

/**
 * キャラ（アバター）の保存。本人は自分の分、管理者は誰の分でも変更できる
 * （写真を見ながら管理者がまとめて設定する使い方もできるように）
 */
function setAvatar_(req) {
  const me = auth_(req);
  const targetId = req.member_id || me.id;
  if (targetId !== me.id && !isAdmin_(me)) throw new Error('他の人のキャラは管理者だけが変更できます');
  const m = readAll_('Members').find(x => x.id === targetId);
  if (!m) throw new Error('メンバーが見つかりません');
  const a = req.avatar || {};
  // 決められた選択肢だけを受け付ける（それ以外の値・余計な項目は捨てる）
  const ENUMS = {
    face: ['round', 'oval', 'square'],
    hair: ['short', 'twoblock', 'side', 'center', 'mash', 'spiky', 'mohawk', 'perm', 'wolf', 'buzz', 'shortbob', 'bob', 'long', 'wave', 'pony', 'twin', 'bun'],
    eyes: ['dot', 'round', 'smile', 'sharp', 'sleepy', 'wink', 'line'],
    brows: ['none', 'normal', 'thick', 'up', 'angry', 'worried'],
    mouth: ['grin', 'teeth', 'smile', 'smirk', 'cat', 'o', 'tongue', 'flat'],
    glasses: ['none', 'square', 'round', 'sun'],
    beard: ['none', 'stubble', 'mustache', 'full'],
    hat: ['none', 'cap', 'band', 'beanie'],
    pose: ['wave', 'idle', 'cheer', 'jump', 'kick', 'peace'],
  };
  const NUMS = { hairColor: 9, skin: 4, cloth: 9, hatColor: 9 }; // 0〜上限
  const clean = {};
  Object.keys(ENUMS).forEach(k => { clean[k] = ENUMS[k].includes(a[k]) ? a[k] : ENUMS[k][0]; });
  Object.keys(NUMS).forEach(k => { clean[k] = Math.min(NUMS[k], Math.max(0, parseInt(a[k], 10) || 0)); });
  // イラスト画像（任意）：GitHub Pages 上の img/avatars/〜 か https のURLだけ受け付ける
  const img = String(a.img || '').trim();
  clean.img = (img.length <= 300 && /^(https:\/\/[^\s"'<>]+|img\/avatars\/[\w\-.]+\.(png|webp|jpe?g|gif|svg))$/i.test(img)) ? img : '';
  clean.blush = a.blush !== false;
  clean.freckles = !!a.freckles;
  update_('Members', m._row, { avatar: JSON.stringify(clean) });
  return buildData_(targetId === me.id ? Object.assign({}, me, { avatar: JSON.stringify(clean) }) : me);
}

/** 役職の承認・却下（管理者） */
function approveTitle_(req) {
  const me = auth_(req, 'admin');
  const m = readAll_('Members').find(x => x.id === req.member_id);
  if (!m) throw new Error('メンバーが見つかりません');
  if (!m.title_pending) throw new Error('承認待ちの役職はありません');
  if (req.approve) {
    update_('Members', m._row, { title: m.title_pending, title_pending: '' });
    recalcUpcomingFees_(Object.assign({}, m, { title: m.title_pending }));
  } else {
    update_('Members', m._row, { title_pending: '' });
  }
  return buildData_(m.id === me.id ? Object.assign({}, me, req.approve ? { title: m.title_pending } : {}, { title_pending: '' }) : me);
}

/** 本人と、本人を紹介した人の参加費をまとめて見直す（紹介者の0円は紹介した人の初参加しだいで変わる） */
function recalcRelated_(member) {
  recalcUpcomingFees_(member);
  if (member.referrer_id) recalcById_(member.referrer_id);
}
function recalcById_(id) {
  const m = readAll_('Members').find(x => x.id === id);
  if (m) recalcUpcomingFees_(m);
}

/** 役職が変わったとき、今日以降・未払いの参加費を新しい役職で計算し直す */
function recalcUpcomingFees_(member) {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const ctx = feeCtx_();
  ctx.attendance.forEach(a => {
    if (a.member_id !== member.id || a.status !== 'yes' || bool_(a.paid)) return;
    const ev = ctx.events.find(e => e.id === a.event_id);
    if (!ev || ev.date < today) return;
    const f = feeInfo_(member, ev, ctx);
    if (Number(a.fee) !== f.fee || String(a.fee_note || '') !== f.note) {
      update_('Attendance', a._row, { fee: f.fee, fee_note: f.note });
    }
  });
}

// =====================================================================
//  画面に渡すデータ一式（権限によって見せる範囲を変える）
// =====================================================================
function getSettings_() {
  const o = Object.assign({}, DEFAULT_SETTINGS);
  readAll_('Settings').forEach(r => { o[r.key] = String(r.value); });
  let bibs;
  try { bibs = JSON.parse(o.bib_colors); } catch (e) { bibs = JSON.parse(DEFAULT_SETTINGS.bib_colors); }
  return {
    club_name: o.club_name,
    bib_colors: bibs,
    default_fee: Number(o.default_fee) || 0,
    opening_balance: Number(o.opening_balance) || 0,
  };
}

function setSetting_(key, value) {
  const r = readAll_('Settings').find(x => x.key === key);
  if (r) update_('Settings', r._row, { value: value });
  else append_('Settings', { key: key, value: value });
}

function strip_(o) {
  const c = Object.assign({}, o);
  delete c._row;
  return c;
}

let BATCH_ = false; // まとめて処理中は、1件ごとに画面データを作らない（最後に1回だけ作る）
function buildData_(me) {
  if (BATCH_) return null;
  const admin = isAdmin_(me);
  const members = readAll_('Members').map(m => {
    const o = {
      id: m.id, name: m.name, gender: m.gender, title: m.title, role: m.role,
      active: bool_(m.active), hasAccount: !!m.pass_hash, avatar: m.avatar || '',
    };
    if (admin) { // 熟練度・年齢は管理者にしか渡さない
      o.level = Number(m.level) || LEVEL_DEFAULT;
      o.birth_year = num_(m.birth_year);
      o.title_pending = m.title_pending || '';
      o.not_first = bool_(m.not_first);
      o.referrer_id = m.referrer_id || '';
      o.email = m.email || ''; // パスワード再設定のメールを送るため
    }
    return o;
  });
  const attendance = readAll_('Attendance').map(a => {
    const o = { id: a.id, event_id: a.event_id, member_id: a.member_id, status: a.status };
    if (admin || a.member_id === me.id) { // お金の情報は本人と管理者だけ
      o.fee = Number(a.fee) || 0;
      o.paid = bool_(a.paid);
      o.fee_note = a.fee_note || '';
    }
    return o;
  });
  // チーム・試合・得点は「配信済み」の開催日の分だけ一般メンバーに送る（下書きは管理者だけ）
  const events = readAll_('Events');
  // 過去の開催日（後から入力した記録など）は配信しなくても見える。今日以降の下書きだけ隠す
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const hidden = new Set(admin ? [] : events.filter(e => !e.published_at && String(e.date) >= today).map(e => e.id));
  const visible = r => !hidden.has(r.event_id);
  const matches = readAll_('Matches').filter(visible).map(m => Object.assign(strip_(m), {
    round: Number(m.round) || 1, slot: Number(m.slot) || 0,
    home_score: num_(m.home_score), away_score: num_(m.away_score),
    home_pk: num_(m.home_pk), away_pk: num_(m.away_pk),
    stage: Number(m.stage) || 1, status: m.status || '',
    home_members: idList_(m.home_members), away_members: idList_(m.away_members), label: m.label || '',
  }));
  return {
    me: { id: me.id, name: me.name, gender: me.gender, title: me.title, role: me.role, isAdmin: admin,
          level: Number(me.level) || LEVEL_DEFAULT, birth_year: num_(me.birth_year),
          created_at: String(me.created_at || '').slice(0, 10), avatar: me.avatar || '', title_pending: me.title_pending || '',
          not_first: bool_(me.not_first), referrer_id: me.referrer_id || '',
          hasPassword: !!me.pass_hash, email: me.email || '',
          referred: readAll_('Members').filter(m => m.referrer_id === me.id).map(m => m.id) },
    members: members,
    // 日付が過ぎた開催日は、自動で「終了」として渡す（シートは書き換えない。毎晩の自動処理もいらない）
    events: events.map(e => Object.assign(strip_(e), { fee_default: num_(e.fee_default), stage: Number(e.stage) || 1,
      status: String(e.date) < today ? 'done' : e.status, teams_fixed: bool_(e.teams_fixed) })),
    attendance: attendance,
    teams: readAll_('Teams').filter(visible).map(t => Object.assign(strip_(t), { stage: stageOf_(t) })),
    matches: matches,
    goals: readAll_('Goals').filter(visible).map(g => ({ id: g.id, event_id: g.event_id, match_id: g.match_id, member_id: g.member_id, team_key: g.team_key })),
    titles: titlesList_(),
    history: readAll_('TeamHistory').map(h => ({ date: h.date, session: h.session, team: String(h.team), member_id: h.member_id })),
    settings: getSettings_(),
    ledger: admin ? readAll_('Ledger').map(l => Object.assign(strip_(l), { amount: Number(l.amount) || 0 })) : [],
  };
}

// =====================================================================
//  出欠・参加費
// =====================================================================
/** 行の「部」（空欄は第1部） */
const stageOf_ = x => Number(x.stage) || 1;
/** その開催日の、いまの部のチーム行 */
const stageTeams_ = (ev, stage) => readAll_('Teams').filter(t => t.event_id === ev.id && stageOf_(t) === (stage || stageOf_(ev)));
/** チームが固定されているか（OKを押した、または試合の形式が決まっている） */
const teamsLocked_ = ev => bool_(ev.teams_fixed) || !!ev.format;
function assertTeamsEditable_(ev) {
  if (teamsLocked_(ev)) throw new Error('試合が始まっているので、チームは変更できません。「試合を終えて再度チーム分けする」から組み直してください');
}

function getEvent_(id) {
  const ev = readAll_('Events').find(e => e.id === id);
  if (!ev) throw new Error('開催日が見つかりません');
  return ev;
}

/** 参加費の計算に使うシートをまとめて読む（何度も読み直さないため） */
function feeCtx_() {
  return {
    titles: readAll_('Titles'), settings: getSettings_(), events: readAll_('Events'),
    attendance: readAll_('Attendance'), history: readAll_('TeamHistory'), members: readAll_('Members'),
  };
}

/**
 * 初参加かどうか：「初参加ではない」が付いておらず、
 * その開催日より前に「参加」の記録もチーム分け実績も無い人
 */
function isFirst_(member, ev, ctx) {
  if (bool_(member.not_first)) return false;
  const dateOf = {};
  ctx.events.forEach(e => { dateOf[e.id] = e.date; });
  const before = d => d && String(d) < ev.date;
  if (ctx.attendance.some(a => a.member_id === member.id && a.status === 'yes' && a.event_id !== ev.id && before(dateOf[a.event_id]))) return false;
  if (ctx.history.some(h => h.member_id === member.id && before(String(h.date).slice(0, 10)))) return false;
  return true;
}

/**
 * 参加費の決め方：役職に金額が設定されていればそれ、なければ開催日の参加費、なければ既定値。
 * ただし初参加の人は 0円（note: 'first'）、その人の紹介者も同じ日は 0円（note: 'referrer'）。
 * 役職ですでに0円の人は役職のほうを優先する
 */
function feeInfo_(member, ev, ctx) {
  ctx = ctx || feeCtx_();
  let fee;
  const t = ctx.titles.find(x => member.title && x.title === member.title);
  if (t && num_(t.fee) !== null) fee = Number(t.fee);
  else if (num_(ev.fee_default) !== null) fee = Number(ev.fee_default);
  else fee = ctx.settings.default_fee;
  if (fee > 0 && isFirst_(member, ev, ctx)) return { fee: 0, note: 'first' };
  // 紹介した人がこの日に初参加で参加するなら、紹介者も0円
  if (fee > 0 && ctx.members.some(r => r.referrer_id === member.id && bool_(r.active) &&
      ctx.attendance.some(a => a.event_id === ev.id && a.member_id === r.id && a.status === 'yes') &&
      isFirst_(r, ev, ctx))) return { fee: 0, note: 'referrer' };
  return { fee: fee, note: '' };
}

function upsertAttendance_(ev, member, status, newId) {
  const rows = readAll_('Attendance');
  const cur = rows.find(a => a.event_id === ev.id && a.member_id === member.id);
  if (cur) {
    const patch = { status: status, updated_at: now_() };
    if (status === 'yes' && !bool_(cur.paid)) { // 未払いなら最新の役職・初参加判定で再計算
      const f = feeInfo_(member, ev);
      patch.fee = f.fee; patch.fee_note = f.note;
    }
    update_('Attendance', cur._row, patch);
  } else {
    const f = status === 'yes' ? feeInfo_(member, ev) : { fee: 0, note: '' };
    append_('Attendance', {
      id: newId || newId_('A'), event_id: ev.id, member_id: member.id, status: status,
      fee: f.fee, fee_note: f.note, paid: false, paid_at: '', updated_at: now_(),
    });
  }
  // 参加・取り消しで「どの回が初参加か」「紹介者が0円か」が変わるので、ほかの回・紹介者の参加費も見直す
  recalcRelated_(member);
}

function rsvp_(req) {
  const me = auth_(req);
  const ev = getEvent_(req.event_id);
  if (ev.status !== 'open' || String(ev.date) < Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd')) throw new Error('この開催日の受付は締め切られています');
  upsertAttendance_(ev, me, req.status === 'yes' ? 'yes' : 'no', req.attendance_id);
  return buildData_(me);
}

/** 本人が「初参加ではない」と申告 → 初参加扱いを外して参加費を通常に戻す */
function declareNotFirst_(req) {
  const me = auth_(req);
  update_('Members', me._row, { not_first: true });
  const m = Object.assign({}, me, { not_first: true });
  recalcRelated_(m);
  return buildData_(m);
}

function setAttendance_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  const m = readAll_('Members').find(x => x.id === req.member_id);
  if (!m) throw new Error('メンバーが見つかりません');
  upsertAttendance_(ev, m, req.status === 'yes' ? 'yes' : 'no', req.attendance_id);
  return buildData_(me);
}

function setPayment_(req) {
  const me = auth_(req, 'admin');
  const a = readAll_('Attendance').find(x => x.id === req.attendance_id);
  if (!a) throw new Error('出欠データが見つかりません');
  const patch = {};
  if (req.fee !== undefined) {
    patch.fee = Number(req.fee) || 0;
    patch.fee_note = ''; // 手で金額を決めたら「初参加」の注記は外す
  }
  if (req.paid !== undefined) {
    patch.paid = !!req.paid;
    patch.paid_at = req.paid ? now_() : '';
  }
  update_('Attendance', a._row, patch);
  return buildData_(me);
}

// =====================================================================
//  開催日
// =====================================================================
function saveEvent_(req) {
  const me = auth_(req, 'admin');
  const e = req.event || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) throw new Error('日付を入力してください');
  const data = {
    date: e.date, start_time: e.start_time || '', place: e.place || '',
    fee_default: (e.fee_default === '' || e.fee_default === undefined) ? '' : Number(e.fee_default),
    status: ['open', 'closed', 'done'].includes(e.status) ? e.status : 'open',
    note: e.note || '',
  };
  const cur = e.id && readAll_('Events').find(x => x.id === e.id);
  if (cur) {
    update_('Events', cur._row, data);
  } else { // 新規（IDは画面側で決めたものを使う。なければここで発行）
    append_('Events', Object.assign({ id: e.id || newId_('E'), format: '', stage: 1, created_at: now_() }, data));
  }
  return buildData_(me);
}

function deleteEvent_(req) {
  const me = auth_(req, 'admin');
  const id = req.event_id;
  deleteWhere_('Goals', g => g.event_id === id);
  deleteWhere_('Matches', m => m.event_id === id);
  deleteWhere_('Teams', t => t.event_id === id);
  deleteWhere_('Attendance', a => a.event_id === id);
  deleteWhere_('Events', e => e.id === id);
  return buildData_(me);
}

// =====================================================================
//  チーム分け（旧アプリのアルゴリズムを移植＋入れ替えによる改善を追加）
//   優先順位：①男女比・人数 ②熟練度 ③年齢 ④過去に同じチームになった回数
// =====================================================================
/** その日の試合実績：試合（スコアか開始・終了の記録）がある部で、同じチームだったペアと回数 */
function dayPlayedPairs_(eventId) {
  const played = {};
  const groups = {};
  const add = (k, id) => { (groups[k] = groups[k] || new Set()).add(id); };
  readAll_('Matches').forEach(m => {
    if (m.event_id !== eventId || !(m.status || m.home_score !== '' || m.away_score !== '')) return;
    played[stageOf_(m)] = true;
    // 手入力の出場メンバーがある試合は、そのメンバーも「同じチーム」として数える
    idList_(m.home_members).forEach(id => add(stageOf_(m) + '|' + m.home, id));
    idList_(m.away_members).forEach(id => add(stageOf_(m) + '|' + m.away, id));
  });
  readAll_('Teams').forEach(t => {
    if (t.event_id === eventId && played[stageOf_(t)]) add(stageOf_(t) + '|' + t.team_key, t.member_id);
  });
  const avoid = {};
  Object.values(groups).forEach(set => { const ids = Array.from(set); ids.forEach(a => ids.forEach(b => {
    if (a < b) { const k = pairKey_(a, b); avoid[k] = (avoid[k] || 0) + 1; }
  })); });
  return avoid;
}

function makeTeams_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  const n = parseInt(req.team_count, 10);
  if (!(n >= 2 && n <= 8)) throw new Error('チーム数は2〜8にしてください');

  const members = readAll_('Members');
  const players = readAll_('Attendance')
    .filter(a => a.event_id === ev.id && a.status === 'yes')
    .map(a => members.find(m => m.id === a.member_id))
    .filter(Boolean)
    .map(m => ({ id: m.id, gender: m.gender, level: Number(m.level) || LEVEL_DEFAULT, age: ageOf_(m.birth_year) }));
  if (players.length < n) throw new Error('参加者（' + players.length + '人）がチーム数（' + n + '）より少ないです');

  // 年齢が未登録の人は、参加者の平均年齢として扱う（チームの年齢バランス計算に使うだけ）
  const known = players.filter(p => p.age !== null);
  const avgAge = known.length ? known.reduce((s, p) => s + p.age, 0) / known.length : 30;
  players.forEach(p => { if (p.age === null) p.age = avgAge; });

  const history = pairCounts_(ev.id);
  // その日の試合実績（試合をした部のチーム）で同じチームだったペアを避ける
  assertTeamsEditable_(ev);
  const curTeams = stageTeams_(ev);
  const avoid = dayPlayedPairs_(ev.id);
  const prevKeys = Array.from(new Set(curTeams.map(t => t.team_key))).sort();
  // やり直したのに、いまと全く同じ分け方になったときだけ引き直す
  const sig = groups => groups.map(g => g.slice().sort().join(',')).sort().join('|');
  const curGroups = {};
  curTeams.forEach(t => (curGroups[t.team_key] = curGroups[t.team_key] || []).push(t.member_id));
  const curSig = sig(Object.values(curGroups));
  let teams = divideTeams(players, n, history, avoid);
  for (let i = 0; i < 5 && sig(teams.map(t => t.map(p => p.id))) === curSig; i++) teams = divideTeams(players, n, history, avoid);

  const bibs = getSettings_().bib_colors;
  const rows = [];
  const stage = stageOf_(ev);
  teams.forEach((team, i) => team.forEach(p => rows.push({
    event_id: ev.id, team_key: TEAM_KEYS[i], bib_color: bibs[i % bibs.length] || '', member_id: p.id, stage: stage,
  })));
  deleteWhere_('Teams', t => t.event_id === ev.id && stageOf_(t) === stage);
  appendMany_('Teams', rows);
  update_('Events', ev._row, { published_at: '' }); // 中身が変わったので下書きに戻す
  // 試合の設定は残す：チーム数が同じなら対戦表（A対B…）はそのまま使える。
  // チーム数が変わったときだけ、いまの部を同じ形式で作り直す
  const newKeys = TEAM_KEYS.slice(0, n);
  if (ev.format && prevKeys.join() !== newKeys.join()) {
    const stage = Number(ev.stage) || 1;
    const cur = readAll_('Matches').filter(m => m.event_id === ev.id && (Number(m.stage) || 1) === stage);
    const rounds = Math.max(1, ...cur.map(m => Number(m.round) || 1));
    const was = BATCH_;
    BATCH_ = true; // 途中で画面データを作らない
    try {
      saveMatches_({ token: req.token, event_id: ev.id, stage: stage, format: ev.format,
        rows: ev.format === 'league' ? buildLeague(newKeys, rounds) : buildTournament(shuffle_(newKeys.slice())) });
    } finally { BATCH_ = was; }
  }
  return buildData_(me);
}

function ageOf_(birthYear) {
  const by = num_(birthYear);
  return by ? new Date().getFullYear() - by : null;
}

/** 過去の開催で同じチームだったペアの回数（今回の開催は除く） */
function pairCounts_(excludeEventId) {
  const groups = {};
  readAll_('Teams').forEach(t => {
    if (t.event_id === excludeEventId) return;
    const k = t.event_id + '|' + stageOf_(t) + '|' + t.team_key;
    (groups[k] = groups[k] || []).push(t.member_id);
  });
  // アプリ導入前の実績（KUMIWAKE）も「同じチームになった回数」に含める
  readAll_('TeamHistory').forEach(h => {
    const k = 'H|' + h.session + '|' + h.team;
    (groups[k] = groups[k] || []).push(h.member_id);
  });
  const counts = {};
  Object.keys(groups).forEach(k => {
    const ids = groups[k];
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const key = [ids[i], ids[j]].sort().join('|');
      counts[key] = (counts[key] || 0) + 1;
    }
  });
  return counts;
}





/**
 * 画面側で作ったチーム分けをそのまま保存する（チーム分けの計算は画面側で一瞬で終わらせる）
 * req.teams = [{ key: 'A', bib: 'オレンジ', member_ids: [...] }, ...]
 * 試合の設定はここでは触らない（チーム数が変わったときは、画面側が同じ形式で作り直した saveMatches を続けて送ってくる）
 */
function saveTeams_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  assertTeamsEditable_(ev);
  const stage = stageOf_(ev);
  const known = new Set(readAll_('Members').map(m => m.id));
  const rows = [];
  const seen = new Set();
  (req.teams || []).forEach(t => {
    const key = String(t.key || '').trim();
    if (!key) return;
    (t.member_ids || []).forEach(id => {
      if (!known.has(id) || seen.has(id)) return; // 存在しない人・二重登録は無視
      seen.add(id);
      rows.push({ event_id: ev.id, team_key: key, bib_color: t.bib || '', member_id: id, stage: stage });
    });
  });
  deleteWhere_('Teams', t => t.event_id === ev.id && stageOf_(t) === stage);
  appendMany_('Teams', rows);
  update_('Events', ev._row, { published_at: '' }); // 中身が変わったので下書きに戻す
  return buildData_(me);
}

/** 画面側で作った対戦表（いまの部の分）で置き換える。req.rows に id・type・round・slot・home・away… が入っている */
function saveMatches_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  if (req.format !== 'league' && req.format !== 'tournament') throw new Error('リーグ戦かトーナメントかを選んでください');
  const stage = Math.max(1, parseInt(req.stage, 10) || Number(ev.stage) || 1);
  const old = new Set(readAll_('Matches').filter(m => m.event_id === ev.id && (Number(m.stage) || 1) === stage).map(m => m.id));
  const rows = (req.rows || []).map(r => ({
    id: r.id || newId_('G'), event_id: ev.id, type: r.type === 'tournament' ? 'tournament' : 'league',
    round: Number(r.round) || 1, slot: Number(r.slot) || 0, home: r.home || '', away: r.away || '',
    next_match_id: r.next_match_id || '', next_side: r.next_side || '', stage: stage, status: '', updated_at: now_(),
  }));
  deleteWhere_('Goals', g => old.has(g.match_id));
  deleteWhere_('Matches', m => old.has(m.id));
  appendMany_('Matches', rows);
  update_('Events', ev._row, { format: req.format, stage: stage });
  return buildData_(me);
}

/** 試合を1つ手で追加する（過去の記録の入力用など）。形式が決まっていない開催日はリーグ戦扱いにする */
function addMatch_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  if (!req.home || !req.away || req.home === req.away) throw new Error('対戦する2チームを選んでください');
  const stage = Number(ev.stage) || 1;
  const same = readAll_('Matches').filter(m => m.event_id === ev.id && (Number(m.stage) || 1) === stage);
  const val = v => (v === '' || v === null || v === undefined) ? '' : Math.max(0, parseInt(v, 10) || 0);
  append_('Matches', {
    id: req.id || newId_('G'), event_id: ev.id, type: 'league', round: 1, slot: same.length,
    home: req.home, away: req.away, home_score: val(req.home_score), away_score: val(req.away_score),
    stage: stage, status: req.status === 'done' ? 'done' : '', updated_at: now_(),
  });
  if (!ev.format) update_('Events', ev._row, { format: 'league', stage: stage });
  return buildData_(me);
}

/** 試合を1つ消す（得点者も一緒に消す。トーナメントの次の試合への進出も外す） */
function deleteMatch_(req) {
  const me = auth_(req, 'admin');
  const m = readAll_('Matches').find(x => x.id === req.match_id);
  if (!m) throw new Error('試合が見つかりません');
  if (m.next_match_id) {
    const next = readAll_('Matches').find(x => x.id === m.next_match_id);
    if (next) { const p = {}; p[m.next_side] = ''; update_('Matches', next._row, p); }
  }
  deleteWhere_('Goals', g => g.match_id === m.id);
  deleteWhere_('Matches', x => x.id === m.id);
  return buildData_(me);
}

/**
 * 過去の開催日に、同じ日付の「チーム分け実績（KUMIWAKE）」をチームとして取り込む。
 * 何回目（session）かを選べる。チーム番号 1,2,3… を A,B,C… に置き換え、参加の記録もつける
 */
function importHistoryTeams_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  const sameDay = readAll_('TeamHistory').filter(h => String(h.date).slice(0, 10) === ev.date);
  if (!sameDay.length) throw new Error('この日付のチーム分け実績がありません');
  // 同じ日に何回か分けている場合は、指定の回（なければ最初の回）を使う。同じ人が二重に入らないようにする
  const session = req.session || sameDay.map(h => String(h.session)).sort()[0];
  const seen = new Set();
  const hist = sameDay.filter(h => String(h.session) === String(session) && !seen.has(h.member_id) && seen.add(h.member_id));
  const teamNos = Array.from(new Set(hist.map(h => String(h.team)))).sort((a, b) => (Number(a) || 0) - (Number(b) || 0) || a.localeCompare(b));
  const bibs = getSettings_().bib_colors;
  const keyOf = {};
  teamNos.forEach((t, i) => { keyOf[t] = TEAM_KEYS[i] || ('T' + t); });
  assertTeamsEditable_(ev);
  const stage = stageOf_(ev);
  deleteWhere_('Teams', t => t.event_id === ev.id && stageOf_(t) === stage);
  appendMany_('Teams', hist.map(h => ({ event_id: ev.id, team_key: keyOf[String(h.team)], bib_color: bibs[teamNos.indexOf(String(h.team)) % bibs.length] || '', member_id: h.member_id, stage: stage })));
  const att = readAll_('Attendance');
  const members = readAll_('Members');
  hist.forEach(h => {
    const m = members.find(x => x.id === h.member_id);
    if (m && !att.some(a => a.event_id === ev.id && a.member_id === m.id && a.status === 'yes')) upsertAttendance_(ev, m, 'yes');
  });
  return buildData_(me);
}

/** 管理者が確認したチーム・対戦表を、みんなのマイページに配信する（publish=false で取り下げ） */
function publishTeams_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  if (req.publish === false) {
    update_('Events', ev._row, { published_at: '' });
    return buildData_(me);
  }
  if (!stageTeams_(ev).length) throw new Error('先にチーム分けをしてください');
  const patch = { published_at: now_() };
  if (req.fix) patch.teams_fixed = true; // 「OK！このチームで決定」：配信と同時にチームを固定する
  update_('Events', ev._row, patch);
  // 過去の開催日（後から記録を入力している日）には通知を送らない
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const notice = String(ev.date) >= today ? notifyTeamsPublished_(Object.assign({}, ev, patch)) : '';
  return Object.assign(buildData_(me), { notice: notice });
}

// =====================================================================
//  通知（OneSignal の Webプッシュ）
//   ・送信用の APIキー は「プロジェクトの設定 → スクリプト プロパティ」の ONESIGNAL_API_KEY に保存する
//     （コードに書くと GitHub に公開されてしまうため）
//   ・宛先は「アプリのメンバーID」。メンバーが「通知を受け取る」を押した端末にだけ届く
// =====================================================================
const ONESIGNAL_APP_ID = '805be437-256b-43b9-9e40-0278ab12dd6f';
const SITE_URL = 'https://reon-matsuda.github.io/futsal-club/';

/**
 * OneSignal に1通送る。戻り値 { ok, error }。
 * OneSignal は「宛先に届けられる端末が1台もない」場合も 200 を返し、本文の errors に理由を入れてくるので、そこも見る
 */
function sendPush_(memberIds, heading, message) {
  const key = PropertiesService.getScriptProperties().getProperty('ONESIGNAL_API_KEY');
  if (!key) return { ok: false, error: '通知のAPIキーが設定されていません' };
  if (!memberIds.length) return { ok: false, error: '宛先がいません' };
  const res = UrlFetchApp.fetch('https://api.onesignal.com/notifications?c=push', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Key ' + key },
    payload: JSON.stringify({
      app_id: ONESIGNAL_APP_ID,
      target_channel: 'push',
      include_aliases: { external_id: memberIds },
      // en は必須（端末の言語が日本語以外のときに表示される）。同じ文面を入れておく
      headings: { en: heading, ja: heading },
      contents: { en: message, ja: message },
      url: SITE_URL,
      chrome_web_icon: SITE_URL + 'img/icons/icon-256.png', // 通知に出すアイコン（ボールのキャラ）
    }),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  let body = {};
  try { body = JSON.parse(res.getContentText() || '{}'); } catch (e) { /* 本文がJSONでないときは空として扱う */ }
  if (code >= 300) {
    console.warn('OneSignal error ' + code + ': ' + res.getContentText());
    return { ok: false, error: code === 401 || code === 403 ? 'APIキーが正しくありません（' + code + '）' : 'OneSignalの送信エラー（' + code + '）' };
  }
  if (!body.id || body.errors) {
    console.warn('OneSignal not delivered: ' + res.getContentText());
    return { ok: false, error: '通知を受け取れる端末が登録されていません（マイページの「通知を受け取る」をもう一度押してください）' };
  }
  return { ok: true };
}

/** チーム配信のお知らせ：チームごとに「あなたは Bチーム・ビブス黄色」と送る */
function notifyTeamsPublished_(ev) {
  if (!PropertiesService.getScriptProperties().getProperty('ONESIGNAL_API_KEY')) return '（通知は未設定です）';
  const going = new Set(readAll_('Attendance').filter(a => a.event_id === ev.id && a.status === 'yes').map(a => a.member_id));
  const teams = {};
  stageTeams_(ev).filter(t => going.has(t.member_id)).forEach(t => {
    (teams[t.team_key] = teams[t.team_key] || { bib: t.bib_color, ids: [] }).ids.push(t.member_id);
  });
  const md = String(ev.date).slice(5).replace('-', '/').replace(/^0/, '');
  let sent = 0, failed = 0;
  Object.keys(teams).sort().forEach(key => {
    const t = teams[key];
    const ok = (() => {
      try {
        return sendPush_(t.ids, 'チームが発表されました！',
          md + ' あなたは ' + key + 'チーム' + (t.bib ? '・ビブスは「' + t.bib + '」' : '') + 'です⚽ マイページで確認してください').ok;
      } catch (e) { console.warn(e); return false; }
    })();
    if (ok) sent += t.ids.length; else failed++;
  });
  return failed ? '（通知の送信に失敗したチームがあります）' : '（参加者 ' + sent + '人に通知を送りました。通知をオンにしている人に届きます）';
}

/** 管理者が自分にテスト通知を送る */
function testPush_(req) {
  const me = auth_(req, 'admin');
  if (!PropertiesService.getScriptProperties().getProperty('ONESIGNAL_API_KEY')) throw new Error('通知のAPIキーがまだ設定されていません（スクリプト プロパティ ONESIGNAL_API_KEY）');
  const r = sendPush_([me.id], 'テスト通知', 'フットサル部アプリからのテスト通知です🔔');
  if (!r.ok) throw new Error('テスト通知を送れませんでした：' + r.error);
  return Object.assign(buildData_(me), { notice: 'テスト通知を送りました。数秒で届きます' });
}

function moveMember_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  assertTeamsEditable_(ev);
  update_('Events', ev._row, { published_at: '' }); // メンバーが動いたので下書きに戻す
  const rows = stageTeams_(ev);
  const cur = rows.find(t => t.member_id === req.member_id);
  const target = rows.find(t => t.team_key === req.team_key);
  if (!target) throw new Error('移動先のチームがありません');
  if (cur) {
    update_('Teams', cur._row, { team_key: target.team_key, bib_color: target.bib_color });
  } else {
    append_('Teams', { event_id: req.event_id, team_key: target.team_key, bib_color: target.bib_color, member_id: req.member_id, stage: stageOf_(ev) });
  }
  return buildData_(me);
}

// =====================================================================
//  対戦表（リーグ戦／トーナメント）
// =====================================================================
/**
 * いまの部（stage）の試合を「リーグ戦」か「トーナメント」で作る。
 * 同じ部の対戦表がすでにあれば作り直す（前の部の試合はそのまま残る）
 */
function makeMatches_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  const keys = Array.from(new Set(stageTeams_(ev).map(t => t.team_key))).sort();
  if (keys.length < 2) throw new Error('先にチーム分けをしてください');
  if (req.format !== 'league' && req.format !== 'tournament') throw new Error('リーグ戦かトーナメントかを選んでください');
  const format = req.format;
  const stage = Number(ev.stage) || 1;
  const rows = format === 'league'
    ? buildLeague(keys, Math.max(1, parseInt(req.rounds, 10) || 1))
    : buildTournament(shuffle_(keys.slice()));
  rows.forEach(r => { r.event_id = ev.id; r.stage = stage; r.status = ''; r.updated_at = now_(); });
  const old = new Set(readAll_('Matches').filter(m => m.event_id === ev.id && (Number(m.stage) || 1) === stage).map(m => m.id));
  deleteWhere_('Goals', g => old.has(g.match_id));
  deleteWhere_('Matches', m => old.has(m.id));
  appendMany_('Matches', rows);
  // 配信済みならそのまま見えるようにする（チームは変わっていないので、試合の追加・切り替えは確認なしで反映）
  update_('Events', ev._row, { format: format, stage: stage });
  return buildData_(me);
}

/**
 * 「リーグ（トーナメント）をやめて新しく試合を設定する」。
 * 終わった試合は記録として残し、まだやっていない試合は消して、次の部の形式選びに戻る
 */
function endStage_(req) {
  const me = auth_(req, 'admin');
  const ev = getEvent_(req.event_id);
  const stage = Number(ev.stage) || 1;
  const goals = readAll_('Goals');
  const ms = readAll_('Matches').filter(m => m.event_id === ev.id && (Number(m.stage) || 1) === stage);
  const played = m => num_(m.home_score) !== null || num_(m.away_score) !== null || m.status === 'live' || m.status === 'done' ||
    goals.some(g => g.match_id === m.id);
  const keep = new Set(ms.filter(played).map(m => m.id));
  const drop = new Set(ms.filter(m => !keep.has(m.id)).map(m => m.id));
  deleteWhere_('Matches', m => drop.has(m.id));
  readAll_('Matches').filter(m => keep.has(m.id) && m.status !== 'done').forEach(m => update_('Matches', m._row, {
    status: 'done', home_score: m.home_score === '' ? 0 : m.home_score, away_score: m.away_score === '' ? 0 : m.away_score,
  }));
  // 1試合もやっていなければ同じ部をやり直し、やっていれば次の部へ
  const next = keep.size ? stage + 1 : stage;
  const patch = { format: '', stage: next };
  if (req.next === 'same') {
    // 同じチームのまま次の形式へ：今のチームを次の部にも写す（チームは固定のまま）
    if (next !== stage) appendMany_('Teams', stageTeams_(ev, stage).map(t => ({ event_id: ev.id, team_key: t.team_key, bib_color: t.bib_color, member_id: t.member_id, stage: next })));
    patch.teams_fixed = true;
  } else {
    // 組み直す：チームの固定を外し、新しいチームを配信するまでは下書き
    patch.teams_fixed = '';
    patch.published_at = '';
  }
  update_('Events', ev._row, patch);
  return buildData_(me);
}

/** 試合の進行：'live'＝試合開始、'done'＝試合終了、''＝これからに戻す */
function setMatchStatus_(req) {
  const me = auth_(req, 'admin');
  const all = readAll_('Matches');
  const m = all.find(x => x.id === req.match_id);
  if (!m) throw new Error('試合が見つかりません');
  const st = ['live', 'done'].includes(req.status) ? req.status : '';
  if (st === 'live') {
    if (!m.home || !m.away) throw new Error('対戦チームが決まっていません');
    // コートは1面の想定：ほかに試合中のものがあれば終わらせる（スコア未入力なら「これから」に戻す）
    all.filter(x => x.event_id === m.event_id && x.id !== m.id && x.status === 'live').forEach(x => {
      update_('Matches', x._row, { status: num_(x.home_score) !== null && num_(x.away_score) !== null ? 'done' : '' });
    });
  }
  const p = { status: st, updated_at: now_() };
  if (st === 'done') { // 点が入らずに終わった試合は 0-0
    if (m.home_score === '') p.home_score = 0;
    if (m.away_score === '') p.away_score = 0;
  }
  update_('Matches', m._row, p);
  return buildData_(me);
}




function saveScore_(req) {
  const me = auth_(req, 'admin');
  const all = readAll_('Matches');
  const m = all.find(x => x.id === req.match_id);
  if (!m) throw new Error('試合が見つかりません');
  const val = v => (v === '' || v === null || v === undefined) ? '' : Math.max(0, parseInt(v, 10) || 0);
  const patch = {
    home_score: val(req.home_score), away_score: val(req.away_score),
    home_pk: val(req.home_pk), away_pk: val(req.away_pk), updated_at: now_(),
  };
  update_('Matches', m._row, patch);
  if (m.type === 'tournament' && m.next_match_id) {
    // 勝者を次の試合へ自動で進める（結果を消したら次の枠も空ける）
    const next = all.find(x => x.id === m.next_match_id);
    if (next) {
      const p = {};
      p[m.next_side] = winnerOf(Object.assign({}, m, patch));
      update_('Matches', next._row, p);
    }
  }
  return buildData_(me);
}

/** カンマ区切りのID → 配列 */
const idList_ = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);

/** その試合でメンバーがどちらのチームか（手入力の出場メンバーがあればそれ、なければその部のチーム）。出ていなければ '' */
function sideKeyOf_(m, memberId) {
  const hm = idList_(m.home_members), am = idList_(m.away_members);
  if (hm.length || am.length) return hm.includes(memberId) ? m.home : am.includes(memberId) ? m.away : '';
  const t = readAll_('Teams').find(x => x.event_id === m.event_id && stageOf_(x) === stageOf_(m) && x.member_id === memberId);
  return t && (t.team_key === m.home || t.team_key === m.away) ? t.team_key : '';
}

/**
 * 試合履歴の追加・修正（管理者）。出場メンバーはその日の参加者から手で選ぶ
 *  req.match = { id, event_id, stage, type, label, home, away, home_score, away_score, home_pk, away_pk, home_members[], away_members[] }
 *  修正で出場メンバーから外れた人のゴールは消し、チームが変わった人のゴールは付け替える
 */
function saveMatchRecord_(req) {
  const me = auth_(req, 'admin');
  const r = req.match || {};
  const ev = getEvent_(r.event_id);
  const home = String(r.home || ''), away = String(r.away || '');
  if (!TEAM_KEYS.includes(home) || !TEAM_KEYS.includes(away) || home === away) throw new Error('対戦する2チームを選んでください');
  const memberIds = new Set(readAll_('Members').map(x => x.id));
  const hm = Array.from(new Set((r.home_members || []).map(String))).filter(id => memberIds.has(id));
  const am = Array.from(new Set((r.away_members || []).map(String))).filter(id => memberIds.has(id) && !hm.includes(id));
  if (!hm.length || !am.length) throw new Error('両チームの出場メンバーを選んでください');
  const val = v => (v === '' || v === null || v === undefined) ? '' : Math.max(0, parseInt(v, 10) || 0);
  const type = r.type === 'tournament' ? 'tournament' : 'league';
  const stage = Math.max(1, parseInt(r.stage, 10) || Number(ev.stage) || 1);
  const scored = val(r.home_score) !== '' && val(r.away_score) !== '';
  const fields = {
    type: type, home: home, away: away, stage: stage, label: type === 'tournament' ? String(r.label || '').slice(0, 20) : '',
    home_score: val(r.home_score), away_score: val(r.away_score),
    home_pk: type === 'tournament' ? val(r.home_pk) : '', away_pk: type === 'tournament' ? val(r.away_pk) : '',
    home_members: hm.join(','), away_members: am.join(','), updated_at: now_(),
  };
  const cur = readAll_('Matches').find(x => x.id === r.id);
  if (cur) {
    if (cur.event_id !== ev.id) throw new Error('試合が見つかりません');
    if (scored && cur.status !== 'live') fields.status = 'done';
    update_('Matches', cur._row, fields);
    const after = Object.assign({}, cur, fields);
    // 出場メンバーが変わったら、ゴールを付け替える（出ていない人のゴールは消す）
    // 行番号がずれないよう、付け替え（更新）を先にしてから、まとめて消す
    const drop = new Set();
    readAll_('Goals').filter(g => g.match_id === cur.id).forEach(g => {
      const key = g.member_id ? sideKeyOf_(after, g.member_id) : (g.team_key === cur.home ? home : g.team_key === cur.away ? away : '');
      if (!key) drop.add(g.id);
      else if (key !== g.team_key) update_('Goals', g._row, { team_key: key });
    });
    if (drop.size) deleteWhere_('Goals', g => drop.has(g.id));
  } else {
    const same = readAll_('Matches').filter(m => m.event_id === ev.id && stageOf_(m) === stage);
    append_('Matches', Object.assign({
      id: r.id || newId_('G'), event_id: ev.id, round: 1, slot: same.length, youtube_url: '', next_match_id: '', next_side: '',
      status: scored ? 'done' : '',
    }, fields));
  }
  return buildData_(me);
}

/** 得点者の記録。delta=1 で1点追加、-1 で1点取り消し */
function addGoal_(req) {
  const me = auth_(req, 'admin');
  const m = readAll_('Matches').find(x => x.id === req.match_id);
  if (!m) throw new Error('試合が見つかりません');
  if (Number(req.delta) < 0) {
    // 取り消し：ゴールの番号を指定されたらそのゴール、なければその人の最後のゴール
    const goals = readAll_('Goals').filter(g => g.match_id === m.id && (req.goal_id ? g.id === req.goal_id : g.member_id === req.member_id));
    if (goals.length) {
      const lastId = goals[goals.length - 1].id;
      deleteWhere_('Goals', g => g.id === lastId);
    }
    return buildData_(me);
  }
  let teamKey;
  if (req.member_id) {
    teamKey = sideKeyOf_(m, req.member_id);
    if (!teamKey) throw new Error('この試合に出ていないメンバーです');
  } else { // 得点者なし（オウンゴール・わからない）
    if (req.team_key !== m.home && req.team_key !== m.away) throw new Error('この試合のチームではありません');
    teamKey = req.team_key;
  }
  append_('Goals', { id: req.goal_id || newId_('S'), event_id: m.event_id, match_id: m.id, member_id: req.member_id || '', team_key: teamKey, created_at: now_() });
  return buildData_(me);
}

function setYoutube_(req) {
  const me = auth_(req, 'admin');
  const m = readAll_('Matches').find(x => x.id === req.match_id);
  if (!m) throw new Error('試合が見つかりません');
  const url = String(req.url || '').trim();
  if (url && !/^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//.test(url)) {
    throw new Error('YouTubeのURL（https://youtu.be/… など）を入れてください');
  }
  update_('Matches', m._row, { youtube_url: url });
  return buildData_(me);
}

// =====================================================================
//  お金（参加費以外の収入・支出）
// =====================================================================
function saveLedger_(req) {
  const me = auth_(req, 'admin');
  const l = req.entry || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(l.date || '')) throw new Error('日付を入力してください');
  const amount = parseInt(l.amount, 10);
  if (!(amount > 0)) throw new Error('金額を入力してください');
  append_('Ledger', {
    id: l.id || newId_('L'), date: l.date, kind: l.kind === 'in' ? 'in' : 'out',
    category: l.category || 'その他', amount: amount, note: l.note || '', created_at: now_(),
  });
  return buildData_(me);
}

function deleteLedger_(req) {
  const me = auth_(req, 'admin');
  deleteWhere_('Ledger', l => l.id === req.id);
  return buildData_(me);
}

// =====================================================================
//  メンバー管理
// =====================================================================
function addMemberByAdmin_(req) {
  // スマホを持っていない人・ゲスト用。アカウントなしで登録し、あとで本人が同じ名前で登録すれば引き継げる
  const me = auth_(req, 'admin');
  const name = String(req.name || '').trim();
  if (!name) throw new Error('名前を入力してください');
  if (readAll_('Members').some(m => m.name === name)) throw new Error('同じ名前のメンバーがいます');
  append_('Members', {
    id: req.id || newId_('M'), name: name, pass_hash: '', salt: '', gender: req.gender === '女' ? '女' : '男',
    level: clampLevel_(req.level), birth_year: num_(req.birth_year) || '',
    title: '', role: 'member', active: true, created_at: now_(),
  });
  return buildData_(me);
}

function updateMember_(req) {
  const me = auth_(req, 'admin');
  const m = readAll_('Members').find(x => x.id === req.member_id);
  if (!m) throw new Error('メンバーが見つかりません');
  const p = req.patch || {};
  const patch = {};
  if (p.name !== undefined) {
    const nm = String(p.name).trim();
    if (!nm) throw new Error('名前が空です');
    if (readAll_('Members').some(x => x.name === nm && x.id !== m.id)) throw new Error('同じ名前のメンバーがいます');
    patch.name = nm;
  }
  if (p.email !== undefined) patch.email = emailFromReq_(p.email);
  if (p.gender !== undefined) patch.gender = p.gender === '女' ? '女' : '男';
  if (p.level !== undefined) patch.level = clampLevel_(p.level);
  if (p.birth_year !== undefined) patch.birth_year = num_(p.birth_year) || '';
  if (p.title !== undefined) { patch.title = String(p.title); patch.title_pending = ''; } // 管理者が決めたら承認待ちは消す
  if (p.active !== undefined) {
    if (m.role === 'owner' && !p.active) throw new Error('オーナーは無効にできません');
    patch.active = !!p.active;
  }
  if (p.not_first !== undefined) patch.not_first = !!p.not_first; // 管理者が初参加扱いを外す／戻す
  if (p.referrer_id !== undefined) { // 管理者が紹介者を変更（空欄＝なし）
    const rid = String(p.referrer_id || '');
    if (rid && (rid === m.id || !readAll_('Members').some(x => x.id === rid))) throw new Error('紹介者が見つかりません');
    patch.referrer_id = rid;
  }
  update_('Members', m._row, patch);
  const after = Object.assign({}, m, patch);
  if (patch.title !== undefined || patch.not_first !== undefined || patch.referrer_id !== undefined) recalcRelated_(after);
  if (patch.referrer_id !== undefined && m.referrer_id && m.referrer_id !== patch.referrer_id) recalcById_(m.referrer_id); // 前の紹介者も見直す
  return buildData_(me);
}

function clampLevel_(v) {
  const n = parseInt(v, 10);
  return n >= LEVEL_MIN && n <= LEVEL_MAX ? n : LEVEL_DEFAULT;
}

function resetPassword_(req) {
  const me = auth_(req, 'admin');
  const m = readAll_('Members').find(x => x.id === req.member_id);
  if (!m) throw new Error('メンバーが見つかりません');
  if (m.role === 'owner' && me.role !== 'owner') throw new Error('オーナーのパスワードはリセットできません');
  update_('Members', m._row, { pass_hash: '', salt: '' }); // 本人が同じ名前で登録し直せる状態に
  deleteWhere_('Sessions', s => s.member_id === m.id);
  return buildData_(me);
}

// ===== パスワード再設定（メール） =====
// 再設定リンクの行き先。画面から送られてきたURLは使わない（偽サイトへのリンクを送らされないように）
const APP_URL_DEFAULT = 'https://reon-matsuda.github.io/futsal-club/';
const appUrl_ = () => PropertiesService.getScriptProperties().getProperty('APP_URL') || APP_URL_DEFAULT;
const RESET_TTL_SEC = 60 * 60; // リンクの有効期限：1時間

/** メールアドレスの入力をそろえる（空欄OK。形がおかしければエラー） */
function emailFromReq_(v) {
  const e = String(v || '').trim().toLowerCase();
  if (!e) return '';
  if (e.length > 120 || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(e)) throw new Error('メールアドレスの形が正しくありません');
  return e;
}
/** 合言葉（トークン）はそのまま保存せず、ハッシュにして保存する */
const resetKey_ = token => 'pwr_' + hash_(String(token), 'pw-reset');

/** 再設定リンクを作ってメールで送る */
function mailResetLinks_(email, list) {
  const lines = list.map(m => {
    const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    CacheService.getScriptCache().put(resetKey_(token), m.id, RESET_TTL_SEC);
    return { name: m.name, url: appUrl_() + '?reset=' + token };
  });
  const club = getSettings_().club_name || 'フットサル部';
  const body = club + ' のパスワード再設定のご案内です。\n\n' +
    lines.map(l => '【' + l.name + ' さん】\n下のリンクを開いて、新しいパスワードを決めてください。\n' + l.url).join('\n\n') +
    '\n\nリンクの有効期限は1時間です。1回使うと無効になります。\n心当たりがない場合は、このメールは無視してください（パスワードは変わりません）。';
  MailApp.sendEmail({ to: email, subject: '【' + club + '】パスワード再設定', body: body, name: club, noReply: true });
}

/**
 * パスワードを忘れた人：メールアドレスを入れると、そのアドレスを登録しているメンバーに再設定リンクを送る
 * 登録されているかどうかは答えない（他人のアドレスを調べられないように）
 */
function requestPasswordReset_(req) {
  const email = emailFromReq_(req.email);
  if (!email) throw new Error('メールアドレスを入力してください');
  const msg = '登録されているメールアドレスなら、パスワード再設定のメールを送りました。1時間以内にメールのリンクを開いてください。届かないときは管理者に連絡してください。';
  const cache = CacheService.getScriptCache();
  const limitKey = 'pwr_limit_' + hash_(email, 'pw-limit');
  if (cache.get(limitKey)) return { ok: true, message: msg }; // 連打・いたずら防止：同じアドレスへは2分に1回まで
  cache.put(limitKey, '1', 120);
  const list = readAll_('Members').filter(m => bool_(m.active) && String(m.email || '').toLowerCase() === email);
  if (list.length) mailResetLinks_(email, list);
  return { ok: true, message: msg };
}

/** 再設定リンクから新しいパスワードを決める。そのままログインした状態になる */
function resetPasswordByLink_(req) {
  const cache = CacheService.getScriptCache();
  const key = resetKey_(req.reset_token || '');
  const memberId = req.reset_token ? cache.get(key) : null;
  if (!memberId) throw new Error('このリンクは期限切れか、すでに使われています。もう一度「パスワードを忘れた」からやり直してください');
  const pw = String(req.newPassword || '');
  if (pw.length < 4) throw new Error('パスワードは4文字以上にしてください');
  const m = readAll_('Members').find(x => x.id === memberId && bool_(x.active));
  if (!m) throw new Error('メンバーが見つかりません');
  const salt = Utilities.getUuid();
  update_('Members', m._row, { pass_hash: hash_(pw, salt), salt: salt });
  cache.remove(key); // 1回使ったら無効
  deleteWhere_('Sessions', x => x.member_id === m.id); // ほかの端末のログインは切る
  return { token: createSession_(m.id), name: m.name };
}

/** 管理者が、メンバーの登録アドレスへ再設定メールを送る */
function sendResetMail_(req) {
  const me = auth_(req, 'admin');
  const m = readAll_('Members').find(x => x.id === req.member_id);
  if (!m) throw new Error('メンバーが見つかりません');
  if (m.role === 'owner' && me.role !== 'owner') throw new Error('オーナーのパスワードは変更できません');
  if (!m.email) throw new Error('このメンバーはメールアドレスが登録されていません');
  mailResetLinks_(m.email, [m]);
  const data = buildData_(me);
  data.notice = m.name + ' さん（' + m.email + '）に再設定メールを送りました';
  return data;
}

/** 重複メンバーの統合（例：「新井田」と「新井田恵介」）。from の記録を into に移して from を消す */
function mergeMembers_(req) {
  const me = auth_(req, 'admin');
  const fromId = req.from_id, intoId = req.into_id;
  if (!fromId || !intoId || fromId === intoId) throw new Error('統合するメンバーを選んでください');
  const members = readAll_('Members');
  const from = members.find(m => m.id === fromId);
  if (!from || !members.find(m => m.id === intoId)) throw new Error('メンバーが見つかりません');
  if (from.role === 'owner') throw new Error('オーナーは統合元にできません');

  const att = readAll_('Attendance');
  const intoEvents = new Set(att.filter(a => a.member_id === intoId).map(a => a.event_id));
  att.filter(a => a.member_id === fromId).forEach(a => {
    if (!intoEvents.has(a.event_id)) update_('Attendance', a._row, { member_id: intoId });
  });
  deleteWhere_('Attendance', a => a.member_id === fromId);
  readAll_('Teams').filter(t => t.member_id === fromId).forEach(t => update_('Teams', t._row, { member_id: intoId }));
  readAll_('Goals').filter(g => g.member_id === fromId).forEach(g => update_('Goals', g._row, { member_id: intoId }));
  readAll_('TeamHistory').filter(h => h.member_id === fromId).forEach(h => update_('TeamHistory', h._row, { member_id: intoId }));
  // 紹介者のつながりも引き継ぐ
  readAll_('Members').filter(m => m.referrer_id === fromId && m.id !== intoId).forEach(m => update_('Members', m._row, { referrer_id: intoId }));
  const intoRow = readAll_('Members').find(m => m.id === intoId);
  if (intoRow && !intoRow.referrer_id && from.referrer_id && from.referrer_id !== intoId) update_('Members', intoRow._row, { referrer_id: from.referrer_id });
  if (intoRow && intoRow.referrer_id === fromId) update_('Members', intoRow._row, { referrer_id: '' });
  deleteWhere_('Sessions', s => s.member_id === fromId);
  deleteWhere_('Members', m => m.id === fromId);
  const into = readAll_('Members').find(m => m.id === intoId);
  if (into) recalcRelated_(into); // 履歴がつながったので初参加判定をやり直す
  return buildData_(me);
}

function setRole_(req) {
  const me = auth_(req, 'owner');
  const m = readAll_('Members').find(x => x.id === req.member_id);
  if (!m) throw new Error('メンバーが見つかりません');
  if (m.role === 'owner') throw new Error('オーナーの権限は変更できません');
  update_('Members', m._row, { role: req.role === 'admin' ? 'admin' : 'member' });
  return buildData_(me);
}

function transferOwner_(req) {
  const me = auth_(req, 'owner');
  const m = readAll_('Members').find(x => x.id === req.member_id);
  if (!m || !m.pass_hash) throw new Error('アカウント登録済みのメンバーを選んでください');
  update_('Members', m._row, { role: 'owner' });
  update_('Members', me._row, { role: 'admin' }); // 元オーナーは管理者として残る
  return buildData_(Object.assign({}, me, { role: 'admin' }));
}

function saveSettings_(req) {
  const me = auth_(req, 'admin');
  const s = req.settings || {};
  if (s.club_name !== undefined) setSetting_('club_name', String(s.club_name));
  if (s.bib_colors !== undefined) {
    const list = (Array.isArray(s.bib_colors) ? s.bib_colors : []).map(x => String(x).trim()).filter(Boolean);
    if (list.length < 2) throw new Error('ビブスの色は2色以上登録してください');
    setSetting_('bib_colors', JSON.stringify(list));
  }
  if (s.default_fee !== undefined) setSetting_('default_fee', String(parseInt(s.default_fee, 10) || 0));
  if (s.opening_balance !== undefined) setSetting_('opening_balance', String(parseInt(s.opening_balance, 10) || 0));
  return buildData_(me);
}

function saveTitles_(req) {
  const me = auth_(req, 'admin');
  const list = (req.titles || [])
    .map((t, i) => ({ title: String(t.title || '').trim(), fee: (t.fee === '' || t.fee === null) ? '' : Number(t.fee), sort: i + 1 }))
    .filter(t => t.title);
  deleteWhere_('Titles', () => true);
  appendMany_('Titles', list);
  return buildData_(me);
}

// =====================================================================
//  旧スプレッドシートからの取り込み（エディタから1回だけ実行）
//   「フォームの回答 1」の 参加日・メンバー名・役職 を読み込み、
//   メンバー（アカウント未作成）・開催日・出欠（支払い済み）として登録します。
//   何度実行しても、同じ日・同じ人の出欠は二重登録されません。
// =====================================================================
function importLegacyAttendance() {
  setup();
  const src = SpreadsheetApp.openById(LEGACY_SPREADSHEET_ID).getSheetByName('フォームの回答 1');
  const rows = src.getDataRange().getValues().slice(1);
  const settings = getSettings_();
  const titles = readAll_('Titles');
  const members = readAll_('Members');
  const events = readAll_('Events');
  const att = readAll_('Attendance');
  const attKeys = new Set(att.map(a => a.event_id + '|' + a.member_id));
  const newMembers = [], newEvents = [], newAtt = [];
  const latestTitle = {};

  rows.forEach(r => {
    const date = r[1] instanceof Date ? Utilities.formatDate(r[1], TZ, 'yyyy-MM-dd')
      : String(r[1] || '').replace(/\//g, '-').trim();
    const name = String(r[4] || r[2] || '').trim();
    const title = String(r[3] || '').trim();
    if (!/^\d{4}-\d{1,2}-\d{1,2}$/.test(date) || !name) return;
    const d = date.split('-').map((x, i) => i ? ('0' + x).slice(-2) : x).join('-');

    let m = members.concat(newMembers).find(x => x.name === name);
    if (!m) {
      m = { id: newId_('M'), name: name, pass_hash: '', salt: '', gender: '', level: LEVEL_DEFAULT, title: '',
            role: 'member', active: true, created_at: now_() };
      newMembers.push(m);
    }
    latestTitle[m.id] = title;

    let ev = events.concat(newEvents).find(x => x.date === d);
    if (!ev) {
      ev = { id: newId_('E'), date: d, start_time: '', place: '', fee_default: settings.default_fee,
             status: 'done', format: '', note: '旧フォームから取り込み', created_at: now_() };
      newEvents.push(ev);
    }
    const key = ev.id + '|' + m.id;
    if (attKeys.has(key)) return;
    attKeys.add(key);
    const t = titles.find(x => title && x.title === title);
    const fee = (t && num_(t.fee) !== null) ? Number(t.fee) : settings.default_fee;
    newAtt.push({ id: newId_('A'), event_id: ev.id, member_id: m.id, status: 'yes',
                  fee: fee, paid: true, paid_at: d, updated_at: now_() });
  });

  newMembers.forEach(m => { if (latestTitle[m.id]) m.title = latestTitle[m.id]; });
  appendMany_('Members', newMembers);
  appendMany_('Events', newEvents);
  appendMany_('Attendance', newAtt);
  Logger.log('取り込み完了：メンバー ' + newMembers.length + '人 / 開催日 ' + newEvents.length + '件 / 出欠 ' + newAtt.length + '件');
}

// =====================================================================
//  写真から作ったキャラの一括登録（エディタから1回実行）
//   name に参加名を入れて applyPhotoAvatars を実行すると、その人のキャラになります。
//   名前が空の行・見つからない名前は飛ばします（あとから本人が設定画面で変更可能）。
//   番号は「似顔キャラ候補」の画像の番号と同じです。
// =====================================================================

function applyPhotoAvatars() {
  setup();
  const members = readAll_('Members');
  const log = [];
  PHOTO_AVATARS.forEach(p => {
    if (!p.name) return;
    const m = members.find(x => x.name === p.name);
    if (!m) { log.push(p.no + '番：「' + p.name + '」が見つかりません'); return; }
    const a = Object.assign({ face: 'round', brows: 'normal', glasses: 'none', beard: 'none', hat: 'none', blush: true, freckles: false, cloth: 1 }, p.avatar);
    update_('Members', m._row, { avatar: JSON.stringify(a) });
    log.push(p.no + '番 → ' + p.name);
  });
  Logger.log(log.join('\n') || '名前が入っている行がありません');
}

// =====================================================================
//  KUMIWAKE（組分けアプリ）2026年度の実績の取り込み（エディタから1回実行）
//   スクショ19枚から読み取った14回分。1日に何度か組み直した日は、それぞれ別の回として記録。
//   ・名前が一致するメンバー（または下の「別名」）に紐づけ、見つからなければアカウントなしで作成
//   ・何回実行しても二重登録はされない（source＝kumiwake2026 の行を入れ直す）
//   ※ 6/4・7/30 20:47・11/5 のグループ2はスクショの下が切れていて、続きがある可能性あり
// =====================================================================
// KUMIWAKEでの呼び名 → アプリ／旧フォームでの名前の候補（同じ人として紐づける）

function importKumiwake2026() {
  setup();
  const members = readAll_('Members');
  const findMember = name => members.find(m => m.name === name) ||
    members.find(m => (KUMIWAKE_ALIASES[name] || []).includes(m.name));
  const newMembers = [], rows = [];
  KUMIWAKE_2026.forEach((sess, si) => {
    const session = 'kw' + sess.date.replace(/-/g, '') + '-' + sess.time.replace(':', '');
    sess.groups.forEach((g, gi) => g.forEach(name => {
      let m = findMember(name);
      if (!m) {
        m = { id: newId_('M'), name: name, pass_hash: '', salt: '', gender: KUMIWAKE_WOMEN.includes(name) ? '女' : '男',
              level: LEVEL_DEFAULT, title: '', role: 'member', active: true, created_at: now_() };
        members.push(m); newMembers.push(m);
      } else if (!m.gender && m._row) {
        update_('Members', m._row, { gender: KUMIWAKE_WOMEN.includes(name) ? '女' : '男' });
      }
      rows.push({ id: newId_('H'), date: sess.date, session: session, team: gi + 1, member_id: m.id, source: 'kumiwake2026' });
    }));
  });
  appendMany_('Members', newMembers);
  deleteWhere_('TeamHistory', h => h.source === 'kumiwake2026');
  appendMany_('TeamHistory', rows);
  Logger.log('KUMIWAKE取り込み完了：' + KUMIWAKE_2026.length + '回 / ' + rows.length + '行 / 新規メンバー ' + newMembers.length + '人（' + newMembers.map(m => m.name).join('、') + '）');
}

// ===== SHARED LOGIC START =====
// ここから「SHARED LOGIC END」までは、画面側（logic.js）でもそのまま使う共通の計算。
// tools/build_logic.py で logic.js に書き出す。GAS の機能（シート・Utilities など）は使わないこと。

const TEAM_KEYS = 'ABCDEFGH'.split('');

function num_(v) { return (v === '' || v === null || v === undefined) ? null : Number(v); }

function newId_(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * チーム分け本体。
 *   players: [{ id, gender, level, age }]、n: チーム数
 *   history: 過去に同じチームになった回数 { 'idA|idB': 回数 }
 *   avoid:   その日すでに同じチームになったペアと回数 { 'idA|idB': 回数 }
 *            （その日の全部の部のチーム＋その場でやり直した案すべて。やり直したらちゃんとメンツが変わるように）
 * 優先順位：①男女比・人数 ②その日に同じチームになったペアを避ける ③熟練度 ④年齢 ⑤過去の開催日に同じチームになった回数
 *   → 同じペアになってよいのは、男女の人数をそろえるためにどうしても必要なときだけ
 * 数回ちがう出発点から改善して、一番よいものを選ぶ（毎回同じ結果にならないよう乱数を使う）
 */
function divideTeams(players, n, history, avoid) {
  avoid = avoid || {};
  let best = null, bestPenalty = Infinity;
  for (let restart = 0; restart < 6; restart++) {
    let cur = null, curP = Infinity;
    for (let i = 0; i < 40; i++) {
      const cand = snakeDraft_(players, n);
      const p = teamPenalty_(cand, history, avoid);
      if (p < curP) { curP = p; cur = cand; }
    }
    // 山登り法：2人を入れ替えてペナルティが下がるなら採用
    for (let k = 0; k < 1500; k++) {
      const a = Math.floor(Math.random() * n), b = Math.floor(Math.random() * n);
      if (a === b || !cur[a].length || !cur[b].length) continue;
      const i = Math.floor(Math.random() * cur[a].length), j = Math.floor(Math.random() * cur[b].length);
      const tmp = cur[a][i]; cur[a][i] = cur[b][j]; cur[b][j] = tmp;
      const p = teamPenalty_(cur, history, avoid);
      if (p <= curP) curP = p;
      else { cur[b][j] = cur[a][i]; cur[a][i] = tmp; } // 元に戻す
    }
    if (curP < bestPenalty) { bestPenalty = curP; best = cur; }
  }
  return best;
}

function snakeDraft_(players, n) {
  const teams = Array.from({ length: n }, () => []);
  const byLevel = arr => { shuffle_(arr); return arr.sort((a, b) => b.level - a.level); };
  const men = byLevel(players.filter(p => p.gender === '男'));
  const women = byLevel(players.filter(p => p.gender === '女'));
  const other = byLevel(players.filter(p => p.gender !== '男' && p.gender !== '女'));
  const groups = (men.length >= women.length ? [men, women] : [women, men]).concat([other]);
  let idx = Math.floor(Math.random() * n), dir = Math.random() < 0.5 ? 1 : -1; // 出発するチームと向きもランダムに
  groups.forEach(g => g.forEach(p => {
    teams[idx].push(p);
    idx += dir;
    if (idx >= n) { idx = n - 1; dir = -1; } else if (idx < 0) { idx = 0; dir = 1; }
  }));
  return teams;
}

const pairKey_ = (a, b) => a < b ? a + '|' + b : b + '|' + a;

function teamPenalty_(teams, history, avoid) {
  let penalty = 0;
  const stats = teams.map(t => ({
    men: t.filter(p => p.gender === '男').length,
    women: t.filter(p => p.gender === '女').length,
    size: t.length,
    level: t.reduce((s, p) => s + p.level, 0),
    age: t.reduce((s, p) => s + (p.age || 0), 0),
  }));
  for (let i = 0; i < stats.length; i++) for (let j = i + 1; j < stats.length; j++) {
    penalty += Math.abs(stats[i].men - stats[j].men) * 100000;
    penalty += Math.abs(stats[i].women - stats[j].women) * 100000;
    penalty += Math.abs(stats[i].size - stats[j].size) * 100000;
    penalty += Math.abs(stats[i].level - stats[j].level) * 1000;
    penalty += Math.abs(stats[i].age - stats[j].age) * 5; // 年齢合計10歳差で50
  }
  teams.forEach(t => {
    for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) {
      const k = pairKey_(t[i].id, t[j].id);
      if (history[k]) penalty += history[k] * 10;
      if (avoid && avoid[k]) penalty += avoid[k] * 5000; // その日の試合で組んだペアは避ける（男女比より軽く、熟練度より重い）
    }
  });
  return penalty;
}

function shuffle_(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

/** 総当たり（サークル方式で、同じチームが連戦しにくい順番に並べる） */
function buildLeague(keys, rounds) {
  const list = keys.slice();
  if (list.length % 2) list.push(null); // 奇数なら「休み」を入れる
  const n = list.length;
  const pairs = [];
  let arr = list.slice();
  for (let r = 0; r < n - 1; r++) {
    for (let i = 0; i < n / 2; i++) {
      const h = arr[i], a = arr[n - 1 - i];
      if (h && a) pairs.push(r % 2 ? [a, h] : [h, a]);
    }
    arr = [arr[0]].concat([arr[n - 1]], arr.slice(1, n - 1)); // 先頭固定で回転
  }
  const rows = [];
  for (let c = 0; c < rounds; c++) {
    pairs.forEach((p, i) => rows.push({
      id: newId_('G'), type: 'league', round: c + 1, slot: i,
      home: c % 2 ? p[1] : p[0], away: c % 2 ? p[0] : p[1],
    }));
  }
  return rows;
}

/** シングルエリミネーション。シード枠（不戦勝）は1回戦を作らず2回戦に直接入れる */
function buildTournament(keys) {
  const n = keys.length;
  let size = 1;
  while (size < n) size *= 2;
  const byes = size - n;
  const roundsCount = Math.log(size) / Math.log(2);
  const ids = []; // ids[r][slot]
  for (let r = 1; r <= roundsCount; r++) {
    ids[r] = [];
    for (let s = 0; s < size / Math.pow(2, r); s++) ids[r][s] = newId_('T');
  }
  const matches = {};
  for (let r = 1; r <= roundsCount; r++) {
    ids[r].forEach((id, s) => {
      matches[id] = {
        id: id, type: 'tournament', round: r, slot: s, home: '', away: '',
        next_match_id: r < roundsCount ? ids[r + 1][Math.floor(s / 2)] : '',
        next_side: r < roundsCount ? (s % 2 === 0 ? 'home' : 'away') : '',
      };
    });
  }
  let t = 0;
  const skip = {};
  ids[1].forEach((id, s) => {
    const m = matches[id];
    if (s < byes) { // 不戦勝：次の試合に直接入れる
      matches[m.next_match_id][m.next_side] = keys[t++];
      skip[id] = true;
    } else {
      m.home = keys[t++];
      m.away = keys[t++];
    }
  });
  return Object.keys(matches).filter(id => !skip[id]).map(id => matches[id]);
}

function winnerOf(m) {
  if (!m.home || !m.away) return '';
  const hs = num_(m.home_score), as = num_(m.away_score);
  if (hs === null || as === null) return '';
  if (hs !== as) return hs > as ? m.home : m.away;
  const hp = num_(m.home_pk), ap = num_(m.away_pk);
  if (hp === null || ap === null || hp === ap) return '';
  return hp > ap ? m.home : m.away;
}
// ===== SHARED LOGIC END =====
