/**
 * サッカーボールのキャラクター（読み込み中・ロゴ・アイコンで使う）
 *  クリーム色のボディに紺の模様と点線の縫い目。上のふちから大きな目がのぞき、眉がふわっと浮いている。
 *  opts.anim = true のときは「模様がくるくる回る・目がキョロキョロ・まばたき・ぴょこぴょこ跳ねる」
 *  （動きのスタイルは style.css の .bc- で始まるクラス）
 */
(function () {
  'use strict';
  const CREAM = '#F8E5B9', NAVY = '#173F55', WHITE = '#FFF6E2';
  const CX = 60, CY = 78, R = 44; // ボールの中心と半径（viewBox 0 0 120 128）
  let uid = 0;

  const pt = (cx, cy, r, deg) => [cx + r * Math.cos(deg * Math.PI / 180), cy + r * Math.sin(deg * Math.PI / 180)];
  const poly = pts => 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L') + ' Z';
  /** 角を丸めた五角形（中心・半径・向き） */
  function pentagon(cx, cy, r, rot) {
    const v = [0, 1, 2, 3, 4].map(k => pt(cx, cy, r, rot + k * 72));
    // 各辺の中点を通る2次曲線で角を少し丸める
    let d = '';
    for (let k = 0; k < 5; k++) {
      const a = v[k], b = v[(k + 1) % 5], c = v[(k + 2) % 5];
      const m1 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], m2 = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
      d += (k === 0 ? 'M' + m1[0].toFixed(1) + ' ' + m1[1].toFixed(1) : '') +
        ' L' + (b[0] * 0.82 + m1[0] * 0.18).toFixed(1) + ' ' + (b[1] * 0.82 + m1[1] * 0.18).toFixed(1) +
        ' Q' + b[0].toFixed(1) + ' ' + b[1].toFixed(1) + ' ' + (b[0] * 0.82 + m2[0] * 0.18).toFixed(1) + ' ' + (b[1] * 0.82 + m2[1] * 0.18).toFixed(1) +
        ' L' + m2[0].toFixed(1) + ' ' + m2[1].toFixed(1);
    }
    return d + ' Z';
  }

  /**
   * ボールの模様：真ん中の五角形＋ふちから半分のぞく5つ＋短い縫い目。
   * ふちの模様は下・左右に置き、目と口のまわり（上側）には来ないようにしている
   */
  function pattern() {
    const ox = CX + 2, oy = CY + 8; // 模様の中心は少し下（上は顔のスペース）
    const seg = (r1, r2, ang) => {
      const a = pt(ox, oy, r1, ang), b = pt(ox, oy, r2, ang);
      return '<path d="M' + a[0].toFixed(1) + ' ' + a[1].toFixed(1) + ' L' + b[0].toFixed(1) + ' ' + b[1].toFixed(1) + '"/>';
    };
    let s = '<path d="' + pentagon(ox, oy, 14, 126) + '" fill="' + NAVY + '"/>';
    for (let k = 0; k < 5; k++) {
      const out = 90 + k * 72;          // ふちの模様の向き（真下から72度ずつ）
      const c = pt(ox, oy, 48, out);
      s += '<path d="' + pentagon(c[0], c[1], 16, out) + '" fill="' + NAVY + '"/>';
      const mid = out + 36;             // 模様と模様のあいだ＝縫い目の向き
      if (mid % 360 !== 270) s += seg(18, 23, mid) + seg(32, 38, mid); // 真上（顔の真ん中）には縫い目を描かない
    }
    return s;
  }
  const PATTERN = pattern();

  /**
   * @param {object} opts { size: 表示サイズpx, anim: 動かすか, label: 読み上げ用の名前 }
   */
  function svg(opts) {
    opts = opts || {};
    const size = opts.size || 48;
    const id = 'bc' + (++uid);
    const cls = 'ballchar' + (opts.anim ? ' bc-anim' : '');
    return '<svg class="' + cls + '" width="' + size + '" height="' + (size * 128 / 120).toFixed(0) + '" viewBox="0 0 120 128" ' +
      (opts.label ? 'role="img" aria-label="' + opts.label + '"' : 'aria-hidden="true"') + '>' +
      '<defs><clipPath id="' + id + '"><circle cx="' + CX + '" cy="' + CY + '" r="' + R + '"/></clipPath></defs>' +
      '<g class="bc-body">' +
        '<ellipse class="bc-shadow" cx="' + CX + '" cy="124" rx="30" ry="3.5" fill="' + NAVY + '" opacity=".12"/>' +
        '<g class="bc-jump">' +
          '<circle cx="' + CX + '" cy="' + CY + '" r="' + R + '" fill="' + CREAM + '"/>' +
          '<g clip-path="url(#' + id + ')"><g class="bc-spin"><g style="stroke:' + NAVY + ';stroke-width:2.6;stroke-linecap:round">' + PATTERN + '</g></g></g>' +
          // 目（ボールの上のふちから、のぞいている）
          '<g class="bc-eyes">' +
            '<g class="bc-eye"><ellipse cx="46" cy="36" rx="10" ry="12" fill="' + WHITE + '"/><ellipse class="bc-pupil" cx="47" cy="38" rx="5.4" ry="7.2" fill="' + NAVY + '"/></g>' +
            '<g class="bc-eye"><ellipse cx="73" cy="36" rx="10" ry="12" fill="' + WHITE + '"/><ellipse class="bc-pupil" cx="74" cy="38" rx="5.4" ry="7.2" fill="' + NAVY + '"/></g>' +
          '</g>' +
          // ふわっと浮いた眉
          '<g class="bc-brows" fill="none" stroke="' + NAVY + '" stroke-width="3.6" stroke-linecap="round">' +
            '<path d="M37 17 Q46 9 55 17"/><path d="M64 17 Q73 9 82 17"/>' +
          '</g>' +
          // 口（小さくにっこり）
          '<path d="M54 56 Q60 61 66 56" fill="none" stroke="' + NAVY + '" stroke-width="3" stroke-linecap="round"/>' +
        '</g>' +
      '</g></svg>';
  }

  window.BallChar = { svg: svg, CREAM: CREAM, NAVY: NAVY };
})();
