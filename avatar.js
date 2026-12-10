/**
 * ちびキャラ（アバター）を SVG で描く部品 v2
 *
 * 画像ファイルを使わず、パーツの組み合わせをその場で SVG に組み立てる。
 * 保存するのは小さな JSON（例：{"hair":"perm","eyes":"smile","mouth":"teeth",...}）だけ。
 * 絵柄は「輪郭線なし・フラット塗り・2頭身」。表情は 目×眉×口 の組み合わせで個性を出す。
 */
(function () {
  'use strict';

  // ---------------- パーツの一覧（[値, 表示名]） ----------------
  const SKINS = ['#FFE3CC', '#F8D2B4', '#EBB894', '#C98F68', '#9C6A48'];
  const HAIR_COLORS = [
    ['#2B2624', '黒'], ['#4E3527', 'こげ茶'], ['#7C5236', '茶'], ['#B98A55', '明るい茶'], ['#E2BE73', '金'],
    ['#9EA3A8', 'グレー'], ['#F1EEE8', '白'], ['#A6432F', '赤茶'], ['#C96B8B', 'ピンク'], ['#5C7FB8', '青'],
  ];
  const CLOTH_COLORS = ['#FFFFFF', '#2F2A25', '#1F2A44', '#EE7656', '#F4C24E', '#5AAE7D', '#3576D3', '#F3A6B8', '#9A7BD1', '#8A8F98'];
  const HAIRS = [
    ['short', 'ショート'], ['twoblock', 'ツーブロック'], ['side', '七三'], ['center', 'センター分け'], ['mash', 'マッシュ'],
    ['spiky', 'ツンツン'], ['mohawk', 'ソフモヒ'], ['perm', 'パーマ'], ['wolf', 'ウルフ'], ['buzz', '坊主'],
    ['shortbob', 'ショートボブ'], ['bob', 'ボブ'], ['long', 'ロング'], ['wave', 'ゆるふわ'], ['pony', 'ポニーテール'],
    ['twin', 'ツインテール'], ['bun', 'おだんご'],
  ];
  const FACES = [['round', 'まる'], ['oval', 'たまご'], ['square', 'しかく']];
  const EYES = [['dot', 'てん'], ['round', 'くりくり'], ['smile', 'にっこり'], ['sharp', 'キリッ'], ['sleepy', 'たれ目'], ['wink', 'ウインク'], ['line', '糸目']];
  const BROWS = [['none', 'なし'], ['normal', 'ふつう'], ['thick', '太め'], ['up', '上がり'], ['angry', 'りりしい'], ['worried', '困り']];
  const MOUTHS = [['grin', 'にこっ'], ['teeth', '歯みせ'], ['smile', 'ほほえみ'], ['smirk', 'ニヤッ'], ['cat', 'ω'], ['o', 'ぽかん'], ['tongue', 'てへ'], ['flat', 'むっ']];
  const GLASSES = [['none', 'なし'], ['square', 'しかく'], ['round', 'まる'], ['sun', 'サングラス']];
  const BEARDS = [['none', 'なし'], ['stubble', '無精ひげ'], ['mustache', '口ひげ'], ['full', 'あごひげ']];
  const HATS = [['none', 'なし'], ['cap', 'キャップ'], ['band', 'ヘアバンド'], ['beanie', 'ニット帽']];

  // ---------------- 髪型（back＝頭の後ろ、front＝前髪） ----------------
  const BANGS_F = 'M23,45 C24,26 38,17 52,18 C66,18 77,27 77,45 C70,37 60,34 50,37 C42,34 30,37 23,45 Z';
  const CAP_F = 'M22,47 C21,24 37,15 51,15 C66,15 80,24 78,47 C72,37 62,33 51,34 C40,33 29,38 22,47 Z';
  const HAIR_PATHS = {
    short: { front: 'M22,49 C19,23 37,13 52,14 C69,15 83,25 78,49 C75,38 67,31 58,32 C50,33 41,30 34,35 C28,39 24,44 22,49 Z' },
    twoblock: {
      front: 'M25,38 C23,20 38,11 52,12 C68,13 80,22 76,38 C70,30 61,28 52,30 C43,28 32,31 25,38 Z',
      side: 'M22,50 C21,42 23,37 26,36 L26,50 Z M78,50 C79,42 77,37 74,36 L74,50 Z', sideOpacity: 0.45,
    },
    side: { front: 'M21,50 C18,24 36,12 53,13 C71,14 84,26 79,50 C77,40 73,33 66,31 C58,29 50,27 42,31 C35,35 27,41 21,50 Z M42,31 C50,22 64,22 73,33 C66,28 56,27 42,31 Z' },
    center: { front: 'M21,52 C17,22 38,13 50,16 C62,13 83,22 79,52 C77,41 71,32 62,30 C56,29 52,25 50,22 C48,25 44,29 38,30 C29,32 23,41 21,52 Z' },
    mash: { front: 'M20,53 C17,24 35,13 50,13 C66,13 84,23 80,53 C78,47 75,43 71,43 L29,43 C25,43 22,47 20,53 Z' },
    spiky: { front: 'M22,47 L23,31 L30,27 L31,17 L39,23 L45,11 L52,20 L60,10 L64,21 L72,16 L72,27 L79,31 L78,47 C72,37 62,33 50,34 C38,34 28,38 22,47 Z' },
    mohawk: {
      front: 'M39,33 L41,12 L46,19 L50,5 L54,19 L59,12 L61,33 C56,31 44,31 39,33 Z',
      side: 'M23,44 C23,26 36,19 50,19 C64,19 77,26 77,44 C70,36 60,33 50,33 C40,33 30,36 23,44 Z', sideOpacity: 0.4,
    },
    perm: { front: 'M19,52 C12,42 16,30 23,27 C22,17 33,10 40,14 C44,6 57,6 61,13 C69,9 80,17 77,27 C85,31 87,43 81,52 C78,43 73,38 67,40 C63,34 56,35 52,39 C46,34 39,35 35,40 C29,37 23,43 19,52 Z' },
    wolf: {
      back: 'M18,48 C16,22 36,12 50,12 C66,12 85,22 82,48 L84,68 L75,63 L72,72 L66,63 L34,63 L28,72 L25,63 L16,68 Z',
      front: 'M22,47 C21,26 36,15 50,15 C64,15 79,26 78,47 L73,37 L69,46 L63,35 L57,44 L51,34 L45,44 L39,35 L33,46 L28,37 Z',
    },
    buzz: { front: 'M23,44 C23,24 36,17 50,17 C64,17 77,24 77,44 C70,35 60,31 50,31 C40,31 30,35 23,44 Z', opacity: 0.8 },
    shortbob: {
      back: 'M19,47 C17,20 36,12 50,12 C65,12 84,21 81,47 L81,60 C77,64 71,62 70,58 L30,58 C29,62 23,64 19,60 Z',
      front: 'M22,47 C22,26 37,16 50,16 C64,16 78,26 78,47 L76,45 C72,38 66,36 61,38 L58,33 L54,38 C48,36 40,35 34,38 L30,34 C26,38 24,42 22,47 Z',
    },
    bob: {
      back: 'M19,47 C17,20 36,12 50,12 C65,12 84,21 81,47 L82,70 C78,75 71,73 69,67 L31,67 C29,73 22,75 18,70 Z',
      front: BANGS_F,
    },
    long: {
      back: 'M19,47 C17,20 36,12 50,12 C65,12 84,21 81,47 L84,98 C77,102 70,98 69,92 L31,92 C30,98 23,102 16,98 Z',
      front: BANGS_F,
    },
    wave: {
      back: 'M19,47 C16,20 36,12 50,12 C65,12 85,21 81,47 C88,56 80,62 86,72 C92,82 82,90 84,96 C76,100 72,94 68,88 L32,88 C28,94 24,100 16,96 C18,90 8,82 14,72 C20,62 12,56 19,47 Z',
      front: 'M22,47 C21,25 37,15 51,15 C66,15 80,24 78,47 C74,38 66,33 58,36 C52,30 44,32 40,36 C34,34 26,39 22,47 Z',
    },
    pony: {
      back: 'M72,28 C94,30 96,60 82,76 C84,60 82,44 72,40 Z',
      front: CAP_F,
    },
    twin: {
      back: 'M20,38 C6,42 4,66 12,80 C14,66 18,54 24,48 Z M80,38 C94,42 96,66 88,80 C86,66 82,54 76,48 Z',
      front: BANGS_F,
    },
    bun: { back: 'M50,4 a10,10 0 1,0 0.1,0 Z', front: CAP_F },
  };

  // ---------------- ユーティリティ ----------------
  function hashOf(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  const pick = (arr, n) => arr[n % arr.length];

  /** キャラ未設定の人のデフォルト。名前から毎回同じ・人によってバラバラになるように */
  function defaultAvatar(seed, gender) {
    const h = hashOf(String(seed || 'x'));
    const h2 = hashOf(String(seed || 'x') + '#');
    const hairs = gender === '女' ? ['shortbob', 'bob', 'long', 'wave', 'pony', 'twin', 'bun'] : ['short', 'twoblock', 'side', 'center', 'mash', 'spiky', 'perm', 'wolf'];
    return {
      face: pick(['round', 'oval', 'square'], h >> 2),
      hair: pick(hairs, h),
      hairColor: pick([0, 0, 1, 1, 2, 3], h >> 5),
      skin: pick([0, 1, 1, 2], h >> 8),
      eyes: pick(['dot', 'round', 'smile', 'sharp', 'sleepy', 'line'], h2),
      brows: pick(['none', 'normal', 'thick', 'up'], h2 >> 3),
      mouth: pick(['grin', 'teeth', 'smile', 'smirk', 'cat'], h2 >> 6),
      glasses: (h >> 11) % 6 === 0 ? 'square' : 'none',
      beard: 'none', hat: 'none', blush: true, freckles: false,
      cloth: pick([1, 2, 3, 4, 5, 6, 7, 8], h2 >> 9),
      pose: pick(['wave', 'wave', 'peace', 'cheer', 'kick', 'idle'], h2 >> 13),
    };
  }

  /** 古い形式（glasses:true など）も新しい形式に読み替える */
  function parse(json, seed, gender) {
    let a = null;
    if (json && typeof json === 'object') a = json;
    else if (json) { try { a = JSON.parse(json); } catch (e) { a = null; } }
    const out = Object.assign(defaultAvatar(seed, gender), a || {});
    if (out.glasses === true) out.glasses = 'square';
    if (out.glasses === false) out.glasses = 'none';
    if (out.beard === true) out.beard = 'full';
    if (out.beard === false) out.beard = 'none';
    return out;
  }

  function isLight(color) {
    const m = /^#?([0-9a-f]{6})$/i.exec(color || '');
    if (!m) return false;
    const n = parseInt(m[1], 16);
    return (((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000) > 225;
  }

  // ---------------- 顔のパーツ ----------------
  const INK = '#2B2624';
  function eyesSvg(type) {
    const both = f => f(40) + f(60);
    switch (type) {
      case 'round': return both(x => '<circle cx="' + x + '" cy="49" r="4.3" fill="#fff"/><circle cx="' + x + '" cy="49.6" r="3.1" fill="' + INK + '"/><circle cx="' + (x + 1.1) + '" cy="48.2" r="1.1" fill="#fff"/>');
      case 'smile': return both(x => '<path d="M' + (x - 4) + ',50.5 Q' + x + ',45 ' + (x + 4) + ',50.5" fill="none" stroke="' + INK + '" stroke-width="2.3" stroke-linecap="round"/>');
      case 'sharp': return '<path d="M35.5,48.5 L44.5,47.2 L44,50.4 L36,50.6 Z" fill="' + INK + '"/><path d="M64.5,48.5 L55.5,47.2 L56,50.4 L64,50.6 Z" fill="' + INK + '"/>';
      case 'sleepy': return both(x => '<path d="M' + (x - 4) + ',48.5 Q' + x + ',53 ' + (x + 4) + ',48.5 Z" fill="' + INK + '"/>');
      case 'line': return both(x => '<path d="M' + (x - 4) + ',49.5 L' + (x + 4) + ',49.5" stroke="' + INK + '" stroke-width="2.2" stroke-linecap="round"/>');
      case 'wink': return '<ellipse cx="40" cy="49" rx="2.6" ry="3.2" fill="' + INK + '"/><path d="M56,50.5 Q60,45 64,50.5" fill="none" stroke="' + INK + '" stroke-width="2.3" stroke-linecap="round"/>';
      default: return both(x => '<ellipse cx="' + x + '" cy="49" rx="2.6" ry="3.2" fill="' + INK + '"/>');
    }
  }
  function browsSvg(type, color) {
    const st = w => ' fill="none" stroke="' + color + '" stroke-width="' + w + '" stroke-linecap="round"';
    switch (type) {
      case 'normal': return '<path d="M35.5,42 Q40,39.5 44.5,41.5"' + st(1.8) + '/><path d="M64.5,42 Q60,39.5 55.5,41.5"' + st(1.8) + '/>';
      case 'thick': return '<path d="M35,42 Q40,38.8 45,41"' + st(3.2) + '/><path d="M65,42 Q60,38.8 55,41"' + st(3.2) + '/>';
      case 'up': return '<path d="M35.5,40.5 Q40,36.5 44.5,39"' + st(1.9) + '/><path d="M64.5,40.5 Q60,36.5 55.5,39"' + st(1.9) + '/>';
      case 'angry': return '<path d="M35.5,39.5 L45,42.5"' + st(2.6) + '/><path d="M64.5,39.5 L55,42.5"' + st(2.6) + '/>';
      case 'worried': return '<path d="M35.5,42.5 L44.5,39.5"' + st(2) + '/><path d="M64.5,42.5 L55.5,39.5"' + st(2) + '/>';
      default: return '';
    }
  }
  function mouthSvg(type) {
    const st = ' fill="none" stroke="' + INK + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
    switch (type) {
      case 'teeth': return '<path d="M42.5,56 L57.5,56 Q57,66.5 50,66.5 Q43,66.5 42.5,56 Z" fill="#B8433A"/><path d="M43,56 L57,56 L56.6,59 L43.4,59 Z" fill="#fff"/><path d="M46,63.5 Q50,61 54,63.5 Q50,66.4 46,63.5 Z" fill="#F08A8A"/>';
      case 'smile': return '<path d="M45,57.5 Q50,62 55,57.5"' + st + '/>';
      case 'smirk': return '<path d="M45.5,59.5 Q51.5,61.5 56,56.5"' + st + '/>';
      case 'cat': return '<path d="M43.5,57 Q46.8,61 50,57.5 Q53.2,61 56.5,57"' + st + '/>';
      case 'o': return '<ellipse cx="50" cy="59.5" rx="2.8" ry="3.4" fill="#B8433A"/>';
      case 'tongue': return '<path d="M45,57 Q50,61.5 55,57"' + st + '/><path d="M50.5,59.6 Q51,64.5 54,63.8 Q56,62.5 54.5,58.6 Z" fill="#F07A7A"/>';
      case 'flat': return '<path d="M45.5,59 L54.5,59"' + st + '/>';
      default: return '<path d="M44,57 Q50,65 56,57 Z" fill="#E05A4F"/>';
    }
  }
  function glassesSvg(type) {
    const g = (inner, fill) => '<g fill="' + (fill || 'none') + '" stroke="' + INK + '" stroke-width="2">' + inner + '<path d="M47.5,48 L52.5,48" fill="none"/><path d="M31,47 L25,45.5 M69,47 L75,45.5" fill="none"/></g>';
    switch (type) {
      case 'square': return g('<rect x="31.5" y="42.5" width="16" height="12" rx="4"/><rect x="52.5" y="42.5" width="16" height="12" rx="4"/>');
      case 'round': return g('<circle cx="40" cy="48.5" r="7"/><circle cx="60" cy="48.5" r="7"/>');
      case 'sun': return g('<path d="M31,43 L48,43 L47,51 Q46,55 40,55 Q33,55 32,51 Z"/><path d="M69,43 L52,43 L53,51 Q54,55 60,55 Q67,55 68,51 Z"/>', '#2B2624') +
        '<path d="M35,45.5 L39,45.5 M56,45.5 L60,45.5" stroke="#fff" stroke-width="1.4" opacity=".5"/>';
      default: return '';
    }
  }
  function beardSvg(type, color) {
    switch (type) {
      case 'stubble': return '<path d="M30,55 C33,71 67,71 70,55 C66,64 58,68 50,68 C42,68 34,64 30,55 Z" fill="' + color + '" opacity=".28"/>';
      case 'mustache': return '<path d="M42.5,55.4 Q46,52.6 50,54.3 Q54,52.6 57.5,55.4 Q54,57.2 50,56 Q46,57.2 42.5,55.4 Z" fill="' + color + '"/>';
      case 'full': return '<path d="M31,55 C34,73 66,73 69,55 C64,66 58,69 50,69 C42,69 36,66 31,55 Z" fill="' + color + '" opacity=".9"/>';
      default: return '';
    }
  }
  function hatSvg(type, color) {
    const shade = 'rgba(0,0,0,.12)';
    switch (type) {
      case 'cap': return '<path d="M22,40 C21,18 36,11 50,11 C64,11 79,18 78,40 Z" fill="' + color + '"/><path d="M22,38 L78,38 L79,42 L21,42 Z" fill="' + shade + '"/>' +
        '<path d="M26,40 Q50,34 74,40 L76,45 Q50,40 24,45 Z" fill="' + color + '"/><circle cx="50" cy="12" r="2.2" fill="' + shade + '"/>';
      case 'band': return '<path d="M23,33 Q50,22 77,33 L78,39 Q50,28 22,39 Z" fill="' + color + '"/>';
      case 'beanie': return '<path d="M21,40 C20,15 36,8 50,8 C64,8 80,15 79,40 Z" fill="' + color + '"/><rect x="19" y="32" width="62" height="10" rx="5" fill="' + color + '"/><rect x="19" y="32" width="62" height="10" rx="5" fill="' + shade + '"/>' +
        '<circle cx="50" cy="7" r="5" fill="' + color + '"/>';
      default: return '';
    }
  }
  function headPath(face) {
    if (face === 'oval') return '<ellipse cx="50" cy="47.5" rx="25.5" ry="27.5" fill="SKIN"/>';
    if (face === 'square') return '<path d="M23,40 C23,25 35,20 50,20 C65,20 77,25 77,40 L77,54 C77,66 66,72 50,72 C34,72 23,66 23,54 Z" fill="SKIN"/>';
    return '<ellipse cx="50" cy="46" rx="27" ry="26" fill="SKIN"/>';
  }

  /**
   * SVG を返す
   * opts.shirt：シャツの色（チームのビブス色など。なければ本人の「いつもの服の色」）
   * opts.face ：true なら顔だけ（丸いアイコン用）
   * opts.size ：表示の高さ(px)
   */
  const attr = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** 画像生成サービスなどで作ったイラスト画像を使う場合（cfg.img に画像のURL） */
  function imgAvatar(cfg, opts) {
    const face = !!opts.face;
    const h = opts.size || (face ? 36 : 72);
    const pose = face ? 'face' : (opts.pose || 'idle');
    const delay = (hashOf(cfg.img + (opts.seed || '')) % 100) / 100;
    if (face) {
      return '<span class="avatar avatar-imgface" style="width:' + h + 'px;height:' + h + 'px"><img src="' + attr(cfg.img) + '" alt="" loading="lazy"></span>';
    }
    // シャツの色（ビブス）は画像には反映できないので、足元に色つきの丸を敷いてチームがわかるようにする
    const ring = opts.shirt ? '<span class="avatar-img-ring" style="background:' + attr(opts.shirt) + '"></span>' : '';
    return '<span class="avatar avatar-img pose-' + pose + (opts.animate !== false ? ' anim' : '') + '" style="height:' + h + 'px;--d:' + delay + '">' +
      ring + '<img src="' + attr(cfg.img) + '" alt="" loading="lazy" style="height:' + h + 'px"></span>';
  }

  function svg(cfg, opts) {
    opts = opts || {};
    if (cfg.img) return imgAvatar(cfg, opts);
    const skin = SKINS[cfg.skin] || SKINS[0];
    const hairC = (HAIR_COLORS[cfg.hairColor] || HAIR_COLORS[0])[0];
    const hp = HAIR_PATHS[cfg.hair] || HAIR_PATHS.short;
    const shirt = opts.shirt || CLOTH_COLORS[cfg.cloth] || '#FFFFFF';
    const light = isLight(shirt);
    const hatOn = cfg.hat && cfg.hat !== 'none';
    const hatColor = CLOTH_COLORS[cfg.hatColor] || (isLight(shirt) ? '#2F2A25' : shirt);
    const face = !!opts.face;
    // 動き：pose＝決めポーズ（idle/wave/cheer/jump/kick/peace）。animate:false で止める
    const pose = face ? 'face' : (opts.pose || 'idle');
    const anim = opts.animate !== false;
    // 回転の中心（肩・腰・首など）。transform-box: view-box では SVG の座標(0,0)が基準なので、図形の座標をそのまま使う
    const org = (x, y) => ' style="transform-origin:' + x + 'px ' + y + 'px"';

    const head = [];
    head.push('<rect x="45" y="64" width="10" height="9" fill="' + skin + '"/>');
    if (hp.back && !(hatOn && cfg.hat === 'beanie' && cfg.hair === 'bun')) head.push('<path d="' + hp.back + '" fill="' + hairC + '"/>');
    head.push('<circle cx="23" cy="49" r="5" fill="' + skin + '"/><circle cx="77" cy="49" r="5" fill="' + skin + '"/>');
    head.push(headPath(cfg.face).replace('SKIN', skin));
    if (cfg.blush !== false) head.push('<ellipse cx="32.5" cy="57" rx="4.5" ry="2.6" fill="#FF8A80" opacity=".42"/><ellipse cx="67.5" cy="57" rx="4.5" ry="2.6" fill="#FF8A80" opacity=".42"/>');
    if (cfg.freckles) head.push('<g fill="#B57A55" opacity=".6"><circle cx="33" cy="54" r=".9"/><circle cx="36" cy="55.5" r=".9"/><circle cx="31" cy="56.5" r=".9"/><circle cx="67" cy="54" r=".9"/><circle cx="64" cy="55.5" r=".9"/><circle cx="69" cy="56.5" r=".9"/></g>');
    head.push(beardSvg(cfg.beard, hairC));
    // 目は「開いている目」だけ、まばたきできるようにグループにしておく
    const canBlink = ['dot', 'round', 'sharp', 'sleepy'].includes(cfg.eyes || 'dot');
    head.push('<g class="' + (canBlink ? 'av-eyes' : '') + '"' + org(50, 49) + '>' + eyesSvg(cfg.eyes) + '</g>');
    head.push(mouthSvg(cfg.mouth));
    if (hp.side && !hatOn) head.push('<path d="' + hp.side + '" fill="' + hairC + '" opacity="' + (hp.sideOpacity || 1) + '"/>');
    if (!(hatOn && cfg.hat !== 'band')) {
      head.push('<path d="' + hp.front + '" fill="' + hairC + '"' + (hp.opacity ? ' opacity="' + hp.opacity + '"' : '') + '/>');
    } else {
      head.push('<path d="M22,52 C21,44 22,41 25,40 L27,52 Z M78,52 C79,44 78,41 75,40 L73,52 Z" fill="' + hairC + '"/>');
    }
    head.push(browsSvg(cfg.brows, hairC === '#F1EEE8' ? '#B9B2A8' : hairC));
    head.push(glassesSvg(cfg.glasses));
    if (hatOn) head.push(hatSvg(cfg.hat, hatColor));

    const p = [];
    if (!face) {
      p.push('<ellipse class="av-shadow" cx="50" cy="135" rx="24" ry="4.5" fill="#000" opacity=".08"' + org(50, 135) + '/>');
      p.push('<g class="av-fig">');
      // 脚（右脚はキックで動く）
      p.push('<g class="av-leg-l"><rect x="38" y="108" width="9" height="20" rx="4" fill="' + skin + '"/><rect x="35" y="125" width="14" height="8" rx="4" fill="#fff"/><rect x="35" y="129" width="14" height="4" rx="2" fill="#E3DDD3"/></g>');
      p.push('<g class="av-leg-r"' + org(57, 108) + '><rect x="53" y="108" width="9" height="20" rx="4" fill="' + skin + '"/><rect x="51" y="125" width="14" height="8" rx="4" fill="#fff"/><rect x="51" y="129" width="14" height="4" rx="2" fill="#E3DDD3"/></g>');
      p.push('<path d="M34,98 L66,98 L67,114 L52,114 L50,106 L48,114 L33,114 Z" fill="#3B4150"/>');
      // 腕（肩を軸に回るようにグループ化。手の先に小さな丸）
      const arm = (x, rot) => '<g transform="rotate(' + rot + ' ' + (x + 4.5) + ' 80)"><rect x="' + x + '" y="78" width="9" height="25" rx="4.5" fill="' + skin + '"/><circle cx="' + (x + 4.5) + '" cy="101" r="5" fill="' + skin + '"/></g>';
      var armL = '<g class="av-arm-l"' + org(27, 81) + '>' + arm(22, 12) + '</g>';
      var armR = '<g class="av-arm-r"' + org(73, 81) + '>' + arm(69, -12) + (pose === 'peace' ? '<path d="M70,104 L68,112 M74.5,104 L77,111.5" stroke="' + skin + '" stroke-width="3.2" stroke-linecap="round"/>' : '') + '</g>';
      // 上に上げた腕は頭の後ろに隠れないよう、頭より後（手前）に描く
      var raiseL = pose === 'cheer', raiseR = ['cheer', 'wave', 'peace'].includes(pose);
      if (!raiseL) p.push(armL);
      if (!raiseR) p.push(armR);
      const body = 'M30,78 C30,72 38,70 50,70 C62,70 70,72 70,78 L76,90 L68,93 L67,102 L33,102 L32,93 L24,90 Z';
      p.push('<path d="' + body + '" fill="' + shirt + '"/>');
      if (light) p.push('<path d="' + body + '" fill="none" stroke="#E6E0D6" stroke-width="1.2"/>');
      p.push('<path d="M44,71 Q50,77 56,71" fill="none" stroke="' + (light ? '#E6E0D6' : 'rgba(0,0,0,.15)') + '" stroke-width="2" stroke-linecap="round"/>');
    }
    p.push('<g class="av-head"' + org(50, 70) + '>' + head.join('') + '</g>');
    if (!face) {
      if (raiseL) p.push(armL);
      if (raiseR) p.push(armR);
      p.push('</g>');
      if (pose === 'kick') p.push('<g class="av-ball"' + org(78, 126) + '><circle cx="78" cy="126" r="7" fill="#fff" stroke="#2F2A25" stroke-width="1.4"/><path d="M78,122 L81.5,124.5 L80.2,128.6 L75.8,128.6 L74.5,124.5 Z" fill="#2F2A25"/></g>');
    }

    const vb = face ? '13 3 74 74' : '6 0 88 140';
    const h = opts.size || (face ? 36 : 72);
    const w = face ? h : Math.round(h * 88 / 140);
    // 人ごとに動きのタイミングをずらす（全員そろって動くとロボットっぽくなるため）
    const delay = (hashOf(JSON.stringify(cfg) + (opts.seed || '')) % 100) / 100;
    return '<svg class="avatar pose-' + pose + (anim ? ' anim' : '') + '" style="--d:' + delay + '" viewBox="' + vb + '" width="' + w + '" height="' + h + '" aria-hidden="true">' + p.join('') + '</svg>';
  }

  const POSES = [['idle', 'ゆらゆら'], ['wave', '手をふる'], ['cheer', 'バンザイ'], ['jump', 'ジャンプ'], ['kick', 'リフティング'], ['peace', 'ピース']];

  /** おまかせ（ランダム） */
  function random(gender) {
    return defaultAvatar(String(Math.random()), gender || (Math.random() < 0.5 ? '男' : '女'));
  }

  window.Avatar = {
    svg: svg, parse: parse, defaultAvatar: defaultAvatar, random: random,
    SKINS: SKINS, HAIR_COLORS: HAIR_COLORS, CLOTH_COLORS: CLOTH_COLORS,
    HAIRS: HAIRS, FACES: FACES, POSES: POSES, EYES: EYES, BROWS: BROWS, MOUTHS: MOUTHS, GLASSES: GLASSES, BEARDS: BEARDS, HATS: HATS,
  };
})();
