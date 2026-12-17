/**
 * 共通の計算（自動生成：tools/build_logic.py が gas/Code.gs から書き出したもの。直接編集しないこと）
 */
(function () {
  'use strict';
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

  window.Logic = { TEAM_KEYS, num_, newId_, divideTeams, buildLeague, buildTournament, winnerOf, shuffle_, pairKey_ };
})();
