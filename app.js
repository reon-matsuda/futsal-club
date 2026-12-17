/**
 * フットサル部アプリ ― 画面側（GitHub Pages で配信）
 *
 * しくみ：
 *  - 起動時に GAS へ「bootstrap」を送り、自分が見てよいデータを一式もらう
 *  - 画面はそのデータから組み立てる（render）
 *  - 何か操作したら GAS に送り、返ってきた最新データで描き直す
 */
(function () {
  'use strict';

  const GAS_URL = (window.APP_CONFIG || {}).GAS_URL;
  const TOKEN_KEY = 'futsal_club_token';
  const LOGIN_DAY_KEY = 'futsal_club_login_day'; // ログインした日（日付が変わったら再ログイン）
  const WD = '日月火水木金土';

  // ビブスの色名 → 画面に出す色
  const BIB_CSS = {
    'オレンジ': '#ff922b', '黄色': '#fcc419', '黄': '#fcc419', '青': '#228be6', '水色': '#4dabf7',
    '赤': '#fa5252', 'ピンク': '#f783ac', '緑': '#40c057', '黄緑': '#94d82d', '白': '#ffffff',
    '黒': '#343a40', '紫': '#9775fa', 'グレー': '#adb5bd', '灰色': '#adb5bd', '紺': '#1c3d8c', '蛍光': '#d8f5a2',
  };

  // ----- アプリの状態 -----
  const S = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    data: null,
    page: 'home',
    authMode: 'login',
    pub: null,            // ログイン前に取得する公開情報（役職一覧など）
    homeView: 'main',     // マイページ内：'main' か 'settings'
    avatarEdit: null,     // キャラ編集中なら { id, cfg }
    recordFy: null,       // 記録を表示する年度（'all'＝通算）
    eventId: null,        // 開催日タブで開いている開催日
    matchEventId: null,   // 試合タブで表示している開催日
    adminTab: 'event',
    adminEventId: null,
    focus: {},            // 試合結果入力で表示している試合（開催日ごと）
    pick: null,           // 得点者を選んでいる途中 { mid, side }
    matchDetail: null,    // 詳細を開いている試合
    matchEdit: null,      // 試合履歴の追加・修正 { eid, d: 下書き }
    memberRec: null,      // オーナーが見ているメンバーの記録 { id, fy }
  };

  // ===================================================================
  //  小さな道具
  // ===================================================================
  const $ = sel => document.querySelector(sel);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const yen = n => (n < 0 ? '-' : '') + '¥' + Math.abs(Number(n) || 0).toLocaleString();
  const pad = n => ('0' + n).slice(-2);
  const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  function fmtDate(s, withYear) {
    if (!s) return '';
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return (withYear ? y + '/' : '') + m + '/' + d + '(' + WD[dt.getDay()] + ')';
  }
  const bibCss = name => BIB_CSS[name] || '#ced4da';
  const genderCls = g => g === '女' ? 'female' : g === '男' ? 'male' : 'unknown';
  const STATUS_LABEL = { open: '受付中', closed: '締切', done: '終了' };

  // フットサル熟練度（5段階）。チーム分けのバランス計算にだけ使う
  const LEVELS = [
    [1, '★1 入門', 'ほぼ未経験・久しぶりの運動'],
    [2, '★2 初級', 'ボールに慣れてきた'],
    [3, '★3 中級', '試合で普通に動ける'],
    [4, '★4 上級', '経験者・チームの中心になれる'],
    [5, '★5 エキスパート', '競技経験が豊富'],
  ];
  const THIS_YEAR = new Date().getFullYear();
  /** 年度（4月はじまり）：2027年3月 → 2026年度 */
  const fyOf = date => { const [y, m] = date.split('-').map(Number); return m >= 4 ? y : y - 1; };

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.add('hidden'), 2500);
  }
  const loading = on => $('#loading').classList.toggle('hidden', !on);

  /**
   * GAS への通信。
   * Content-Type を指定しない（= text/plain）ことで、ブラウザの事前確認（CORSプリフライト）を避けている。
   * GAS はプリフライトに応答できないため、これが GitHub Pages ⇔ GAS をつなぐ定番の書き方。
   */
  async function api(action, payload, quiet) {
    if (!quiet) loading(true); // 自動更新（quiet）のときは「読み込み中」を出さない
    try {
      const res = await fetch(GAS_URL, {
        method: 'POST',
        body: JSON.stringify(Object.assign({ action: action, token: S.token }, payload || {})),
      });
      const j = await res.json();
      if (!j.ok) {
        if (j.error === 'LOGIN_REQUIRED') { clearLogin(); throw new Error('ログインしてください'); }
        throw new Error(j.error);
      }
      return j.data;
    } finally {
      if (!quiet) loading(false);
    }
  }

  /** データを書き換える操作 → 戻ってきた最新データで描き直す */
  async function act(action, payload, okMsg) {
    try {
      S.data = await api(action, payload);
      render();
      if (okMsg) toast(okMsg);
      return true;
    } catch (e) {
      alert(e.message);
      return false;
    }
  }


  // ===================================================================
  //  一時保存＋まとめて同期（操作のたびにくるくるを出さない）
  //   1) 操作したら、すぐ手元のデータ（S.data）に反映して描き直す（LOCAL の関数）
  //   2) 操作は「送信待ち（outbox）」に貯める。端末に保存するので、閉じても消えない
  //   3) 最後の操作から2.5秒（最初の操作から最大8秒）たったら、まとめて1回で送る（batch）
  //   4) 返ってきた最新データに置き換え、まだ送っていない操作があれば上からもう一度反映する
  //   5) 失敗したら少し待って再送。同じ操作を二重に実行しないよう、各操作に受付番号（opid）を付ける
  // ===================================================================
  const OUTBOX_KEY = 'futsal_outbox';
  const Sync = {
    ops: [],          // 送信待ち
    busy: false,      // 送信中
    failCount: 0,     // 続けて失敗した回数（再送までの待ち時間に使う）
    timer: null, firstAt: 0,
    savedAt: 0,       // 最後に保存できた時刻（「保存しました」の表示用）
    load() {
      try {
        const o = JSON.parse(localStorage.getItem(OUTBOX_KEY) || 'null');
        Sync.ops = o && S.data && o.member === S.data.me.id ? o.ops : [];
      } catch (e) { Sync.ops = []; }
    },
    save() {
      try {
        if (Sync.ops.length && S.data) localStorage.setItem(OUTBOX_KEY, JSON.stringify({ member: S.data.me.id, ops: Sync.ops }));
        else localStorage.removeItem(OUTBOX_KEY);
      } catch (e) { /* 保存できない端末でも、送信待ちはメモリ上に残る */ }
    },
    /** 操作を受け付ける：手元に反映 → 送信待ちに追加 → 少し後に送る */
    queue(action, payload, msg) {
      const op = Object.assign({ opid: Logic.newId_('o'), action: action }, payload);
      try { if (LOCAL[action]) LOCAL[action](S.data, op); } catch (e) { console.warn('local apply', action, e); }
      Sync.ops.push(op);
      Sync.save();
      if (!Sync.firstAt) Sync.firstAt = Date.now();
      Sync.schedule(2500);
      requestRender();
      if (msg) toast(msg);
      Sync.badge();
    },
    schedule(ms) {
      clearTimeout(Sync.timer);
      const maxWait = Sync.firstAt ? Math.max(0, 8000 - (Date.now() - Sync.firstAt)) : ms;
      Sync.timer = setTimeout(() => Sync.flush(), Math.min(ms, maxWait));
    },
    /** 送信待ちをまとめて送る。送り終わるまで待てる（await Sync.flush()） */
    async flush() {
      clearTimeout(Sync.timer);
      if (Sync.busy) { await Sync._wait; return; }
      if (!Sync.ops.length || !S.token) return;
      Sync.busy = true;
      Sync.badge();
      const sending = Sync.ops.slice();
      let resolve;
      Sync._wait = new Promise(r => { resolve = r; });
      try {
        const r = await api('batch', { ops: sending }, true);
        const done = new Set(r.done || []);
        Sync.ops = Sync.ops.filter(o => !done.has(o.opid));
        Sync.failCount = 0;
        Sync.firstAt = Sync.ops.length ? Date.now() : 0;
        Sync.savedAt = Date.now();
        // 最新データに置き換え、まだ送っていない操作を上からもう一度反映
        S.data = r.data;
        Sync.ops.forEach(o => { try { if (LOCAL[o.action]) LOCAL[o.action](S.data, o); } catch (e) { /* 次の同期で正しくなる */ } });
        Sync.save();
        requestRender();
        if (r.errors && r.errors.length) alert('保存できなかった操作があります：\n' + r.errors.map(e => '・' + e.error).join('\n') + '\n（画面は保存された内容に戻しました）');
        if (Sync.ops.length) Sync.schedule(1000);
      } catch (e) {
        Sync.failCount++;
        // 通信できないときは、少しずつ間をあけて再送（5秒→15秒→30秒…）
        Sync.timer = setTimeout(() => Sync.flush(), Math.min(60000, [5000, 15000, 30000][Sync.failCount - 1] || 60000));
      } finally {
        Sync.busy = false;
        resolve();
        Sync.badge();
      }
    },
    /** アプリを閉じる・別アプリに切り替えるときは、待たずにすぐ送る（返事は受け取れないが、次回起動時の再送は二重にならない） */
    beacon() {
      if (!Sync.ops.length || !S.token || !navigator.sendBeacon) return;
      try { navigator.sendBeacon(GAS_URL, JSON.stringify({ action: 'batch', token: S.token, ops: Sync.ops })); } catch (e) { /* 次回起動時に送る */ }
    },
    /** ヘッダー右上の保存状況 */
    badge() {
      const el = document.getElementById('sync-pill');
      if (!el) return;
      let html = '', cls = '';
      if (Sync.busy) { html = '<i class="fa-solid fa-arrows-rotate fa-spin"></i> 保存中…'; cls = 'busy'; }
      else if (Sync.ops.length && Sync.failCount) { html = '<i class="fa-solid fa-triangle-exclamation"></i> 未送信 ' + Sync.ops.length + '件'; cls = 'warn'; }
      else if (Sync.ops.length) { html = '<i class="fa-solid fa-circle"></i> 未保存 ' + Sync.ops.length + '件'; cls = 'pending'; }
      else if (Date.now() - Sync.savedAt < 2500) { html = '<i class="fa-solid fa-check"></i> 保存しました'; cls = 'ok'; setTimeout(() => Sync.badge(), 2600); }
      el.className = 'sync-pill ' + cls + (html ? '' : ' hidden');
      el.innerHTML = html;
    },
  };

  /** 入力中は描き直さない（入力欄から離れたら描き直す）。打っている途中にカーソルが飛ぶのを防ぐ */
  let renderPending = false;
  function requestRender() {
    const a = document.activeElement;
    if (a && $('#app').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { renderPending = true; return; }
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }
  document.addEventListener('focusout', () => setTimeout(() => {
    const a = document.activeElement;
    if (renderPending && !(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) { renderPending = false; requestRender(); }
  }, 0));

  /** すぐ結果が必要な操作（配信・パスワード・権限など）：先に送信待ちを送り切ってから実行する */
  async function actNow(action, payload, okMsg) {
    await Sync.flush();
    return act(action, payload, okMsg);
  }

  /** ログイン前でも必要な情報（新規登録の役職の選択肢など） */
  async function loadPublic() {
    try { S.pub = await api('publicInfo'); } catch (e) { S.pub = { titles: [] }; }
  }

  // ===================================================================
  //  通知（OneSignal の Webプッシュ）
  //   ・この端末を「アプリのメンバーID」に結びつける（OneSignal.login）
  //   ・GAS からメンバーIDを宛先に送ると、その人の端末に届く
  // ===================================================================
  const CFG = window.APP_CONFIG || {};
  const Push = {
    os: null,       // 初期化が終わった OneSignal
    failed: false,  // 読み込めなかった（広告ブロック・通信エラーなど）
    init() {
      if (!CFG.ONESIGNAL_APP_ID) return;
      window.OneSignalDeferred = window.OneSignalDeferred || [];
      window.OneSignalDeferred.push(async OneSignal => {
        try {
          await OneSignal.init({
            appId: CFG.ONESIGNAL_APP_ID,
            safari_web_id: CFG.ONESIGNAL_SAFARI_WEB_ID,
            // 受信用ファイルはアプリと別フォルダに置いている（GitHub Pages の /futsal-club/ 配下）
            serviceWorkerPath: 'futsal-club/push/onesignal/OneSignalSDKWorker.js',
            serviceWorkerParam: { scope: '/futsal-club/push/onesignal/' },
          });
          Push.os = OneSignal;
          OneSignal.Notifications.addEventListener('permissionChange', () => render());
          OneSignal.User.PushSubscription.addEventListener('change', () => render());
          Push.link();
          render();
        } catch (e) {
          Push.failed = true;
          Push.lastError = '準備：' + e.message;
          console.warn('OneSignal init failed', e);
        }
      });
    },
    /** ログイン中のメンバーとこの端末を結びつける */
    link() {
      if (Push.os && S.data && S.data.me) Push.os.login(S.data.me.id).catch(e => console.warn(e));
    },
    /** ログアウトしたとき：この端末に、そのメンバー宛ての通知が届かないようにする */
    unlink() {
      if (Push.os) Push.os.logout().catch(e => console.warn(e));
    },
    isIos: () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
    isStandalone: () => window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches),
    /**
     * いまの状態：
     *  'ios-install' … iPhone で、まだホーム画面から開いていない（そのままでは通知を受け取れない）
     *  'unsupported' … このブラウザは通知に対応していない
     *  'loading'     … 準備中
     *  'denied'      … 通知を「ブロック」している（端末の設定から許可が必要）
     *  'on' / 'off'  … 受け取る／受け取らない
     */
    state() {
      if (Push.isIos() && !Push.isStandalone()) return 'ios-install';
      if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
      if (Push.failed) return 'unsupported';
      if (!Push.os) return 'loading';
      if (Notification.permission === 'denied') return 'denied';
      return Push.os.User.PushSubscription.optedIn ? 'on' : 'off';
    },
    /**
     * 「通知を受け取る」：
     *  OneSignal の requestPermission を使う。これが「許可の確認」と「この端末の宛先（プッシュトークン）の登録」を
     *  まとめて行う正式な方法。ブラウザの許可だけ先に取ると宛先が登録されず、通知が届かない（以前の不具合の原因）。
     *  そのあと optIn で「受け取る」状態にし、登録番号が付くまで待って結果を必ず表示する。
     */
    async enable() {
      if (!Push.os) { alert('通知の準備がまだできていません。数秒待ってからもう一度押してください。'); return; }
      toast('通知の許可を確認しています…');
      const sub = Push.os.User.PushSubscription;
      try {
        if (Notification.permission === 'granted') await sub.optIn(); // 以前「受け取らない」になった端末を戻す
        await Push.os.Notifications.requestPermission();               // 許可の確認＋宛先の登録
        if (Notification.permission === 'granted') await sub.optIn();
      } catch (e) { Push.lastError = '登録：' + e.message; }
      if (Notification.permission === 'denied') {
        alert('通知がブロックされています。\nChromeのアドレスバー左のマーク →「権限」（または「サイトの設定」）→「通知」を「許可」にしてから、もう一度押してください。');
        render(); return;
      }
      if (Notification.permission !== 'granted') {
        alert('許可の画面が表示されませんでした。\nChromeのアドレスバーに小さなベルのマークが出ていたら、それをタップして「許可」を選んでください。\n出ていない場合は、アドレスバー左のマーク →「権限」→「通知」を「許可」にしてから、もう一度押してください。');
        render(); return;
      }
      Push.link();
      // 登録番号と宛先（トークン）が付くまで最大10秒待つ
      for (let i = 0; i < 20 && !(sub.id && sub.token && sub.optedIn); i++) await new Promise(r => setTimeout(r, 500));
      if (sub.id && sub.token && sub.optedIn) {
        Push.lastError = '';
        toast('通知をオンにしました🔔');
      } else {
        Push.lastError = '登録が完了しませんでした（番号' + (sub.id ? 'あり' : 'なし') + '・宛先' + (sub.token ? 'あり' : 'なし') + '）';
        alert('通知の許可はできましたが、登録が終わりませんでした。\nページを再読み込みしてから、もう一度「通知を受け取る」を押してください。');
      }
      render();
    },
    /** トラブル時に見る情報（どこで止まっているか） */
    diag() {
      const o = Push.os;
      return [
        '許可：' + ('Notification' in window ? Notification.permission : '非対応'),
        '準備：' + (o ? 'OK' : Push.failed ? '失敗' : '準備中'),
        '受け取る設定：' + (o ? (o.User.PushSubscription.optedIn ? 'オン' : 'オフ') : '-'),
        '登録番号：' + (o && o.User.PushSubscription.id ? 'あり' : 'なし'),
        '宛先：' + (o && o.User.PushSubscription.token ? 'あり' : 'なし'),
        'ホーム画面から起動：' + (Push.isStandalone() ? 'はい' : 'いいえ'),
      ].concat(Push.lastError ? ['エラー：' + Push.lastError] : []).join(' ／ ');
    },
    async disable() {
      if (!Push.os) return;
      await Push.os.User.PushSubscription.optOut();
      toast('通知をオフにしました');
      render();
    },
  };

  /** マイページ・設定に出す「通知」のカード */
  function pushCard(inSettings) {
    const st = Push.state();
    if (!CFG.ONESIGNAL_APP_ID) return '';
    if (!inSettings && (st === 'on' || st === 'loading' || st === 'unsupported')) return '';
    if (!inSettings && localLater()) return '';
    const head = '<h3><i class="fa-regular fa-bell"></i>チーム発表の通知</h3>';
    let body = '';
    if (st === 'on') {
      body = '<p>この端末で通知を受け取ります。参加した日にチームが発表されると届きます。</p>' +
        '<div class="row"><button class="btn sub sm" onclick="App.pushOn()">登録し直す</button><button class="btn sub sm" onclick="App.pushOff()">通知をオフにする</button></div>';
    } else if (st === 'off') {
      body = '<p>参加した日にチームが発表されたら、この端末に「チームが発表されました！」とお知らせします。</p>' +
        '<button class="btn" onclick="App.pushOn()"><i class="fa-regular fa-bell"></i> 通知を受け取る</button>';
    } else if (st === 'ios-install') {
      body = '<p>iPhoneで通知を受け取るには、先にこのアプリを<b>ホーム画面に追加</b>してください。</p>' +
        '<ol class="howto"><li>Safariの下にある <i class="fa-solid fa-arrow-up-from-bracket"></i>（共有）をタップ</li>' +
        '<li>「ホーム画面に追加」→「追加」</li><li>ホーム画面の「フットサル部」アイコンから開いて、ログイン</li>' +
        '<li>このカードの「通知を受け取る」をタップ</li></ol>';
    } else if (st === 'denied') {
      body = '<p>この端末では通知がブロックされています。端末（ブラウザ）の設定で、このサイトの通知を「許可」にしてください。</p>';
    } else if (st === 'loading') {
      body = '<p class="muted">通知の準備中です…</p>';
    } else {
      body = '<p class="muted">このブラウザは通知に対応していません。Android は Chrome、iPhone は Safari で開いてください。</p>';
    }
    const later = inSettings || st === 'denied' ? '' : '<div class="center"><button class="linkish" onclick="App.pushLater()">あとで</button></div>';
    const diag = inSettings ? '<details class="diag"><summary class="muted clickable">診断情報</summary><div class="muted">' + esc(Push.diag()) + '</div></details>' : '';
    return '<div class="card push-card">' + head + body + later + diag + '</div>';
  }
  const LATER_KEY = 'futsal_push_later';
  function localLater() {
    try { const v = localStorage.getItem(LATER_KEY); return v && Date.now() - Number(v) < 7 * 86400000; } catch (e) { return false; } // 「あとで」は1週間だけ隠す
  }

  function clearLogin() {
    S.token = '';
    S.data = null;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(LOGIN_DAY_KEY);
    S.recordFy = null;
    if (!S.pub) loadPublic().then(render);
    render();
  }

  // ===================================================================
  //  データの見方（集計用の関数）
  // ===================================================================
  const D = () => S.data;
  const memberOf = id => D().members.find(m => m.id === id);
  const eventOf = id => D().events.find(e => e.id === id);
  const nameOf = id => (memberOf(id) || { name: '（退会）' }).name;
  /** 自分が紹介した人のうち、この日に参加する人 */
  const referredToday = ev => (D().me.referred || []).filter(id => attendeesOf(ev.id).some(a => a.member_id === id));
  const eventsDesc = () => D().events.slice().sort((a, b) => b.date.localeCompare(a.date));
  const attendeesOf = eid => D().attendance.filter(a => a.event_id === eid && a.status === 'yes');
  const myAttendance = eid => D().attendance.find(a => a.event_id === eid && a.member_id === D().me.id);

  /** 次回の開催（今日以降で一番近い日。なければ直近の過去） */
  function nextEvent() {
    const t = todayStr();
    const up = D().events.filter(e => e.date >= t).sort((a, b) => a.date.localeCompare(b.date));
    return up[0] || eventsDesc()[0] || null;
  }

  /**
   * その開催日のチーム。チームは「部」ごと（リーグ戦を終えて組み直すと次の部のチームになる）。
   *  stage を指定しなければ「いまの部」。いまの部にまだチームがなければ、いちばん新しい部のチーム
   *  exact=true なら、指定（いま）の部のチームだけ（管理画面のチーム分け用）
   */
  function teamsOf(eid, stage, exact) {
    const ev = eventOf(eid);
    const rows = D().teams.filter(t => t.event_id === eid);
    let st = stage || (ev ? ev.stage : 1);
    if (!stage && !exact && !rows.some(t => (t.stage || 1) === st) && rows.length) st = Math.max.apply(null, rows.map(t => t.stage || 1));
    const g = {};
    rows.filter(t => (t.stage || 1) === st).forEach(t => {
      (g[t.team_key] = g[t.team_key] || { key: t.team_key, bib: t.bib_color, members: [], stage: st }).members.push(t.member_id);
    });
    return Object.values(g).sort((a, b) => a.key.localeCompare(b.key));
  }
  const teamOfMember = (eid, mid, stage) => teamsOf(eid, stage).find(t => t.members.includes(mid));
  /**
   * 試合の片方のチーム { key, bib, members }。
   *  試合履歴で出場メンバーを手入力した試合はそのメンバー、それ以外はその部のチームのメンバー
   */
  function sideOf(m, side) {
    const key = m[side];
    const t = teamsOf(m.event_id, m.stage).find(x => x.key === key);
    const own = (m.home_members && m.home_members.length) || (m.away_members && m.away_members.length);
    const bibs = D().settings.bib_colors || [];
    const bib = t ? t.bib : (key ? bibs[Logic.TEAM_KEYS.indexOf(key) % (bibs.length || 1)] || '' : '');
    return { key: key, bib: bib, members: own ? (m[side + '_members'] || []) : (t ? t.members : []) };
  }
  /** その試合での、メンバーのチーム名（出ていなければ ''） */
  function keyInMatch(m, mid) {
    if (sideOf(m, 'home').members.includes(mid)) return m.home;
    if (sideOf(m, 'away').members.includes(mid)) return m.away;
    return '';
  }
  const matchesOf = eid => D().matches.filter(m => m.event_id === eid).sort((a, b) => a.stage - b.stage || a.round - b.round || a.slot - b.slot);
  const FORMAT_LABEL = { league: 'リーグ戦', tournament: 'トーナメント' };
  /**
   * 1日の試合を「部」ごとにまとめる（リーグ戦 → トーナメント → … と途中で切り替えた場合に何部かになる）
   * 戻り値：[{ stage: 1, type: 'league', matches: [...] }, ...]
   */
  function stagesOf(eid) {
    const g = {};
    matchesOf(eid).forEach(m => { (g[m.stage] = g[m.stage] || { stage: m.stage, type: m.type, matches: [] }).matches.push(m); });
    return Object.values(g).sort((a, b) => a.stage - b.stage);
  }
  /** 部の見出し（部が1つだけなら「第1部」は付けない） */
  const stageTitle = (st, multi) => (multi ? '第' + st.stage + '部　' : '') + FORMAT_LABEL[st.type];
  const maxRoundOf = ms => Math.max.apply(null, ms.map(m => m.round).concat([1]));
  /** 同じ部の試合だけ */
  const sameStage = m => matchesOf(m.event_id).filter(x => x.stage === m.stage);
  const isScored = m => m.home_score !== null && m.away_score !== null;

  function winnerOf(m) {
    if (!m.home || !m.away || !isScored(m)) return '';
    if (m.home_score !== m.away_score) return m.home_score > m.away_score ? m.home : m.away;
    if (m.home_pk === null || m.away_pk === null || m.home_pk === m.away_pk) return '';
    return m.home_pk > m.away_pk ? m.home : m.away;
  }

  const goalsOfMatch = mid => D().goals.filter(g => g.match_id === mid);
  /** 得点者の表示（例：⚽ ゆき×2、れおん） */
  function scorersLine(mid) {
    const cnt = {};
    goalsOfMatch(mid).forEach(g => { cnt[g.member_id] = (cnt[g.member_id] || 0) + 1; });
    const ids = Object.keys(cnt);
    if (!ids.length) return '';
    return '<div class="scorers">⚽ ' + ids.map(id => nameTag(id) + (cnt[id] > 1 ? '×' + cnt[id] : '')).join('、') + '</div>';
  }

  /** リーグ戦の順位表（勝点 → 得失点差 → 総得点） */
  function standings(eid, list) {
    const st = {};
    teamsOf(eid, list && list[0] && list[0].stage).forEach(t => { st[t.key] = { key: t.key, bib: t.bib, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }; });
    (list || matchesOf(eid)).filter(m => m.type === 'league' && isScored(m)).forEach(m => {
      const h = st[m.home], a = st[m.away];
      if (!h || !a) return;
      h.p++; a.p++;
      h.gf += m.home_score; h.ga += m.away_score; a.gf += m.away_score; a.ga += m.home_score;
      if (m.home_score > m.away_score) { h.w++; a.l++; h.pts += 3; }
      else if (m.home_score < m.away_score) { a.w++; h.l++; a.pts += 3; }
      else { h.d++; a.d++; h.pts++; a.pts++; }
    });
    const arr = Object.values(st);
    arr.sort((x, y) => y.pts - x.pts || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf || x.key.localeCompare(y.key));
    let rank = 0, prev = null;
    arr.forEach((s, i) => {
      const sig = s.pts + '|' + (s.gf - s.ga) + '|' + s.gf;
      if (sig !== prev) { rank = i + 1; prev = sig; }
      s.rank = rank;
    });
    return arr;
  }

  /** 自分の試合履歴（すべての開催日から、自分のチームが出た試合を集める） */
  /** who を省略すると自分。オーナーがメンバーの記録を見るときは、そのメンバーを渡す */
  function myHistory(who) {
    const me = (who || D().me).id;
    const out = [];
    D().events.forEach(ev => {
      matchesOf(ev.id).forEach(m => {
        const k = keyInMatch(m, me);
        if (!k) return;
        const t = { key: k };
        const mineHome = m.home === t.key;
        let res = '';
        if (isScored(m)) {
          const w = winnerOf(m);
          res = w ? (w === t.key ? 'W' : 'L') : (m.type === 'league' ? 'D' : '');
        }
        out.push({ ev: ev, m: m, myKey: t.key, oppKey: mineHome ? m.away : m.home, res: res,
                   my: mineHome ? m.home_score : m.away_score, opp: mineHome ? m.away_score : m.home_score });
      });
    });
    return out.sort((a, b) => b.ev.date.localeCompare(a.ev.date) || b.m.stage - a.m.stage || b.m.round - a.m.round || b.m.slot - a.m.slot);
  }

  // ===================================================================
  //  キャラ（avatar.js で描く）
  // ===================================================================
  function avatarCfg(id) {
    const m = memberOf(id) || {};
    return Avatar.parse(m.avatar, m.id || id, m.gender);
  }
  /** メンバーのキャラ。opts.face=true で顔だけ、opts.shirt でシャツの色 */
  const avatarOf = (id, opts) => Avatar.svg(avatarCfg(id), opts);

  /** ログイン画面などに置く、見本のキャラたち（実在のメンバーではない） */
  function heroIllust() {
    const crew = [
      [{ hair: 'pony', hairColor: 2, skin: 1 }, '#F3A6B8'],
      [{ hair: 'spiky', hairColor: 0, skin: 2 }, '#FFB347'],
      [{ hair: 'center', hairColor: 1, skin: 0, glasses: true }, '#7FB8E6'],
      [{ hair: 'bob', hairColor: 3, skin: 0 }, '#8CCB8A'],
    ];
    const poses = ['wave', 'cheer', 'kick', 'jump'];
    return '<div class="hero-illust">' + crew.map((c, i) =>
      '<span class="hero-p">' + Avatar.svg(Avatar.parse(Object.assign({ brows: 'normal', mouth: ['teeth', 'grin', 'smile', 'cat'][i], eyes: ['smile', 'dot', 'round', 'dot'][i] }, c[0]), 'hero' + i), { shirt: c[1], size: 84, pose: poses[i] }) + '</span>').join('') + '</div>';
  }

  // ===================================================================
  //  部品
  // ===================================================================
  function nameTag(id) {
    const m = memberOf(id);
    if (!m) return '<span class="unknown">（退会）</span>';
    return '<span class="' + genderCls(m.gender) + '">' + esc(m.name) + '</span>';
  }

  function teamChip(eid, key, withBib, stage) {
    if (!key) return '<span class="muted">未定</span>';
    const t = teamsOf(eid, stage).find(x => x.key === key);
    const bib = t ? t.bib : '';
    return '<span class="team-chip" style="--bib:' + bibCss(bib) + '">' + esc(key) + (withBib && bib ? '<small>(' + esc(bib) + ')</small>' : '') + '</span>';
  }

  function ytLink(url) {
    return url
      ? '<a class="yt" href="' + esc(url) + '" target="_blank" rel="noopener" title="動画を見る"><i class="fa-brands fa-youtube"></i></a>'
      : '<span class="yt none"><i class="fa-brands fa-youtube"></i></span>';
  }

  function scoreText(m) {
    if (!isScored(m)) return '<span class="muted">vs</span>';
    let s = m.home_score + ' - ' + m.away_score;
    if (m.home_pk !== null && m.away_pk !== null) s += '<span class="pk">PK ' + m.home_pk + '-' + m.away_pk + '</span>';
    return s;
  }

  function matchRow(m, myKey) {
    const mine = myKey && (m.home === myKey || m.away === myKey);
    return '<div class="match clickable' + (mine ? ' mine' : '') + '" onclick="App.openMatch(\'' + m.id + '\')">' +
      '<div class="h">' + teamChip(m.event_id, m.home, false, m.stage) + '</div>' +
      '<div class="score">' + scoreText(m) + '</div>' +
      '<div>' + teamChip(m.event_id, m.away, false, m.stage) + '</div>' +
      '<div>' + ytLink(m.youtube_url) + '</div>' + scorersLine(m.id) + '</div>';
  }

  function teamsGrid(eid, highlightKey, stage) {
    const ts = teamsOf(eid, stage);
    if (!ts.length) return '<p class="muted">チーム分けはまだです。</p>';
    return '<div class="team-grid">' + ts.map(t =>
      '<div class="team-box' + (t.key === highlightKey ? ' mine' : '') + '" style="--bib:' + bibCss(t.bib) + '">' +
      '<div class="t">' + esc(t.key) + 'チーム <span class="muted">' + esc(t.bib) + '</span></div>' +
      '<div class="m">' + t.members.map(id => '<div>' + nameTag(id) + '</div>').join('') + '</div></div>'
    ).join('') + '</div>';
  }

  function statusBadge(ev) {
    return '<span class="status ' + esc(ev.status) + '">' + (STATUS_LABEL[ev.status] || '') + '</span>';
  }

  function eventInfoLine(ev) {
    return [ev.start_time && '<i class="fa-regular fa-clock"></i> ' + esc(ev.start_time),
            ev.place && '<i class="fa-solid fa-location-dot"></i> ' + esc(ev.place)].filter(Boolean).join('　');
  }

  // ===================================================================
  //  画面：ログイン／新規登録
  // ===================================================================
  /** プロフィール入力欄（新規登録と設定画面で共通）。cur に今の値を入れると初期選択される */
  function profileFields(cur) {
    cur = cur || {};
    const titles = (S.data ? D().titles : (S.pub ? S.pub.titles : [])) || [];
    const years = [];
    for (let y = THIS_YEAR - 5; y >= THIS_YEAR - 90; y--) years.push(y);
    return '<label class="lbl">性別</label><div class="seg">' +
      ['男', '女'].map(g => '<label><input type="radio" name="pf-gender" value="' + g + '"' + (cur.gender === g ? ' checked' : '') + '><span>' + g + '</span></label>').join('') + '</div>' +
      '<label class="lbl">年齢（生まれ年）</label><select id="pf-birth"><option value="">選んでください</option>' +
      years.map(y => '<option value="' + y + '"' + (cur.birth_year === y ? ' selected' : '') + '>' + y + '年生まれ（' + (THIS_YEAR - y) + '歳）</option>').join('') + '</select>' +
      '<label class="lbl">フットサル熟練度</label><div class="levels">' +
      LEVELS.map(l => '<label class="level-opt"><input type="radio" name="pf-level" value="' + l[0] + '"' + (cur.level === l[0] ? ' checked' : '') + '><span><b>' + l[1] + '</b><small>' + l[2] + '</small></span></label>').join('') + '</div>' +
      '<label class="lbl">役職（該当する人だけ）</label><select id="pf-title"><option value="">なし</option>' +
      titles.map(t => '<option value="' + esc(t.title) + '"' + ((cur.title_pending || cur.title) === t.title ? ' selected' : '') + '>' + esc(t.title) +
        (t.fee !== null ? '（参加費' + yen(t.fee) + '・要承認）' : '') + '</option>').join('') + '</select>' +
      (cur.title_pending ? '<div class="pending-note"><i class="fa-regular fa-hourglass-half"></i> 「' + esc(cur.title_pending) + '」は管理者の承認待ちです。承認されるまでは' + (cur.title ? '「' + esc(cur.title) + '」' : '役職なし') + 'の参加費になります。</div>' : '') +
      '<p class="muted">参加費が変わる役職（要承認）は、管理者が承認したあとに反映されます。</p>' +
      '<p class="muted">年齢・熟練度はチーム分けのバランス、役職は参加費の計算に使います。年齢・熟練度は他のメンバーには表示されません。</p>';
  }
  /** 新規登録の「紹介者を選ぶ」。一番上は初参加でない人向けの「（初参加ではない）」 */
  function referrerField() {
    const list = (S.pub && S.pub.referrers) || [];
    return '<label class="lbl">紹介者を選ぶ</label><select id="pf-referrer"><option value="">選んでください</option>' +
      '<option value="none">（初参加ではない）</option>' +
      list.map(m => '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>').join('') + '</select>' +
      '<p class="muted">はじめて参加する人は、誘ってくれた人を選んでください。初参加の日は本人も紹介者も参加費0円です。</p>';
  }
  function readProfile() {
    const r = document.querySelector('input[name="pf-gender"]:checked');
    const l = document.querySelector('input[name="pf-level"]:checked');
    return { gender: r ? r.value : '', birth_year: val('pf-birth'), level: l ? l.value : '', title: val('pf-title') };
  }

  // ===================================================================
  //  画面：ログイン／新規登録
  // ===================================================================
  function renderAuth() {
    if (S.authMode === 'forgot' || S.authMode === 'reset') return renderAuthHero() + (S.authMode === 'reset' ? renderResetForm() : renderForgot());
    const reg = S.authMode === 'register';
    return '<div class="auth-hero">' + heroIllust() + '<div class="auth-title">' + esc((S.pub && S.pub.settings && S.pub.settings.club_name) || 'フットサル部') + '</div><div class="muted center">出欠・チーム・試合の記録</div></div>' +
      '<div class="card">' +
      '<div class="tabs"><button class="tab ' + (!reg ? 'active' : '') + '" onclick="App.authMode(\'login\')">ログイン</button>' +
      '<button class="tab ' + (reg ? 'active' : '') + '" onclick="App.authMode(\'register\')">はじめての人</button></div>' +
      '<label class="lbl">名前（参加名）</label><input id="au-name" autocomplete="username" placeholder="例：れおん">' +
      '<label class="lbl">' + (reg ? 'パスワード（4文字以上）' : 'パスワード') + '</label><input id="au-pass" type="password" autocomplete="' + (reg ? 'new-password' : 'current-password') + '">' +
      (reg ? '' : '<p class="muted" style="font-size:12px;margin:4px 0 0">管理者に登録してもらった人は、パスワードは空欄のままでログインできます。</p>') +
      (reg ? '<label class="lbl">メールアドレス（任意）</label><input id="au-email" type="email" autocomplete="email" placeholder="パスワードを忘れたときの再設定に使います">' : '') +
      (reg ? profileFields({}) + referrerField() + '<p class="muted">これまでフォームで出欠していた人は、同じ参加名で登録すると過去の記録が引き継がれます。</p>' : '') +
      '<div class="spacer"></div><button class="btn" onclick="App.submitAuth()">' + (reg ? '登録してはじめる' : 'ログイン') + '</button>' +
      '</div>' +
      (reg ? '' : '<div class="center"><button class="linkish" onclick="App.authMode(\'forgot\')">パスワードを忘れた方はこちら</button></div>');
  }
  function renderAuthHero() {
    return '<div class="auth-hero">' + heroIllust() + '<div class="auth-title">' + esc((S.pub && S.pub.settings && S.pub.settings.club_name) || 'フットサル部') + '</div></div>';
  }
  /** パスワードを忘れた：登録したメールアドレスに再設定リンクを送る */
  function renderForgot() {
    return '<div class="card"><h3><i class="fa-solid fa-envelope"></i>パスワードの再設定</h3>' +
      (S.forgotMsg ? '<div class="tip-box" style="margin-bottom:10px">' + esc(S.forgotMsg) + '</div>' : '<p class="muted">登録したメールアドレスを入れてください。パスワードを決め直すためのリンクを送ります。</p>') +
      '<label class="lbl">メールアドレス</label><input id="fg-email" type="email" autocomplete="email">' +
      '<div class="spacer"></div><button class="btn" onclick="App.requestReset()">再設定メールを送る</button>' +
      '<p class="muted" style="font-size:12px">メールアドレスを登録していない人は、オーナー（管理者）にパスワードのリセットを頼んでください。リセット後は名前だけ（パスワード空欄）でログインできます。</p>' +
      '<div class="center"><button class="linkish" onclick="App.authMode(\'login\')"><i class="fa-solid fa-chevron-left"></i> ログインに戻る</button></div></div>';
  }
  /** メールのリンクから開いた：新しいパスワードを決める */
  function renderResetForm() {
    return '<div class="card"><h3><i class="fa-solid fa-key"></i>新しいパスワードを決める</h3>' +
      '<label class="lbl">新しいパスワード（4文字以上）</label><input id="rs-pass" type="password" autocomplete="new-password">' +
      '<label class="lbl">もう一度</label><input id="rs-pass2" type="password" autocomplete="new-password">' +
      '<div class="spacer"></div><button class="btn" onclick="App.submitReset()">このパスワードにする</button>' +
      '<div class="center"><button class="linkish" onclick="App.authMode(\'login\')">やめてログイン画面へ</button></div></div>';
  }

  // ===================================================================
  //  画面：マイページ
  // ===================================================================
  function renderHome() {
    if (S.homeView === 'settings') return renderMySettings();
    const d = D(), me = d.me;
    let html = '<div class="card greet"><div class="greet-l"><button class="greet-av" onclick="App.editAvatar(\'' + me.id + '\')" aria-label="キャラを編集">' + avatarOf(me.id, { face: true, size: 48 }) + '</button>' +
      '<div><div class="muted">こんにちは</div><span class="greet-name"><span class="' + genderCls(me.gender) + '">' + esc(me.name) + '</span> さん</span>' +
      (me.title ? '<span class="badge">' + esc(me.title) + '</span>' : '') +
      (me.role === 'owner' ? '<span class="badge owner">オーナー</span>' : me.role === 'admin' ? '<span class="badge admin">管理者</span>' : '') +
      '</div></div><button class="icon-btn2" onclick="App.homeView(\'settings\')" aria-label="設定"><i class="fa-solid fa-gear"></i><small>設定</small></button></div>';
    if (me.hasPassword === false) html += '<div class="card tip-box"><b><i class="fa-solid fa-key"></i> パスワードがまだありません</b><p class="muted" style="margin:4px 0 8px">名前だけでログインできる状態です。パスワードを決めておくと安心です。</p>' +
      '<button class="btn sub sm" onclick="App.homeView(\'settings\')">パスワードを決める</button></div>';

    html += pushCard(false);
    const t = todayStr();
    const todayEv = d.events.filter(e => e.date === t)[0];
    if (todayEv) {
      html += renderToday(todayEv);
    } else {
      const ev = d.events.filter(e => e.date > t).sort((a, b) => a.date.localeCompare(b.date))[0];
      html += ev ? renderNext(ev) : '<div class="card"><p class="muted">次回の開催はまだ登録されていません。</p></div>';
    }
    html += renderRecords();
    return html;
  }

  function joinButton(ev, label) {
    return '<button class="btn ok big-btn" onclick="App.rsvp(\'' + ev.id + '\',\'yes\')">' + (label || '参加する') + '</button>';
  }
  /** 初参加で0円になっている参加か（支払い前だけ） */
  const isFirstFree = a => a && a.fee_note === 'first' && !a.paid;
  /** 紹介した人の初参加で0円になっている参加か */
  const isReferrerFree = a => a && a.fee_note === 'referrer' && !a.paid;
  /** 0円の理由つきの表示（通常は null） */
  const freeLabel = a => isFirstFree(a) ? '初参加の為0円です！' : isReferrerFree(a) ? '紹介者の為0円です！' : null;

  /** 参加費の下の小さなリンク：「参加を取り消す」と、初参加の人には「初参加ではない」 */
  function cancelLink(ev, a) {
    const links = [];
    if (ev.status === 'open' && !a.paid) links.push('<button class="linkish" onclick="App.cancelJoin(\'' + ev.id + '\')">参加を取り消す</button>');
    if (isFirstFree(a)) links.push('<button class="linkish" onclick="App.notFirst()">初参加ではない</button>');
    return links.length ? '<div class="center link-row">' + links.join('') + '</div>' : '';
  }

  /**
   * 当日の表示：参加ボタン → 参加費 → チーム発表（OKを押すまで大きく表示） → 試合中
   * チーム・試合は管理者が「配信」してから表示する（管理者本人のマイページでも同じ）
   */
  function renderToday(ev) {
    const me = D().me;
    const mine = myAttendance(ev.id);
    const going = mine && mine.status === 'yes';
    let html = '<div class="card event-card"><h3><i class="fa-solid fa-location-dot"></i>本日 ' + fmtDate(ev.date) + statusBadge(ev) + '</h3>' +
      '<div class="muted">' + eventInfoLine(ev) + '　参加 ' + attendeesOf(ev.id).length + '人</div>' +
      (ev.note ? '<div style="margin-top:6px;font-size:14px">' + esc(ev.note) + '</div>' : '');
    if (!going) {
      html += ev.status === 'open' ? '<div class="spacer"></div>' + joinButton(ev, '⚽ 今日参加する！') : '<p class="muted">受付は終了しています。</p>';
      return html + '</div>';
    }
    html += '</div>';

    // 本日の参加費
    const feeCard = '<div class="card fee-card"><div class="muted">本日の参加費</div>' +
      (freeLabel(mine)
        ? '<div class="fee-first">🎉 ' + freeLabel(mine) + '</div>' +
          (isReferrerFree(mine) ? '<div class="muted">紹介した ' + referredToday(ev).map(id => esc(nameOf(id))).join('・') + ' さんが今日初参加です</div>' : '')
        : '<div class="fee-big">' + yen(mine.fee) + '</div>' +
          (mine.paid ? '<span class="badge ok">支払い済み</span>' : mine.fee ? '<span class="badge warn">未払い：受付で支払ってください</span>' : '<span class="badge">無料</span>')) +
      cancelLink(ev, mine) + '</div>';

    const team = isPublished(ev) ? teamOfMember(ev.id, me.id) : null;
    if (!team) return html + feeCard + '<div class="card center muted">チーム発表をお待ちください⚽</div>';

    // チーム発表：OK を押すまでは大きく表示
    if (!isAcked(ev)) return html + announceCard(ev, team) + feeCard;

    html += liveCard(ev, team) + myTeamStrip(ev, team) + feeCard;

    // 本日の自分の試合
    const myMatches = matchesOf(ev.id).filter(m => m.home === team.key || m.away === team.key);
    if (myMatches.length) {
      const myGoals = D().goals.filter(g => g.event_id === ev.id && g.member_id === me.id).length;
      html += '<div class="card"><h3><i class="fa-solid fa-futbol"></i>本日の試合' + (myGoals ? '<span class="badge ok">今日 ' + myGoals + 'ゴール</span>' : '') + '</h3>' +
        myMatches.map(m => matchRow(m, team.key)).join('') +
        '<div class="spacer"></div><button class="btn sub sm" onclick="App.openMatches(\'' + ev.id + '\')">対戦表・順位を見る</button></div>';
    }
    return html;
  }

  // ----- チーム発表を見たか（OKを押したか）。配信し直されたら、もう一度表示する -----
  const ackKey = ev => 'futsal_ack_' + ev.id + '_' + ev.published_at;
  function isAcked(ev) { try { return localStorage.getItem(ackKey(ev)) === '1'; } catch (e) { return !!S.acked && S.acked[ackKey(ev)]; } }
  function setAcked(ev, on) {
    try { on ? localStorage.setItem(ackKey(ev), '1') : localStorage.removeItem(ackKey(ev)); }
    catch (e) { S.acked = S.acked || {}; S.acked[ackKey(ev)] = on; }
  }

  /** チーム発表（でかでか表示） */
  function announceCard(ev, team) {
    const me = D().me;
    const bibHex = bibCss(team.bib);
    const mates = team.members.filter(id => id !== me.id);
    return '<div class="my-team announce" style="--bib:' + bibHex + '">' +
      '<div class="announce-head">📣 チームが発表されました！</div>' +
      '<div class="big">あなたは <b>' + esc(team.key) + '</b> チーム！</div>' +
      (team.bib ? '<div class="bib-line bib-big"><span class="bib-swatch"></span>ビブスは「<b>' + esc(team.bib) + '</b>」です</div>' : '') +
      '<div class="crew">' + [me.id].concat(mates).map(id =>
        '<div class="crew-p' + (id === me.id ? ' me' : '') + '">' + avatarOf(id, { shirt: bibHex, size: id === me.id ? 88 : 74, pose: id === me.id ? (avatarCfg(me.id).pose || 'wave') : 'idle' }) +
        '<div class="crew-n">' + (id === me.id ? 'あなた' : nameTag(id)) + '</div></div>').join('') + '</div>' +
      '<div class="spacer"></div><button class="btn big-btn" onclick="App.ackTeam(\'' + ev.id + '\')">OK</button></div>';
  }

  /** OK後に出す、自分のチームの小さな表示 */
  function myTeamStrip(ev, team) {
    return '<div class="card team-strip" style="--bib:' + bibCss(team.bib) + '"><span class="bib-swatch"></span>' +
      '<div>あなたは <b>' + esc(team.key) + '</b> チーム' + (team.bib ? '・ビブス「' + esc(team.bib) + '」' : '') + '</div>' +
      '<button class="linkish" style="margin:0" onclick="App.unackTeam(\'' + ev.id + '\')">チーム発表を見る</button></div>';
  }

  /**
   * いま注目する試合：「試合中」の試合（自分のチームの試合を優先）→ なければ、いまの部でまだ終わっていない最初の試合
   */
  function currentMatch(ev, myKey) {
    const ms = matchesOf(ev.id).filter(m => m.home && m.away);
    const live = ms.filter(m => m.status === 'live');
    const lv = live.find(m => m.home === myKey || m.away === myKey) || live[0];
    if (lv) return { m: lv, live: true };
    const next = ms.find(m => m.status !== 'done' && m.stage === ev.stage) || ms.find(m => m.status !== 'done');
    return next ? { m: next, live: false } : null;
  }

  /** 「試合中」カード：どこ対どこ・メンバー・ビブスの色・スコア */
  function liveCard(ev, team) {
    const all = matchesOf(ev.id);
    const refresh = '<div class="center"><button class="linkish" onclick="App.refresh()"><i class="fa-solid fa-rotate-right"></i> 最新の状態に更新</button></div>';
    const cur = currentMatch(ev, team.key);
    if (!cur) {
      const msg = !all.length || !ev.format ? (all.length ? '次の試合を準備中です。少しお待ちください⚽' : '試合の組み合わせを準備中です。少しお待ちください⚽')
        : '本日の試合はすべて終了しました。おつかれさまでした！🎉';
      return '<div class="card live-card center"><p style="margin:6px 0">' + msg + '</p>' + refresh + '</div>';
    }
    const m = cur.m;
    const st = sameStage(m);
    const no = st.indexOf(m) + 1;
    const multi = stagesOf(ev.id).length > 1;
    const label = (multi ? '第' + m.stage + '部 ' : '') + FORMAT_LABEL[m.type] + '・第' + no + '試合' + (m.type === 'tournament' ? '（' + roundLabel(m) + '）' : '');
    const side = key => {
      const t = sideOf(m, key === m.home ? 'home' : 'away');
      return '<div class="live-side' + (key === team.key ? ' mine' : '') + '" style="--bib:' + bibCss(t.bib) + '">' +
        '<div class="ls-team"><span class="bib-swatch"></span><b>' + esc(key) + '</b>チーム</div>' +
        '<div class="ls-bib">' + (t.bib ? 'ビブス：' + esc(t.bib) : 'ビブスなし') + '</div>' +
        '<div class="ls-members">' + t.members.map(id => '<div>' + nameTag(id) + (id === D().me.id ? '<small>（あなた）</small>' : '') + '</div>').join('') + '</div></div>';
    };
    const score = isScored(m) ? m.home_score + '<span>-</span>' + m.away_score : '<span class="vs">vs</span>';
    const pk = m.home_pk !== null && m.away_pk !== null ? '<div class="muted">PK ' + m.home_pk + '-' + m.away_pk + '</div>' : '';
    const playing = m.home === team.key || m.away === team.key;
    let note = '';
    if (!playing) {
      const nx = all.find(x => x !== m && x.status !== 'done' && (x.home === team.key || x.away === team.key));
      note = '<p class="muted center">あなたの ' + esc(team.key) + 'チームは休憩中' +
        (nx ? '。次は第' + (sameStage(nx).indexOf(nx) + 1) + '試合（vs ' + esc(nx.home === team.key ? nx.away : nx.home) + 'チーム）です' : 'です') + '</p>';
    }
    return '<div class="card live-card' + (cur.live ? ' on' : '') + '">' +
      '<div class="live-head">' + (cur.live ? '<span class="live-dot"></span>試合中' : '⏱ 次の試合') + '<span class="muted">' + label + '</span></div>' +
      '<div class="live-teams">' + side(m.home) + '<div class="live-score">' + score + pk + '</div>' + side(m.away) + '</div>' +
      scorersLine(m.id) + note + refresh + '</div>';
  }

  /** 当日以外：次回の予定（前もって参加を押しておくこともできる） */
  function renderNext(ev) {
    const mine = myAttendance(ev.id);
    const going = mine && mine.status === 'yes';
    let html = '<div class="card event-card"><h3><i class="fa-regular fa-calendar"></i>次回の開催</h3>' +
      '<div class="event-date">' + fmtDate(ev.date, true) + statusBadge(ev) + '</div>' +
      '<div class="muted" style="margin-top:4px">' + eventInfoLine(ev) + '　参加予定 ' + attendeesOf(ev.id).length + '人</div>' +
      (ev.note ? '<div style="margin-top:6px;font-size:14px">' + esc(ev.note) + '</div>' : '');
    if (going) html += '<div class="spacer"></div><div class="center"><span class="badge ok">✅ 参加予定（' + (freeLabel(mine) || '参加費 ' + yen(mine.fee)) + '）</span></div>' + cancelLink(ev, mine);
    else if (ev.status === 'open') html += '<div class="spacer"></div>' + joinButton(ev, '参加する') + '<p class="muted center">当日マイページから押してもOKです</p>';
    return html + '</div>';
  }

  // ----- 年度別の記録 -----
  function recordData(fy, who) {
    const d = D(), me = who || d.me, t = todayStr();
    const inFy = date => fy === 'all' || fyOf(date) === fy;
    const myYes = d.attendance.filter(a => a.member_id === me.id && a.status === 'yes')
      .map(a => eventOf(a.event_id)).filter(e => e && e.date <= t && inFy(e.date));
    // 参加率の分母：その年度に開催された日（参加者がいた日）のうち、自分が初めて関わった日以降
    const firstDate = [me.created_at].concat(d.attendance.filter(a => a.member_id === me.id).map(a => (eventOf(a.event_id) || {}).date))
      .filter(Boolean).sort()[0] || t;
    const held = d.events.filter(e => e.date <= t && inFy(e.date) && e.date >= firstDate && attendeesOf(e.id).length > 0);
    const hist = myHistory(who).filter(h => h.ev.date <= t && inFy(h.ev.date) && h.res);
    const goals = d.goals.filter(g => g.member_id === me.id && inFy((eventOf(g.event_id) || { date: '0000-01-01' }).date));
    return {
      events: myYes.sort((a, b) => b.date.localeCompare(a.date)),
      attended: myYes.length, held: held.length,
      rate: held.length ? Math.round(myYes.length / held.length * 100) : 0,
      goals: goals.length, played: hist.length,
      w: hist.filter(h => h.res === 'W').length, dr: hist.filter(h => h.res === 'D').length, l: hist.filter(h => h.res === 'L').length,
    };
  }

  /**
   * チームメイト相性（エンタメ）
   *  - 同じチームになった回数（開催日単位）
   *  - 一緒に出た試合の勝率 → 最強の相棒
   *  - 相手チームにいたときの自分の勝率 → 天敵／よく対戦する相手 → 宿命のライバル
   */
  function buddyStats(fy, who) {
    const me = (who || D().me).id, t = todayStr();
    const same = {}, withP = {}, withW = {}, vsP = {}, vsW = {}, vsL = {};
    const inc = (o, k) => { o[k] = (o[k] || 0) + 1; };
    D().events.forEach(ev => {
      if (ev.date > t || (fy !== 'all' && fyOf(ev.date) !== fy)) return;
      // 同じチームになった回数は「開催日ごと」に1回（組み直した日は、どこかの部で同じなら1回）
      const sameToday = new Set();
      const stages = Array.from(new Set(D().teams.filter(x => x.event_id === ev.id).map(x => x.stage || 1)));
      stages.forEach(stg => {
        const mineS = teamsOf(ev.id, stg).find(x => x.members.includes(me));
        if (mineS) mineS.members.forEach(id => { if (id !== me) sameToday.add(id); });
      });
      matchesOf(ev.id).forEach(m => {
        const myK = keyInMatch(m, me);
        if (!myK || !isScored(m)) return;
        const mine = sideOf(m, m.home === myK ? 'home' : 'away');
        const opp = sideOf(m, m.home === myK ? 'away' : 'home');
        mine.members.forEach(id => { if (id !== me) sameToday.add(id); });
        const w = winnerOf(m);
        const res = w ? (w === mine.key ? 'W' : 'L') : 'D';
        mine.members.forEach(id => { if (id === me) return; inc(withP, id); if (res === 'W') inc(withW, id); });
        (opp ? opp.members : []).forEach(id => { inc(vsP, id); if (res === 'W') inc(vsW, id); if (res === 'L') inc(vsL, id); });
      });
      sameToday.forEach(id => inc(same, id));
    });
    // アプリ導入前のチーム分け実績（KUMIWAKE）も「同じチームになった回数」に足す（試合結果はないので相棒・天敵には使わない）
    const groups = {};
    (D().history || []).forEach(h => {
      if (h.date > t || (fy !== 'all' && fyOf(h.date) !== fy)) return;
      const k = h.session + '|' + h.team;
      (groups[k] = groups[k] || []).push(h.member_id);
    });
    let fromHistory = 0;
    Object.values(groups).forEach(ids => {
      if (!ids.includes(me)) return;
      fromHistory++;
      ids.forEach(id => { if (id !== me) inc(same, id); });
    });
    const MIN = 3; // 勝率を出すのに必要な最低試合数（1〜2試合の偶然で決まらないように）
    const rank = (ids, score) => ids.map(id => ({ id: id, v: score(id) })).sort((a, b) => b.v - a.v);
    const sameRank = rank(Object.keys(same), id => same[id] + (withP[id] || 0) / 1000).slice(0, 3);
    const partner = rank(Object.keys(withP).filter(id => withP[id] >= MIN), id => (withW[id] || 0) / withP[id] + withP[id] / 10000)[0];
    // 天敵＝負け越している相手の中で、負けの割合がいちばん高い人
    const nemesis = rank(Object.keys(vsP).filter(id => vsP[id] >= MIN && (vsL[id] || 0) > (vsW[id] || 0)),
      id => (vsL[id] || 0) / vsP[id] + vsP[id] / 10000)[0];
    // 宿命のライバル＝いちばん多く対戦した人（天敵と同じ人になったら次点を出す）
    const rivals = rank(Object.keys(vsP), id => vsP[id]);
    const rival = rivals.find(x => !nemesis || x.id !== nemesis.id) || rivals[0];
    return {
      fromHistory: fromHistory,
      sameRank: sameRank.map(x => ({ id: x.id, n: same[x.id] })),
      partner: partner && { id: partner.id, p: withP[partner.id], w: withW[partner.id] || 0 },
      nemesis: nemesis && { id: nemesis.id, p: vsP[nemesis.id], l: vsL[nemesis.id] || 0, w: vsW[nemesis.id] || 0 },
      rival: rival && { id: rival.id, p: vsP[rival.id], w: vsW[rival.id] || 0, l: vsL[rival.id] || 0 },
    };
  }

  function renderBuddies(fy, who) {
    const b = buddyStats(fy, who);
    if (!b.sameRank.length) return '';
    const medal = ['🥇', '🥈', '🥉'];
    const pct = (a, n) => Math.round(a / n * 100) + '%';
    let html = '<div class="card buddy"><h3><i class="fa-solid fa-handshake-simple"></i>チームメイト相性</h3>' +
      '<div class="buddy-sub">いちばん同じチームになった人' + (b.fromHistory ? '<span class="muted">（KUMIWAKEの ' + b.fromHistory + '回分を含む）</span>' : '') + '</div>' +
      b.sameRank.map((x, i) => '<div class="buddy-row"><span class="medal">' + medal[i] + '</span>' + avatarOf(x.id, { face: true, size: 34 }) + nameTag(x.id) + '<span class="buddy-v">' + x.n + '回</span></div>').join('');
    const box = (icon, title, id, sub) => '<div class="buddy-box">' + avatarOf(id, { face: true, size: 44 }) + '<div><div class="bb-title">' + icon + ' ' + title + '</div><div class="bb-name">' + nameTag(id) + '</div><div class="muted">' + sub + '</div></div></div>';
    html += '<div class="buddy-grid">';
    if (b.partner) html += box('💪', '最強の相棒', b.partner.id, '一緒だと勝率 ' + pct(b.partner.w, b.partner.p) + '（' + b.partner.p + '試合）');
    if (b.nemesis) html += box('😈', '天敵', b.nemesis.id, '対戦成績 ' + b.nemesis.w + '勝' + b.nemesis.l + '敗（' + b.nemesis.p + '試合）');
    if (b.rival) html += box('🔥', '宿命のライバル', b.rival.id, b.rival.p + '回対戦　' + b.rival.w + '勝' + b.rival.l + '敗');
    html += '</div>';
    if (!b.partner) html += '<p class="muted">一緒に3試合以上すると「最強の相棒」「天敵」が出てきます。</p>';
    return html + '</div>';
  }

  /**
   * 記録（参加回数・勝敗・相性・参加履歴）。
   *  who を省略すると自分のマイページ用。オーナーがメンバーの記録を見るときは who にそのメンバーを渡す
   */
  function renderRecords(who) {
    const d = D(), me = who || d.me, other = !!who;
    const years = Array.from(new Set(d.attendance.filter(a => a.member_id === me.id && a.status === 'yes')
      .map(a => eventOf(a.event_id)).filter(Boolean).map(e => fyOf(e.date))
      .concat((d.history || []).filter(h => h.member_id === me.id).map(h => fyOf(String(h.date).slice(0, 10))))
      .concat([fyOf(todayStr())]))).sort((a, b) => b - a);
    if (!other && S.recordFy === null) S.recordFy = years[0];
    if (other && S.memberRec.fy === null) S.memberRec.fy = years[0];
    const fy = other ? S.memberRec.fy : S.recordFy;
    const r = recordData(fy, who);
    let html = '<div class="card"><div class="row" style="margin-bottom:10px"><h3 style="margin:0;border:none;padding:0"><i class="fa-solid fa-chart-simple"></i>' + (other ? '記録' : 'あなたの記録') + '</h3>' +
      '<select style="flex:0 0 130px" onchange="App.' + (other ? 'memberRecFy' : 'recordFy') + '(this.value)">' +
      years.map(y => '<option value="' + y + '"' + (fy === y ? ' selected' : '') + '>' + y + '年度</option>').join('') +
      '<option value="all"' + (fy === 'all' ? ' selected' : '') + '>通算</option></select></div>' +
      '<div class="stats">' +
      stat(r.attended + '<small>回</small>', '参加回数') +
      stat(r.rate + '<small>%</small>', '参加率（' + r.attended + '/' + r.held + '）') +
      stat(r.goals + '<small>点</small>', 'ゴール') +
      stat(r.w + '<small>勝</small>', '勝った回数') +
      stat(r.w + '-' + r.dr + '-' + r.l, '勝-分-負') +
      stat((r.played ? Math.round(r.w / r.played * 100) : 0) + '<small>%</small>', '勝率（' + r.played + '試合）') +
      '</div></div>';

    html += renderBuddies(fy, who);

    // 参加履歴（開催日ごと。タップで試合とYouTubeを表示）
    html += '<div class="card"><h3><i class="fa-solid fa-clock-rotate-left"></i>参加履歴</h3>';
    if (!r.events.length) html += '<p class="muted">この年度の参加記録はありません。</p>';
    r.events.forEach(ev => {
      // 部ごとにチームが変わるので、試合ごとに「その部での自分のチーム」で見る
      const team = teamOfMember(ev.id, me.id);
      const myKeyIn = m => keyInMatch(m, me.id);
      const ms = matchesOf(ev.id).filter(m => { const k = myKeyIn(m); return k && (m.home === k || m.away === k); });
      const res = { W: 0, D: 0, L: 0, X: 0 };
      ms.forEach(m => {
        if (!isScored(m)) return;
        const w = winnerOf(m);
        res[w ? (w === myKeyIn(m) ? 'W' : 'L') : (m.type === 'league' ? 'D' : 'X')]++;
      });
      const g = D().goals.filter(x => x.event_id === ev.id && x.member_id === me.id).length;
      // オーナーが見るときは、その日の参加費と支払い状況も出す
      const att = other ? d.attendance.find(a => a.event_id === ev.id && a.member_id === me.id) : null;
      const feeBadge = att && att.fee !== undefined ? ' <span class="badge ' + (att.fee === 0 ? 'gray' : att.paid ? 'ok' : 'warn') + '">' + (att.fee === 0 ? '0円' : yen(att.fee) + (att.paid ? ' 支払済' : ' 未払い')) + '</span>' : '';
      const summary = [res.W && res.W + '勝', res.D && res.D + '分', res.L && res.L + '敗'].filter(Boolean).join('') || (ms.length ? '' : '試合記録なし');
      const hasVideo = ms.some(m => m.youtube_url);
      html += '<details class="hist"><summary><span class="muted">' + fmtDate(ev.date, true) + '</span> ' +
        (team ? teamChip(ev.id, team.key) : '') + ' <b>' + summary + '</b>' +
        (g ? ' <span class="badge ok">⚽' + g + '</span>' : '') + (hasVideo ? ' <i class="fa-brands fa-youtube" style="color:#f00"></i>' : '') + feeBadge + '</summary>' +
        (ms.length ? ms.map(m => matchRow(m, myKeyIn(m))).join('') : '<p class="muted">試合の記録はありません。</p>') + '</details>';
    });
    html += '</div>';
    // KUMIWAKE（アプリ以前）の記録：オーナーが見るときだけ、日付とチームを並べる
    if (other) {
      const inFy = date => fy === 'all' || fyOf(date) === fy;
      const old = {};
      (d.history || []).filter(h => h.member_id === me.id && inFy(String(h.date).slice(0, 10))).forEach(h => {
        const dt = String(h.date).slice(0, 10);
        (old[dt] = old[dt] || []).push(h.team + (h.session ? '（' + h.session + '）' : ''));
      });
      const dates = Object.keys(old).sort().reverse();
      if (dates.length) html += '<div class="card"><h3><i class="fa-solid fa-box-archive"></i>KUMIWAKEの記録（アプリ以前）<span class="badge gray">' + dates.length + '日</span></h3>' +
        dates.map(dt => '<div class="list-item"><span class="muted">' + fmtDate(dt, true) + '</span><span>' + old[dt].map(esc).join('・') + '</span></div>').join('') + '</div>';
    }
    return html;
  }

  /** オーナー：メンバーの記録を、本人のマイページと同じ形で見る（画面の上に重ねて出す） */
  function memberRecordModal() {
    const m = memberOf(S.memberRec.id);
    if (!m) { S.memberRec = null; return ''; }
    const yes = D().attendance.filter(a => a.member_id === m.id && a.status === 'yes').map(a => eventOf(a.event_id)).filter(Boolean)
      .sort((a, b) => b.date.localeCompare(a.date));
    const t = todayStr();
    const past = yes.filter(e => e.date <= t), next = yes.filter(e => e.date > t);
    return '<div class="modal-bg" onclick="if(event.target===this)App.memberRecord(null)"><div class="modal">' +
      '<div class="md-head"><div style="display:flex;align-items:center;gap:10px">' + avatarOf(m.id, { face: true, size: 44 }) +
      '<div><div class="md-title">' + nameTag(m.id) + ' さん</div><div class="muted">通算 ' + past.length + '回参加' +
      (past.length ? '・最後に来た日 ' + fmtDate(past[0].date, true) : '') + (next.length ? '・次回 ' + fmtDate(next[next.length - 1].date) + ' 参加予定' : '') + '</div></div></div>' +
      '<button class="icon-btn" onclick="App.memberRecord(null)" aria-label="閉じる"><i class="fa-solid fa-xmark"></i></button></div>' +
      renderRecords(m) + '</div></div>';
  }
  const stat = (v, k) => '<div class="stat"><div class="v">' + v + '</div><div class="k">' + k + '</div></div>';

  // ----- マイページの設定 -----
  function renderMySettings() {
    const me = D().me;
    return '<button class="btn sub sm" onclick="App.homeView(\'main\')"><i class="fa-solid fa-chevron-left"></i> マイページへ</button><div class="spacer"></div>' +
      '<div class="card av-card"><div>' + avatarOf(me.id, { size: 96, pose: avatarCfg(me.id).pose || 'wave' }) + '</div><div><div class="muted">あなたのキャラ</div><button class="btn sub sm" onclick="App.editAvatar(\'' + me.id + '\')"><i class="fa-solid fa-wand-magic-sparkles"></i> キャラを編集</button></div></div>' +
      '<div class="card"><h3><i class="fa-regular fa-user"></i>プロフィール</h3>' +
      '<label class="lbl">名前（参加名）</label><input id="pf-name" value="' + esc(me.name) + '">' +
      profileFields(me) +
      '<label class="lbl">メールアドレス（任意）</label><input id="pf-email" type="email" autocomplete="email" value="' + esc(me.email || '') + '" placeholder="パスワードを忘れたときの再設定に使います">' +
      '<p class="muted" style="font-size:12px;margin:4px 0 0">ほかのメンバーには見えません（管理者だけが見られます）。</p><div class="spacer"></div>' +
      '<button class="btn" onclick="App.saveProfile()">保存する</button></div>' +
      (me.hasPassword === false
        ? '<div class="card" id="pw-card"><h3><i class="fa-solid fa-key"></i>パスワードを決める</h3><p class="muted">いまは名前だけ（パスワード空欄）でログインできる状態です。パスワードを決めておくと、ほかの人があなたの名前でログインできなくなります。</p>' +
          '<label class="lbl">新しいパスワード（4文字以上）</label><input id="pw-new" type="password" autocomplete="new-password">' +
          '<div class="spacer"></div><button class="btn" onclick="App.changePassword()">パスワードを決める</button></div>'
        : '<div class="card"><h3><i class="fa-solid fa-key"></i>パスワード変更</h3>' +
          '<label class="lbl">今のパスワード</label><input id="pw-old" type="password" autocomplete="current-password">' +
          '<label class="lbl">新しいパスワード</label><input id="pw-new" type="password" autocomplete="new-password">' +
          '<div class="spacer"></div><button class="btn sub" onclick="App.changePassword()">変更する</button></div>') +
      pushCard(true) +
      '<div class="card"><button class="btn sub" onclick="App.logout()">ログアウト</button></div>';
  }

  // ===================================================================
  //  画面：開催日一覧・詳細
  // ===================================================================
  function renderEvents() {
    if (S.eventId && eventOf(S.eventId)) return renderEventDetail(eventOf(S.eventId));
    const t = todayStr();
    const list = eventsDesc();
    const upcoming = list.filter(e => e.date >= t).reverse();
    const past = list.filter(e => e.date < t);
    const row = ev => {
      const mine = myAttendance(ev.id);
      return '<div class="list-item clickable" onclick="App.openEvent(\'' + ev.id + '\')"><div>' +
        '<b>' + fmtDate(ev.date, true) + '</b>' + statusBadge(ev) +
        '<div class="muted">' + eventInfoLine(ev) + '　参加 ' + attendeesOf(ev.id).length + '人</div></div>' +
        '<div>' + (mine && mine.status === 'yes' ? '<span class="badge">参加</span>' : '') + ' <i class="fa-solid fa-chevron-right muted"></i></div></div>';
    };
    return '<div class="card"><h3><i class="fa-regular fa-calendar"></i>これからの開催</h3>' + (upcoming.length ? upcoming.map(row).join('') : '<p class="muted">予定はまだありません。</p>') + '</div>' +
      '<div class="card"><h3><i class="fa-solid fa-box-archive"></i>過去の開催</h3>' + (past.length ? past.slice(0, 80).map(row).join('') : '<p class="muted">記録はありません。</p>') + '</div>';
  }

  function renderEventDetail(ev) {
    const me = D().me;
    const myTeam = teamOfMember(ev.id, me.id);
    const att = attendeesOf(ev.id);
    const ms = matchesOf(ev.id);
    let html = '<button class="btn sub sm" onclick="App.openEvent(null)"><i class="fa-solid fa-chevron-left"></i> 一覧へ</button><div class="spacer"></div>' +
      '<div class="card event-card"><div class="event-date">' + fmtDate(ev.date, true) + statusBadge(ev) + '</div>' +
      '<div class="muted">' + eventInfoLine(ev) + '</div>' + (ev.note ? '<p>' + esc(ev.note) + '</p>' : '') + '</div>';
    if (ev.status === 'open') {
      const mine = myAttendance(ev.id);
      const going = mine && mine.status === 'yes';
      html += '<div class="card"><div class="rsvp" style="margin:0">' +
        '<button class="btn ok ' + (mine && !going ? 'off' : '') + '" onclick="App.rsvp(\'' + ev.id + '\',\'yes\')">' + (going ? '✅ 参加予定' : '参加する') + '</button>' +
        '<button class="btn danger ' + (going || !mine ? 'off' : '') + '" onclick="App.rsvp(\'' + ev.id + '\',\'no\')">不参加</button></div></div>';
    }
    html += '<div class="card"><h3><i class="fa-regular fa-hand"></i>参加者（' + att.length + '人）</h3><div class="name-list">' +
      (att.length ? att.map(a => '<span>' + nameTag(a.member_id) + '</span>').join('') : '<span class="muted">まだいません</span>') + '</div></div>';
    html += '<div class="card"><h3><i class="fa-solid fa-shirt"></i>チーム</h3>' + teamsGrid(ev.id, myTeam && myTeam.key) + '</div>';
    if (ms.length) html += '<div class="card"><h3><i class="fa-solid fa-futbol"></i>試合</h3>' + ms.map(m => matchRow(m, myTeam && myTeam.key)).join('') +
      '<div class="spacer"></div><button class="btn sub" onclick="App.openMatches(\'' + ev.id + '\')">対戦表・順位を見る</button></div>';
    return html;
  }

  // ===================================================================
  //  画面：試合（リーグ戦表／トーナメント表）
  // ===================================================================
  function renderMatches() {
    const evs = eventsDesc().filter(e => matchesOf(e.id).length);
    if (!evs.length) return '<div class="card"><p class="muted">まだ試合がありません。</p></div>';
    if (!S.matchEventId || !evs.find(e => e.id === S.matchEventId)) S.matchEventId = evs[0].id;
    const ev = eventOf(S.matchEventId);
    const myTeam = teamOfMember(ev.id, D().me.id);
    const myKey = myTeam && myTeam.key;
    const stages = stagesOf(ev.id);
    const multi = stages.length > 1;

    let html = '<div class="card"><select onchange="App.openMatches(this.value)">' +
      evs.map(e => '<option value="' + e.id + '"' + (e.id === ev.id ? ' selected' : '') + '>' + fmtDate(e.date, true) + '（' + stagesOf(e.id).map(st => FORMAT_LABEL[st.type]).join('→') + '）</option>').join('') +
      '</select>' + (myKey ? '<p class="muted">あなたは ' + teamChip(ev.id, myKey, true) + ' チームです（黄色の枠）</p>' : '') + '</div>';

    stages.forEach(st => {
      const ms = st.matches;
      const pre = multi ? '<span class="stage-no">第' + st.stage + '部</span>' : '';
      if (st.type === 'tournament') {
        html += '<div class="card"><h3><i class="fa-solid fa-trophy"></i>' + pre + 'トーナメント表</h3>' + bracketHtml(ev.id, myKey, ms) + '</div>';
      } else {
        const sd = standings(ev.id, ms);
        if (sd.some(x => x.p > 0)) {
          const pod = r => sd.find(x => x.rank === r);
          const p = (r, cls, icon) => { const x = pod(r); return '<div class="podium ' + cls + '"><div class="pn">' + (x ? teamChip(ev.id, x.key, false, st.stage) : '-') + '</div>' + icon + '<br>' + r + '位</div>'; };
          html += '<div class="card"><h3><i class="fa-solid fa-medal"></i>' + pre + '表彰台</h3><div class="podium-wrapper">' + p(2, 'rank-2', '🥈') + p(1, 'rank-1', '👑') + p(3, 'rank-3', '🥉') + '</div></div>';
        }
        html += '<div class="card"><h3><i class="fa-solid fa-chart-simple"></i>' + pre + '順位表</h3><div class="scroll-x"><table><thead><tr><th>順</th><th>チーム</th><th>試</th><th>勝</th><th>分</th><th>負</th><th>得</th><th>失</th><th>差</th><th>点</th></tr></thead><tbody>' +
          sd.map(x => '<tr class="' + (x.key === myKey ? 'mine' : '') + '"><td>' + x.rank + '</td><td>' + teamChip(ev.id, x.key, false, st.stage) + '</td><td>' + x.p + '</td><td>' + x.w + '</td><td>' + x.d + '</td><td>' + x.l +
            '</td><td>' + x.gf + '</td><td>' + x.ga + '</td><td>' + (x.gf - x.ga > 0 ? '+' : '') + (x.gf - x.ga) + '</td><td><b>' + x.pts + '</b></td></tr>').join('') +
          '</tbody></table></div></div>';
        html += '<div class="card"><h3><i class="fa-solid fa-table-cells"></i>' + pre + 'リーグ戦表</h3>' + crossTable(ev.id, myKey, ms) + '</div>';
      }
      // 試合の一覧：タップすると得点者・メンバー・動画などの詳細
      html += '<div class="card"><h3><i class="fa-solid fa-futbol"></i>' + pre + '試合一覧</h3>' + ms.map(m => historyRow(m)).join('') +
        '<p class="muted" style="font-size:12px">タップすると得点者・メンバー・動画を見られます</p></div>';
    });
    return html;
  }

  /** 星取表：行のチームから見た結果。2周リーグなら複数スコアを並べる */
  function crossTable(eid, myKey, list) {
    const ms = (list || matchesOf(eid)).filter(m => m.type === 'league');
    const stg = ms[0] && ms[0].stage;
    const keys = teamsOf(eid, stg).map(t => t.key);
    const cell = (a, b) => {
      if (a === b) return '<td class="self"></td>';
      const res = ms.filter(m => (m.home === a && m.away === b) || (m.home === b && m.away === a)).map(m => {
        if (!isScored(m)) return '<span class="muted">-</span>';
        const mine = m.home === a ? m.home_score : m.away_score, opp = m.home === a ? m.away_score : m.home_score;
        const mark = mine > opp ? '○' : mine < opp ? '●' : '△';
        return mark + mine + '-' + opp;
      });
      return '<td>' + res.join('<br>') + '</td>';
    };
    return '<div class="scroll-x"><table class="cross"><thead><tr><th></th>' + keys.map(k => '<th>' + teamChip(eid, k, false, stg) + '</th>').join('') + '</tr></thead><tbody>' +
      keys.map(a => '<tr class="' + (a === myKey ? 'mine' : '') + '"><th>' + teamChip(eid, a, false, stg) + '</th>' + keys.map(b => cell(a, b)).join('') + '</tr>').join('') +
      '</tbody></table></div><p class="muted">○勝ち ●負け △引き分け（行のチームから見た結果）</p>';
  }

  /** 試合の追加・修正：選んだ2チームの出場メンバーを、その部のチーム分けから入れる */
  function fillSides(d, eid, overwrite) {
    const ts = teamsOf(eid, d.stage, true);
    const h = ts.find(t => t.key === d.home), a = ts.find(t => t.key === d.away);
    if (!h && !a) return;
    if (overwrite) d.side = {};
    (h ? h.members : []).forEach(id => { d.side[id] = 'home'; });
    (a ? a.members : []).forEach(id => { d.side[id] = 'away'; });
  }
  /** トーナメントの試合の呼び名（手入力の呼び名があればそれ） */
  const roundLabel = m => m.label || roundName(m.round, maxRoundOf(sameStage(m).filter(x => x.type === 'tournament' && !x.label)));
  function roundName(r, max) {
    if (r === max) return '決勝';
    if (r === max - 1) return '準決勝';
    return r + '回戦';
  }

  function bracketHtml(eid, myKey, list) {
    const ms = list || matchesOf(eid);
    const max = maxRoundOf(ms);
    const stg = ms[0] && ms[0].stage;
    let html = '<div class="bracket">';
    for (let r = 1; r <= max; r++) {
      const col = ms.filter(m => m.round === r);
      html += '<div class="col"><div class="col-title">' + roundName(r, max) + '</div>' + col.map(m => {
        const w = winnerOf(m);
        const side = (key, sc, pk) => '<div class="side' + (w && w === key ? ' win' : '') + '"><span>' + teamChip(eid, key, false, stg) + '</span><span>' +
          (sc === null ? '' : sc) + (pk !== null && pk !== undefined && m.home_pk !== null ? ' <small>(' + pk + ')</small>' : '') + '</span></div>';
        const mine = myKey && (m.home === myKey || m.away === myKey);
        return '<div class="bmatch' + (mine ? ' mine' : '') + '">' + side(m.home, m.home_score, m.home_pk) + side(m.away, m.away_score, m.away_pk) +
          (m.youtube_url ? '<div class="foot">' + ytLink(m.youtube_url) + '</div>' : '') + '</div>';
      }).join('') + '</div>';
    }
    const final = ms.find(m => m.round === max);
    const champ = final && winnerOf(final);
    if (champ) html += '<div class="col"><div class="col-title">優勝</div><div class="bmatch"><div class="side win">👑 ' + teamChip(eid, champ, true, stg) + '</div></div></div>';
    return html + '</div>';
  }

  // ===================================================================
  //  画面：管理（管理者のみ）
  // ===================================================================
  function renderAdmin() {
    if (!D().me.isAdmin) return '<div class="card">管理者のみ利用できます。</div>';
    const tabs = [['event', '開催・試合'], ['money', 'お金'], ['members', 'メンバー'], ['settings', '設定']];
    let html = pendingTitlesCard() + '<div class="subtabs">' + tabs.map(t => '<button class="tab ' + (S.adminTab === t[0] ? 'active' : '') + '" onclick="App.adminTab(\'' + t[0] + '\')">' + t[1] + '</button>').join('') + '</div>';
    if (S.adminTab === 'event') html += adminEvent();
    if (S.adminTab === 'money') html += adminMoney();
    if (S.adminTab === 'members') html += adminMembers();
    if (S.adminTab === 'settings') html += adminSettings();
    return html;
  }

  /** 役職の承認待ち（どのタブにいても上に出す） */
  function pendingTitlesCard() {
    const list = D().members.filter(m => m.title_pending);
    if (!list.length) return '';
    const feeOf = title => { const t = D().titles.find(x => x.title === title); return t && t.fee !== null ? yen(t.fee) : '通常'; };
    return '<div class="card pending-card"><h3><i class="fa-regular fa-hourglass-half"></i>役職の承認待ち<span class="badge warn">' + list.length + '件</span></h3>' +
      list.map(m => '<div class="list-item"><div class="mc-name">' + avatarOf(m.id, { face: true, size: 32 }) + '<div>' + nameTag(m.id) +
        '<div class="muted">' + esc(m.title || 'なし') + ' → <b>' + esc(m.title_pending) + '</b>（参加費 ' + feeOf(m.title_pending) + '）</div></div></div>' +
        '<div class="row" style="flex:0 0 auto;flex-wrap:nowrap"><button class="btn sub sm" onclick="App.approveTitle(\'' + m.id + '\',false)">却下</button>' +
        '<button class="btn ok sm" onclick="App.approveTitle(\'' + m.id + '\',true)">承認</button></div></div>').join('') + '</div>';
  }

  // ----- 開催・試合 -----
  function adminEvent() {
    const evs = eventsDesc();
    if (!S.adminEventId || !eventOf(S.adminEventId)) S.adminEventId = (nextEvent() || {}).id || null;
    let html = '<div class="card"><h3><i class="fa-solid fa-plus"></i>開催日をつくる</h3>' +
      '<div class="row"><div><label class="lbl">日付</label><input id="ne-date" type="date"></div><div><label class="lbl">開始</label><input id="ne-time" type="time" value="19:00"></div></div>' +
      '<label class="lbl">場所</label><input id="ne-place" placeholder="例：リージョンプラザ上越">' +
      '<label class="lbl">参加費（空欄＝既定 ' + yen(D().settings.default_fee) + '）</label><input id="ne-fee" type="number" inputmode="numeric">' +
      '<div class="spacer"></div><button class="btn" onclick="App.createEvent()">作成して出欠受付を始める</button>' +
      '<p class="muted">過去の日付を選ぶと「終了」の開催日として作られ、あとから参加者・チーム・試合の記録を入力できます。</p></div>';
    if (!evs.length) return html;

    const ev = eventOf(S.adminEventId);
    html += '<div class="card"><select onchange="App.adminEvent(this.value)">' +
      evs.map(e => '<option value="' + e.id + '"' + (e.id === ev.id ? ' selected' : '') + '>' + fmtDate(e.date, true) + ' ' + (STATUS_LABEL[e.status] || '') + '</option>').join('') + '</select></div>';

    // 開催日の編集
    html += '<div class="card"><h3><i class="fa-regular fa-pen-to-square"></i>開催日の情報</h3>' +
      '<div class="row"><div><label class="lbl">日付</label><input id="ee-date" type="date" value="' + esc(ev.date) + '"></div><div><label class="lbl">開始</label><input id="ee-time" type="time" value="' + esc(ev.start_time) + '"></div></div>' +
      '<label class="lbl">場所</label><input id="ee-place" value="' + esc(ev.place) + '">' +
      '<div class="row"><div><label class="lbl">参加費</label><input id="ee-fee" type="number" value="' + (ev.fee_default === null ? '' : ev.fee_default) + '"></div>' +
      '<div><label class="lbl">状態</label><select id="ee-status">' + ['open', 'closed', 'done'].map(s => '<option value="' + s + '"' + (ev.status === s ? ' selected' : '') + '>' + STATUS_LABEL[s] + '</option>').join('') + '</select></div></div>' +
      '<p class="muted" style="margin:4px 0 0">日付が過ぎると、自動で「終了」になります。当日に受付を締めたいときだけ「締切」にしてください。</p>' +
      '<label class="lbl">お知らせ（メンバーに表示）</label><input id="ee-note" value="' + esc(ev.note) + '">' +
      '<div class="spacer"></div><div class="row"><button class="btn" onclick="App.updateEvent(\'' + ev.id + '\')">保存</button>' +
      '<button class="btn danger" style="flex:0 0 auto;width:auto" onclick="App.deleteEvent(\'' + ev.id + '\')"><i class="fa-solid fa-trash"></i></button></div></div>';

    // 出欠と集金
    const att = D().attendance.filter(a => a.event_id === ev.id);
    const yes = att.filter(a => a.status === 'yes');
    const total = yes.reduce((s, a) => s + a.fee, 0), got = yes.filter(a => a.paid).reduce((s, a) => s + a.fee, 0);
    const members = D().members.filter(m => m.active).slice().sort((a, b) => {
      const ya = att.find(x => x.member_id === a.id && x.status === 'yes') ? 0 : 1;
      const yb = att.find(x => x.member_id === b.id && x.status === 'yes') ? 0 : 1;
      return ya - yb || a.name.localeCompare(b.name, 'ja');
    });
    html += '<div class="card"><h3><i class="fa-regular fa-hand"></i>出欠・集金</h3><div class="row" style="margin-bottom:6px"><div>参加 <b>' + yes.length + '</b>人</div><div>集金 <b>' + yen(got) + '</b> / ' + yen(total) + '</div></div>' +
      '<details><summary class="muted clickable">メンバー全員を表示（当日参加の追加など）</summary>' +
      members.map(m => attRow(ev, m, att.find(a => a.member_id === m.id))).join('') + '</details>' +
      yes.map(a => attRow(ev, memberOf(a.member_id) || { id: a.member_id, name: '?' }, a)).join('') + '</div>';

    // その日の流れ（① チーム分け → ② 形式を選ぶ → ③ 試合結果入力）と、試合履歴
    html += adminFlow(ev, yes) + dayHistoryCard(ev);
    return html;
  }

  /**
   * チームを手で決める（過去の記録の入力や、細かい調整に）。
   * 参加者ごとに A〜H を選ぶと、その場でチームが変わる（チームがまだ無くても使える）
   */
  function manualTeamsBox(ev, yes) {
    if (!yes.length) return '';
    const cur = teamsOf(ev.id, ev.stage, true);
    const n = Math.max(2, cur.length);
    const keys = Logic.TEAM_KEYS.slice(0, Math.min(8, n + 1)); // 今あるチーム＋1つ（新しいチームを作れるように）
    return '<details' + (cur.length ? '' : ' open') + '><summary class="muted clickable">チームを手で決める（過去の記録の入力など）</summary>' +
      '<div class="manual-teams">' + yes.map(a => {
        const t = cur.find(x => x.members.includes(a.member_id));
        return '<div class="list-item">' + nameTag(a.member_id) + '<select style="width:110px" onchange="App.assignTeam(\'' + ev.id + '\',\'' + a.member_id + '\',this.value)">' +
          '<option value="">未所属</option>' + keys.map(k => '<option value="' + k + '"' + (t && t.key === k ? ' selected' : '') + '>' + k + 'チーム</option>').join('') + '</select></div>';
      }).join('') + '</div></details>';
  }

  /** 同じ日付の「チーム分け実績（アプリ導入前の記録）」があれば、ワンタップで取り込む */
  function historyImportBox(ev) {
    const rows = D().history.filter(h => String(h.date).slice(0, 10) === ev.date);
    if (!rows.length) return '';
    const sessions = Array.from(new Set(rows.map(h => String(h.session)))).sort();
    return '<div class="tip-box"><i class="fa-solid fa-clock-rotate-left"></i> この日の<b>チーム分け実績</b>があります（' + sessions.length + '回分）。' +
      sessions.map((s, i) => '<button class="btn sub sm" onclick="App.importHistory(\'' + ev.id + '\',\'' + s + '\')">' + (sessions.length > 1 ? (i + 1) + '回目を' : '') + 'チームとして取り込む</button>').join('') + '</div>';
  }

  /** チーム数のチェック（参加者よりチームが多いとチーム分けできない） */
  function teamCountError(people, n) {
    if (!(n >= 2 && n <= 8)) return 'チーム数は2〜8にしてください';
    if (people < n) return '参加者（' + people + '人）がチーム数（' + n + '）より少ないため、チーム分けできません';
    return '';
  }

  const isPublished = ev => !!ev.published_at;
  const publishBadge = ev => isPublished(ev) ? '<span class="badge ok">配信済み</span>' : '<span class="badge warn">下書き</span>';

  function attRow(ev, m, a) {
    const yes = a && a.status === 'yes';
    return '<div class="att-row"><div>' + nameTag(m.id) + (m.title ? '<span class="badge">' + esc(m.title) + '</span>' : '') +
      (yes && a.fee_note === 'first' ? '<span class="badge first">初参加</span>' : '') +
      (yes && a.fee_note === 'referrer' ? '<span class="badge first">紹介者</span>' : '') +
      (m.referrer_id && yes && a.fee_note === 'first' ? '<span class="muted" style="font-size:11px">（紹介：' + esc(nameOf(m.referrer_id)) + '）</span>' : '') + (m.hasAccount === false ? '<span class="badge gray">未登録</span>' : '') + '</div>' +
      '<button class="toggle ' + (yes ? 'on' : '') + '" onclick="App.setAttendance(\'' + ev.id + '\',\'' + m.id + '\',' + (yes ? "'no'" : "'yes'") + ')">' + (yes ? '参加' : a ? '不参加' : '未回答') + '</button>' +
      (yes ? '<input type="number" inputmode="numeric" value="' + a.fee + '" onchange="App.setFee(\'' + a.id + '\',this.value)">' +
             '<button class="toggle ' + (a.paid ? 'paid' : '') + '" onclick="App.setPaid(\'' + a.id + '\',' + !a.paid + ')">' + (a.paid ? '支払済' : '未払い') + '</button>'
           : '<span></span><span></span>') + '</div>';
  }

  /** 試合を1つずつ手で追加する（過去の記録の入力や、予定外の試合に） */
  function addMatchBox(ev) {
    const ts = teamsOf(ev.id, ev.stage, true);
    if (ts.length < 2) return '';
    const opts = sel => ts.map((t, i) => '<option value="' + t.key + '"' + (i === sel ? ' selected' : '') + '>' + t.key + 'チーム</option>').join('');
    return '<details class="add-match"' + (ev.format ? '' : ' open') + '><summary class="muted clickable"><i class="fa-solid fa-plus"></i> 試合を手で追加する（過去の記録など）</summary>' +
      '<div class="line"><select id="am-home">' + opts(0) + '</select><input class="score-in" type="number" inputmode="numeric" min="0" id="am-hs" placeholder="-">' +
      '<span>-</span><input class="score-in" type="number" inputmode="numeric" min="0" id="am-as" placeholder="-"><select id="am-away">' + opts(1) + '</select></div>' +
      '<div class="spacer"></div><button class="btn sub" onclick="App.addMatch(\'' + ev.id + '\')">この試合を追加</button></div></details>';
  }

  // ===================================================================
  //  管理：その日の流れ
  //   ① チーム分け → 「OK！このチームで決定」（配信＋チーム固定）
  //   ② 試合の形式を選ぶ（リーグ戦／トーナメント）
  //   ③ 試合結果入力（1試合ずつ大きく表示）→「終えて再度チーム分け」か「同じチームで次の形式へ」
  // ===================================================================
  const phaseOf = ev => !(ev.teams_fixed || ev.format) ? 'teams' : (!ev.format ? 'format' : 'results');

  function adminFlow(ev, yes) {
    const phase = phaseOf(ev);
    const steps = [['teams', 'チーム分け'], ['format', '形式を選ぶ'], ['results', '試合結果入力']];
    const idx = steps.findIndex(s => s[0] === phase);
    let h = '<div class="flow-steps">' + steps.map((s, i) => '<div class="fs' + (i === idx ? ' now' : i < idx ? ' done' : '') + '"><b>' + (i < idx ? '✓' : i + 1) + '</b>' + s[1] + '</div>').join('<span class="fs-line"></span>') + '</div>';
    if (ev.stage > 1) h += '<div class="stage-note">第' + ev.stage + '部</div>';
    if (phase === 'teams') h += teamsStep(ev, yes);
    if (phase === 'format') h += formatStep(ev);
    if (phase === 'results') h += resultsStep(ev);
    return h;
  }

  /** ① チーム分け */
  function teamsStep(ev, yes) {
    const ts = teamsOf(ev.id, ev.stage, true);
    const past = ev.date < todayStr();
    const unassigned = yes.filter(a => !ts.some(t => t.members.includes(a.member_id))).length;
    let h = '<div class="card"><h3><i class="fa-solid fa-shirt"></i>' + (ev.stage > 1 ? '第' + ev.stage + '部の' : '') + 'チーム分け' + (ts.length ? '<span class="badge warn">下書き</span>' : '') + '</h3>' +
      '<div class="row"><div>チーム数</div><input id="team-count" type="number" min="2" max="8" value="' + (ts.length || 3) + '" style="flex:0 0 70px" oninput="App.checkTeamCount(' + yes.length + ')">' +
      '<button class="btn" id="team-btn" onclick="App.makeTeams(\'' + ev.id + '\')"' + (teamCountError(yes.length, ts.length || 3) ? ' disabled' : '') + '>' + (ts.length ? 'やり直す' : 'チーム分け実行') + '</button></div>' +
      '<div id="tc-err" class="err-text">' + teamCountError(yes.length, ts.length || 3) + '</div>' +
      '<p class="muted">男女の人数 → その日まだ同じチームになっていない組み合わせ → 熟練度 → 年齢 の順にバランスを取ります。やり直すたびに違う組み合わせになります。</p>' +
      historyImportBox(ev) + manualTeamsBox(ev, yes);
    if (ts.length) {
      h += teamsGrid(ev.id, null, ev.stage) +
        (unassigned ? '<div class="err-text">チームに入っていない参加者が ' + unassigned + '人 います</div>' : '') +
        '<div class="spacer"></div><button class="btn ok big-btn" onclick="App.fixTeams(\'' + ev.id + '\')"' + (ts.length < 2 ? ' disabled' : '') + '>' +
        '<i class="fa-solid fa-check"></i> OK！このチームで決定' + (past ? '' : '（みんなに配信）') + '</button>' +
        '<p class="muted center">' + (past ? '決定すると、試合の形式を選ぶ画面に進みます。' : '決定すると、みんなのマイページにチームが表示され、通知が届きます。試合が終わるまでチームは固定されます。') + '</p>';
    }
    return h + '</div>';
  }

  /** ② 試合の形式を選ぶ */
  function formatStep(ev) {
    const played = matchesOf(ev.id).some(m => m.stage === ev.stage);
    return '<div class="card"><h3><i class="fa-solid fa-flag"></i>試合の形式を選ぶ</h3>' + teamsGrid(ev.id, null, ev.stage) +
      '<div class="format-pick">' +
      '<div class="fp"><div class="fp-t"><i class="fa-solid fa-table-cells"></i> リーグ戦</div><div class="muted">総当たりで順位を決めます</div>' +
      '<select id="mf-rounds"><option value="1">1周</option><option value="2">2周</option><option value="3">3周</option></select>' +
      '<button class="btn" onclick="App.makeMatches(\'' + ev.id + '\',\'league\')">リーグ戦で始める</button></div>' +
      '<div class="fp"><div class="fp-t"><i class="fa-solid fa-trophy"></i> トーナメント</div><div class="muted">勝ち抜き戦（組み合わせはくじ引き）</div>' +
      '<button class="btn" onclick="App.makeMatches(\'' + ev.id + '\',\'tournament\')">トーナメントで始める</button></div></div>' +
      (played ? '' : '<div class="center"><button class="linkish" onclick="App.backToTeams(\'' + ev.id + '\')"><i class="fa-solid fa-chevron-left"></i> チーム分けに戻る</button></div>') + '</div>';
  }

  /** ③ 試合結果入力：1試合に集中する画面。試合一覧はボタンを押したときだけ */
  function resultsStep(ev) {
    const ms = matchesOf(ev.id).filter(m => m.stage === ev.stage);
    const label = FORMAT_LABEL[ev.format];
    const m = focusMatchOf(ev, ms);
    const anyPlayed = ms.some(x => x.status || x.home_score !== null || x.away_score !== null);
    let h = '<div class="card focus-card">';
    if (m) {
      const i = ms.indexOf(m);
      h += '<div class="fc-nav"><button class="icon-btn" onclick="App.focusMatch(\'' + ev.id + '\',\'' + (ms[i - 1] || {}).id + '\')"' + (i > 0 ? '' : ' disabled') + ' aria-label="前の試合"><i class="fa-solid fa-chevron-left"></i></button>' +
        '<div class="fc-title">' + matchLabel(m) + matchStatusBadge(m) + '</div>' +
        '<button class="icon-btn" onclick="App.focusMatch(\'' + ev.id + '\',\'' + (ms[i + 1] || {}).id + '\')"' + (i < ms.length - 1 ? '' : ' disabled') + ' aria-label="次の試合"><i class="fa-solid fa-chevron-right"></i></button></div>' +
        scoreboard(m, true) + matchControls(m);
    } else {
      h += '<p class="muted center">試合がありません。</p>';
    }
    h += '<details class="fc-list"><summary class="clickable"><i class="fa-solid fa-list"></i> 試合一覧（' + ms.length + '試合）</summary>' +
      ms.map((x, k) => '<button class="fc-row' + (m && x.id === m.id ? ' now' : '') + '" onclick="App.focusMatch(\'' + ev.id + '\',\'' + x.id + '\')">' +
        '<span class="muted">第' + (k + 1) + '試合' + (x.type === 'tournament' ? '・' + roundLabel(x) : '') + '</span>' +
        '<span>' + teamChip(ev.id, x.home, false, x.stage) + ' <b>' + scoreText(x) + '</b> ' + teamChip(ev.id, x.away, false, x.stage) + '</span>' + matchStatusBadge(x) + '</button>').join('') +
      '</details>' +
      '<div class="spacer"></div>' +
      '<button class="btn sub" onclick="App.endStage(\'' + ev.id + '\',\'redivide\')"><i class="fa-solid fa-shuffle"></i> ' + label + 'を終えて、再度チーム分けする</button>' +
      '<div class="center"><button class="linkish" onclick="App.endStage(\'' + ev.id + '\',\'same\')">チームはそのままで、次の試合形式を選ぶ</button>' +
      (anyPlayed ? '' : '<br><button class="linkish" onclick="App.remakeMatches(\'' + ev.id + '\')">同じ' + label + 'で組み合わせを作り直す</button>') + '</div>';
    return h + '</div>';
  }

  /** いま入力する試合：選んだ試合 → 試合中 → まだ終わっていない最初の試合 → 最後の試合 */
  function focusMatchOf(ev, ms) {
    const sel = S.focus[ev.id] && ms.find(x => x.id === S.focus[ev.id]);
    return sel || ms.find(x => x.status === 'live') || ms.find(x => x.status !== 'done' && x.home && x.away) || ms[ms.length - 1] || null;
  }

  /** 「リーグ戦・第2試合」「トーナメント・決勝」など */
  function matchLabel(m, withStage) {
    const st = sameStage(m);
    const multi = withStage && stagesOf(m.event_id).length > 1;
    return (multi ? '第' + m.stage + '部 ' : '') + FORMAT_LABEL[m.type] + '・' +
      (m.type === 'tournament' ? roundLabel(m) : '第' + (st.indexOf(m) + 1) + '試合');
  }
  const matchStatusBadge = m => m.status === 'live' ? '<span class="badge live">試合中</span>' : m.status === 'done' ? '<span class="badge gray">試合終了</span>' : '';

  /**
   * スコアボード（Googleの試合結果のような見た目）
   *  editable=true のときは、チームをタップすると得点者を選べる
   */
  function scoreboard(m, editable) {
    const side = sideKey => {
      const key = m[sideKey];
      const t = sideOf(m, sideKey);
      const inner = '<span class="sb-badge" style="--bib:' + bibCss(t.bib) + '">' + esc(key || '?') + '</span>' +
        '<span class="sb-name">' + (key ? esc(key) + 'チーム' : '未定') + '</span><span class="sb-bib">' + esc(t.bib || '') + '</span>';
      return editable && key && m.home && m.away
        ? '<button class="sb-team tap" onclick="App.pickScorer(\'' + m.id + '\',\'' + sideKey + '\')">' + inner + '<span class="sb-tap"><i class="fa-solid fa-plus"></i> 得点</span></button>'
        : '<div class="sb-team">' + inner + '</div>';
    };
    const v = x => x === null || x === undefined ? (m.status || editable ? 0 : '-') : x;
    const pk = m.home_pk !== null && m.away_pk !== null ? '<div class="sb-pk">PK ' + m.home_pk + ' - ' + m.away_pk + '</div>' : '';
    let h = '<div class="sb">' + side('home') + '<div class="sb-score">' + v(m.home_score) + '<span>-</span>' + v(m.away_score) + pk + '</div>' + side('away') + '</div>';
    if (editable && S.pick && S.pick.mid === m.id) h += scorerPicker(m);
    h += scorersList(m, editable);
    if (editable && m.type === 'tournament' && m.home_score !== null && m.home_score === m.away_score) {
      const vv = x => x === null ? '' : x;
      h += '<div class="line muted pk-line">同点なのでPK：' + teamChip(m.event_id, m.home, false, m.stage) +
        '<input class="pk-in" type="number" inputmode="numeric" id="hp-' + m.id + '" value="' + vv(m.home_pk) + '" onchange="App.savePk(\'' + m.id + '\')">-' +
        '<input class="pk-in" type="number" inputmode="numeric" id="ap-' + m.id + '" value="' + vv(m.away_pk) + '" onchange="App.savePk(\'' + m.id + '\')">' + teamChip(m.event_id, m.away, false, m.stage) + '</div>';
    }
    return h;
  }

  /** 得点者を選ぶ：タップしたチームのメンバーが並ぶ */
  function scorerPicker(m) {
    const key = m[S.pick.side];
    const t = sideOf(m, S.pick.side);
    return '<div class="picker"><div class="pk-title">' + esc(key) + 'チームの得点者は？</div><div class="pk-grid">' +
      t.members.map(id => '<button onclick="App.addGoalFor(\'' + m.id + '\',\'' + S.pick.side + '\',\'' + id + '\')">' + nameTag(id) + '</button>').join('') +
      '<button class="pk-none" onclick="App.addGoalFor(\'' + m.id + '\',\'' + S.pick.side + '\',\'\')">得点者なし（オウンゴール等）</button></div>' +
      '<button class="linkish" onclick="App.pickScorer(null)">やめる</button></div>';
  }

  /** 得点者の一覧（左：ホーム、右：アウェイ）。編集できるときは名前をタップで1点取り消し */
  function scorersList(m, editable) {
    const goals = goalsOfMatch(m.id);
    if (!goals.length) return '';
    const col = key => {
      const cnt = [], idx = {};
      goals.filter(g => g.team_key === key).forEach(g => {
        const k = g.member_id || '';
        if (idx[k] === undefined) { idx[k] = cnt.length; cnt.push({ id: k, n: 0, last: g.id }); }
        cnt[idx[k]].n++; cnt[idx[k]].last = g.id;
      });
      return cnt.map(c => {
        const nm = (c.id ? nameTag(c.id) : '<span class="muted">得点者なし</span>') + (c.n > 1 ? ' <small>×' + c.n + '</small>' : '');
        return editable ? '<button class="gl-name" onclick="App.removeGoal(\'' + m.id + '\',\'' + c.last + '\')">' + nm + '</button>' : '<div class="gl-name">' + nm + '</div>';
      }).join('');
    };
    return '<div class="goal-list"><div class="gl-col left">' + col(m.home) + '</div><div class="gl-ball">⚽</div><div class="gl-col right">' + col(m.away) + '</div></div>' +
      (editable ? '<p class="muted center" style="font-size:11px;margin:2px 0 0">得点者の名前をタップすると1点取り消せます</p>' : '');
  }

  /** 試合の開始・終了ボタン */
  function matchControls(m) {
    if (!m.home || !m.away) return '<p class="muted center">対戦チームが決まるまでお待ちください</p>';
    if (m.status === 'live') return '<button class="btn ok big-btn" onclick="App.matchStatus(\'' + m.id + '\',\'done\')"><i class="fa-solid fa-flag-checkered"></i> 試合終了</button>';
    if (m.status === 'done') return '<div class="center"><button class="linkish" onclick="App.matchStatus(\'' + m.id + '\',\'live\')">試合を再開する</button></div>';
    return '<button class="btn big-btn" onclick="App.matchStatus(\'' + m.id + '\',\'live\')"><i class="fa-solid fa-play"></i> 試合開始</button>' +
      '<p class="muted center" style="font-size:12px">開始すると、みんなのマイページに「試合中」と表示されます（チームをタップして得点を入れても自動で開始します）</p>';
  }

  // ===================================================================
  //  その日の試合履歴と、試合の詳細
  // ===================================================================
  function dayHistoryCard(ev) {
    const ms = matchesOf(ev.id).filter(m => m.status || m.home_score !== null || m.away_score !== null);
    const admin = D().me.isAdmin;
    if (!ms.length && !admin) return '';
    return '<div class="card"><h3><i class="fa-solid fa-clock-rotate-left"></i>' + fmtDate(ev.date) + ' の試合履歴</h3>' +
      (ms.length ? ms.slice().reverse().map(m => historyRow(m)).join('') + '<p class="muted" style="font-size:12px">タップすると詳しく見られます' + (admin ? '（修正・削除もここから）' : '') + '</p>'
        : '<p class="muted">まだ試合の記録はありません。</p>') +
      (admin ? '<button class="btn sub" onclick="App.newMatch(\'' + ev.id + '\')"><i class="fa-solid fa-plus"></i> 試合を追加する</button>' : '') + '</div>';
  }
  function historyRow(m) {
    return '<button class="hist-row" onclick="App.openMatch(\'' + m.id + '\')"><span class="hr-label">' + matchLabel(m, true) + '</span>' +
      '<span class="hr-main">' + teamChip(m.event_id, m.home, false, m.stage) + '<b>' + scoreText(m) + '</b>' + teamChip(m.event_id, m.away, false, m.stage) + '</span>' +
      (m.status === 'live' ? '<span class="badge live">試合中</span>' : '<i class="fa-solid fa-chevron-right muted"></i>') + '</button>';
  }

  // ===================================================================
  //  試合履歴の追加・修正（管理者）。出場メンバーはその日の参加者から手で選ぶ
  // ===================================================================
  const ROUND_LABELS = ['決勝', '3位決定戦', '準決勝', '準々決勝', '1回戦', '2回戦', '3回戦'];
  function matchEditor() {
    const e = S.matchEdit, d = e.d, ev = eventOf(e.eid);
    if (!ev) { S.matchEdit = null; return ''; }
    const keys = Logic.TEAM_KEYS;
    const keyOpts = cur => keys.map(k => '<option' + (k === cur ? ' selected' : '') + '>' + k + '</option>').join('');
    const stages = Math.max(ev.stage || 1, ...matchesOf(ev.id).map(m => m.stage));
    // 候補：その日の参加者＋すでに出場メンバーに入っている人
    const ids = attendeesOf(ev.id).map(a => a.member_id);
    Object.keys(d.side).forEach(id => { if (!ids.includes(id)) ids.push(id); });
    const cnt = side => Object.values(d.side).filter(x => x === side).length;
    const num = x => x === null || x === undefined ? '' : x;
    const seg = (id, side, label) => '<button class="' + (d.side[id] === side || (!d.side[id] && !side) ? 'on' : '') + '" onclick="App.meSide(\'' + id + '\',\'' + side + '\')">' + label + '</button>';
    return '<div class="modal-bg" onclick="if(event.target===this)App.closeMatchEdit()"><div class="modal me-modal">' +
      '<div class="md-head"><div><div class="muted">' + fmtDate(ev.date, true) + '</div><div class="md-title">' + (d.isNew ? '試合を追加' : '試合を修正') + '</div></div>' +
      '<button class="icon-btn" onclick="App.closeMatchEdit()" aria-label="閉じる"><i class="fa-solid fa-xmark"></i></button></div>' +
      '<div class="me-grid">' +
      (stages > 1 ? '<label class="lbl">部</label><select onchange="App.meSet(\'stage\',this.value)">' + Array.from({ length: stages }, (_, i) => '<option value="' + (i + 1) + '"' + (d.stage === i + 1 ? ' selected' : '') + '>第' + (i + 1) + '部</option>').join('') + '</select>' : '') +
      '<label class="lbl">形式</label><div class="me-seg">' +
        ['league', 'tournament'].map(t => '<button class="' + (d.type === t ? 'on' : '') + '" onclick="App.meSet(\'type\',\'' + t + '\',true)">' + FORMAT_LABEL[t] + '</button>').join('') + '</div>' +
      (d.type === 'tournament' ? '<label class="lbl">何回戦</label><select onchange="App.meSet(\'label\',this.value)">' +
        ROUND_LABELS.map(l => '<option' + (d.label === l ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' : '') +
      '</div>' +
      '<label class="lbl">対戦とスコア</label>' +
      '<div class="me-score"><select onchange="App.meSet(\'home\',this.value,true)">' + keyOpts(d.home) + '</select>' +
        '<input class="score-in" type="number" inputmode="numeric" min="0" value="' + num(d.home_score) + '" onchange="App.meSet(\'home_score\',this.value)" placeholder="-">' +
        '<span>-</span><input class="score-in" type="number" inputmode="numeric" min="0" value="' + num(d.away_score) + '" onchange="App.meSet(\'away_score\',this.value)" placeholder="-">' +
        '<select onchange="App.meSet(\'away\',this.value,true)">' + keyOpts(d.away) + '</select></div>' +
      (d.type === 'tournament' ? '<div class="me-score pk"><span class="muted">PK（同点のとき）</span><input class="pk-in" type="number" inputmode="numeric" value="' + num(d.home_pk) + '" onchange="App.meSet(\'home_pk\',this.value)">' +
        '<span>-</span><input class="pk-in" type="number" inputmode="numeric" value="' + num(d.away_pk) + '" onchange="App.meSet(\'away_pk\',this.value)"></div>' : '') +
      '<div class="me-mhead"><label class="lbl">出場メンバー</label><span class="muted">' + esc(d.home) + '：' + cnt('home') + '人 / ' + esc(d.away) + '：' + cnt('away') + '人</span></div>' +
      (teamsOf(ev.id, d.stage, true).length ? '<button class="linkish" style="margin:0 0 6px" onclick="App.meFillTeams()">第' + d.stage + '部のチーム分けのメンバーを入れる</button>' : '') +
      '<div class="me-members">' + (ids.length ? ids.map(id => '<div class="me-row"><span class="me-name">' + nameTag(id) + '</span><span class="me-seg sm">' +
        seg(id, 'home', esc(d.home)) + seg(id, '', '出ない') + seg(id, 'away', esc(d.away)) + '</span></div>').join('') :
        '<p class="muted">この日の参加者がいません。先に出欠で「参加」にしてください。</p>') + '</div>' +
      '<p class="muted" style="font-size:12px">得点者は保存したあと、試合の詳細でチーム名をタップして入力できます。</p>' +
      '<button class="btn" onclick="App.saveMatchEdit()">保存する</button>' +
      (d.isNew ? '' : '<div class="center"><button class="linkish danger-link" onclick="App.deleteMatch(\'' + d.id + '\')"><i class="fa-regular fa-trash-can"></i> この試合を削除</button></div>') +
      '</div></div>';
  }

  /** 試合の詳細（画面の上に重ねて出す） */
  function matchDetail() {
    const m = D().matches.find(x => x.id === S.matchDetail);
    if (!m) { S.matchDetail = null; return ''; }
    const ev = eventOf(m.event_id);
    const admin = D().me.isAdmin;
    const team = key => sideOf(m, key === m.home ? 'home' : 'away');
    const members = key => '<div class="md-team" style="--bib:' + bibCss(team(key).bib) + '"><div class="md-th">' + esc(key || '?') + 'チーム <span class="muted">' + esc(team(key).bib) + '</span></div>' +
      team(key).members.map(id => '<div>' + nameTag(id) + '</div>').join('') + '</div>';
    const st = sameStage(m);
    const isFinal = m.type === 'tournament' && roundLabel(m) === '決勝';
    return '<div class="modal-bg" onclick="if(event.target===this)App.openMatch(null)"><div class="modal">' +
      '<div class="md-head"><div><div class="muted">' + fmtDate(ev.date, true) + (stagesOf(ev.id).length > 1 ? '・第' + m.stage + '部' : '') + '</div>' +
      '<div class="md-title">' + (isFinal ? '🏆 ' : '') + FORMAT_LABEL[m.type] + '　' + (m.type === 'tournament' ? roundLabel(m) : '第' + (st.indexOf(m) + 1) + '試合') + matchStatusBadge(m) + '</div></div>' +
      '<button class="icon-btn" onclick="App.openMatch(null)" aria-label="閉じる"><i class="fa-solid fa-xmark"></i></button></div>' +
      scoreboard(m, admin) +
      (admin && m.home && m.away ? '<details class="md-edit"><summary class="muted clickable">スコアを直接直す</summary><div class="line">' +
        '<input class="score-in" type="number" inputmode="numeric" min="0" id="hs-' + m.id + '" value="' + (m.home_score === null ? '' : m.home_score) + '">' +
        '<span>-</span><input class="score-in" type="number" inputmode="numeric" min="0" id="as-' + m.id + '" value="' + (m.away_score === null ? '' : m.away_score) + '">' +
        '<button class="btn sub sm" style="width:auto" onclick="App.saveScore(\'' + m.id + '\')">保存</button></div></details>' : '') +
      '<div class="md-teams">' + members(m.home) + members(m.away) + '</div>' +
      (m.youtube_url ? '<a class="btn sub" href="' + esc(m.youtube_url) + '" target="_blank" rel="noopener"><i class="fa-brands fa-youtube" style="color:#f00"></i> 試合の動画を見る</a>' : '') +
      (admin ? '<button class="btn sub" onclick="App.editMatch(\'' + m.id + '\')"><i class="fa-solid fa-pen"></i> 試合を修正（チーム・スコア・出場メンバー）</button>' +
        '<div class="md-yt"><i class="fa-brands fa-youtube" style="color:#f00"></i><input id="yt-' + m.id + '" placeholder="YouTubeのURL（部活のあとで設定）" value="' + esc(m.youtube_url) + '" onchange="App.setYoutube(\'' + m.id + '\')"></div>' +
        '<div class="center"><button class="linkish danger-link" onclick="App.deleteMatch(\'' + m.id + '\')"><i class="fa-regular fa-trash-can"></i> この試合を削除</button></div>' : '') +
      '</div></div>';
  }

  // ----- お金 -----
  function adminMoney() {
    const d = D();
    const t = todayStr();
    const rows = {}; // 月ごとの集計
    const month = s => s.slice(0, 7);
    const add = (mo, k, v) => { rows[mo] = rows[mo] || { fee: 0, inc: 0, out: 0 }; rows[mo][k] += v; };
    d.attendance.filter(a => a.status === 'yes' && a.paid).forEach(a => { const ev = eventOf(a.event_id); if (ev) add(month(ev.date), 'fee', a.fee); });
    d.ledger.forEach(l => add(month(l.date), l.kind === 'in' ? 'inc' : 'out', l.amount));
    const months = Object.keys(rows).sort().reverse();
    const sum = k => months.reduce((s, mo) => s + rows[mo][k], 0);
    const balance = d.settings.opening_balance + sum('fee') + sum('inc') - sum('out');

    const unpaid = d.attendance.filter(a => a.status === 'yes' && !a.paid && (eventOf(a.event_id) || {}).date <= t)
      .sort((a, b) => eventOf(b.event_id).date.localeCompare(eventOf(a.event_id).date));

    let html = '<div class="card"><h3><i class="fa-solid fa-wallet"></i>現在の残高</h3><div class="money-big' + (balance < 0 ? ' minus' : '') + '">' + yen(balance) + '</div>' +
      '<p class="muted center">繰越 ' + yen(d.settings.opening_balance) + ' ＋ 参加費 ' + yen(sum('fee')) + ' ＋ その他収入 ' + yen(sum('inc')) + ' − 支出 ' + yen(sum('out')) + '</p></div>';

    html += '<div class="card"><h3><i class="fa-solid fa-circle-exclamation"></i>未払い（' + unpaid.length + '件 / ' + yen(unpaid.reduce((s, a) => s + a.fee, 0)) + '）</h3>' +
      (unpaid.length ? unpaid.map(a => '<div class="list-item"><div><span class="muted">' + fmtDate(eventOf(a.event_id).date) + '</span> ' + nameTag(a.member_id) + ' ' + yen(a.fee) + '</div>' +
        '<button class="btn sm" onclick="App.setPaid(\'' + a.id + '\',true)">受け取った</button></div>').join('') : '<p class="muted">ありません 🎉</p>') + '</div>';

    html += '<div class="card"><h3><i class="fa-regular fa-calendar-days"></i>月別収支</h3><div class="scroll-x"><table><thead><tr><th>月</th><th>参加費</th><th>他収入</th><th>支出</th><th>収支</th></tr></thead><tbody>' +
      months.map(mo => { const r = rows[mo], net = r.fee + r.inc - r.out; return '<tr><td>' + mo.replace('-', '/') + '</td><td>' + yen(r.fee) + '</td><td>' + yen(r.inc) + '</td><td>' + yen(r.out) + '</td><td class="' + (net < 0 ? 'minus' : '') + '"><b>' + yen(net) + '</b></td></tr>'; }).join('') +
      '</tbody></table></div></div>';

    html += '<div class="card"><h3><i class="fa-solid fa-pen"></i>支出・その他収入を記録</h3>' +
      '<div class="row"><div><label class="lbl">日付</label><input id="lg-date" type="date" value="' + t + '"></div><div><label class="lbl">種類</label><select id="lg-kind"><option value="out">支出</option><option value="in">収入</option></select></div></div>' +
      '<div class="row"><div><label class="lbl">項目</label><input id="lg-cat" list="lg-cats" placeholder="コート代"><datalist id="lg-cats"><option>コート代</option><option>ボール・備品</option><option>ビブス</option><option>懇親会</option><option>寄付</option></datalist></div>' +
      '<div><label class="lbl">金額</label><input id="lg-amount" type="number" inputmode="numeric"></div></div>' +
      '<label class="lbl">メモ</label><input id="lg-note">' +
      '<div class="spacer"></div><button class="btn" onclick="App.saveLedger()">記録する</button>' +
      '<h4>記録一覧</h4>' + d.ledger.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 100).map(l =>
        '<div class="list-item"><div><span class="muted">' + fmtDate(l.date, true) + '</span> ' + esc(l.category) + (l.note ? ' <span class="muted">' + esc(l.note) + '</span>' : '') + '</div>' +
        '<div><b class="' + (l.kind === 'out' ? 'minus' : '') + '">' + (l.kind === 'out' ? '−' : '+') + yen(l.amount) + '</b> <button class="btn sub sm" onclick="App.deleteLedger(\'' + l.id + '\')"><i class="fa-solid fa-xmark"></i></button></div></div>').join('') +
      '</div>';
    return html;
  }

  // ----- メンバー -----
  /**
   * 管理画面での初参加の状態：
   *  'first' … 参加履歴もチーム分け実績も無く、次の参加が0円になる人
   *  'off'   … 管理者または本人が初参加扱いを外した人（まだ履歴が無い人だけ表示）
   *  ''      … 履歴があるので関係なし
   */
  function firstStatus(m) {
    const d = D(), t = todayStr();
    const hasPast = d.attendance.some(a => a.member_id === m.id && a.status === 'yes' && (eventOf(a.event_id) || {}).date < t) ||
      d.history.some(h => h.member_id === m.id);
    if (hasPast) return '';
    return m.not_first ? 'off' : 'first';
  }

  function adminMembers() {
    const d = D(), me = d.me, isOwner = me.role === 'owner';
    const list = d.members.slice().sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name, 'ja'));
    const titleOpts = cur => '<option value="">（なし）</option>' + d.titles.map(t => '<option' + (t.title === cur ? ' selected' : '') + '>' + esc(t.title) + '</option>').join('') +
      (cur && !d.titles.find(t => t.title === cur) ? '<option selected>' + esc(cur) + '</option>' : '');
    let html = '<div class="card"><h3><i class="fa-solid fa-plus"></i>メンバーを登録</h3><p class="muted">まだ登録していない人を、名前だけで登録します。本人は<b>この名前＋パスワード空欄</b>でログインでき、ログイン後に自分でパスワードを決められます。</p>' +
      '<div class="row"><input id="am-name" placeholder="名前"><select id="am-gender" style="flex:0 0 70px"><option>男</option><option>女</option></select>' +
      '<select id="am-level" style="flex:0 0 90px">' + LEVELS.map(l => '<option value="' + l[0] + '"' + (l[0] === 3 ? ' selected' : '') + '>★' + l[0] + '</option>').join('') + '</select></div>' +
      '<div class="spacer"></div><button class="btn" onclick="App.addMember()">追加</button></div>';

    html += '<div class="card"><h3><i class="fa-solid fa-users"></i>メンバー（' + list.filter(m => m.active).length + '人）</h3><p class="muted">熟練度（★）と年齢は本人が登録したものです。チーム分けにだけ使い、管理画面以外には表示されません。</p>' +
      list.map(m => '<div class="member-card" style="' + (m.active ? '' : 'opacity:.5') + '">' +
        '<div class="row"><div class="mc-name"><button class="mc-av" onclick="App.editAvatar(\'' + m.id + '\')" title="キャラを編集">' + avatarOf(m.id, { face: true, size: 34 }) + '</button>' + nameTag(m.id) +
        (m.role === 'owner' ? '<span class="badge owner">オーナー</span>' : m.role === 'admin' ? '<span class="badge admin">管理者</span>' : '') +
        (!m.hasAccount ? '<span class="badge gray">パスワードなし</span>' : '') +
        (m.email ? '<span class="badge gray"><i class="fa-regular fa-envelope"></i> ' + esc(m.email) + '</span>' : '') +
        (m.birth_year ? '<span class="badge gray">' + (THIS_YEAR - m.birth_year) + '歳</span>' : '') +
        (m.title_pending ? '<span class="badge warn">「' + esc(m.title_pending) + '」承認待ち</span>' : '') + '</div>' +
        '<label style="flex:0 0 auto;font-size:12px"><input type="checkbox" style="width:auto"' + (m.active ? ' checked' : '') + ' onchange="App.updateMember(\'' + m.id + '\',{active:this.checked})"> 在籍</label></div>' +
        (firstStatus(m) ? '<div class="first-line"><span class="badge first">' + (firstStatus(m) === 'first' ? '初参加（0円）対象' : '初参加扱いを外し済み') + '</span>' +
          '<button class="linkish" style="margin:0" onclick="App.updateMember(\'' + m.id + '\',{not_first:' + (firstStatus(m) === 'first') + '})">' +
          (firstStatus(m) === 'first' ? '初参加を外す（昔参加したことがある人）' : '初参加に戻す') + '</button></div>' : '') +
        '<div class="grid">' +
        '<select onchange="App.updateMember(\'' + m.id + '\',{gender:this.value})">' + ['男', '女'].map(g => '<option' + (m.gender === g ? ' selected' : '') + '>' + g + '</option>').join('') + (m.gender ? '' : '<option selected value="">性別?</option>') + '</select>' +
        '<select onchange="App.updateMember(\'' + m.id + '\',{level:this.value})">' + LEVELS.map(l => '<option value="' + l[0] + '"' + (m.level === l[0] ? ' selected' : '') + '>熟練度★' + l[0] + '</option>').join('') + '</select>' +
        '<select onchange="App.updateMember(\'' + m.id + '\',{title:this.value})">' + titleOpts(m.title) + '</select></div>' +
        '<div class="ref-line"><span class="muted">紹介者</span><select onchange="App.updateMember(\'' + m.id + '\',{referrer_id:this.value})">' +
          '<option value="">（なし）</option>' + list.filter(x => x.id !== m.id).map(x => '<option value="' + x.id + '"' + (m.referrer_id === x.id ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select></div>' +
        '<div class="row" style="margin-top:6px;justify-content:flex-end">' +
        (isOwner ? '<button class="btn sub sm" style="flex:0 0 auto" onclick="App.memberRecord(\'' + m.id + '\')"><i class="fa-solid fa-clock-rotate-left"></i> 参加履歴</button>' : '') +
        '<button class="btn sub sm" style="flex:0 0 auto" onclick="App.renameMember(\'' + m.id + '\')">名前変更</button>' +
        '<button class="btn sub sm" style="flex:0 0 auto" onclick="App.editEmail(\'' + m.id + '\')">メール</button>' +
        (m.email && (m.role !== 'owner' || isOwner) ? '<button class="btn sub sm" style="flex:0 0 auto" onclick="App.sendResetMail(\'' + m.id + '\')">再設定メール</button>' : '') +
        (m.hasAccount && m.role !== 'owner' ? '<button class="btn sub sm" style="flex:0 0 auto" onclick="App.resetPassword(\'' + m.id + '\')">PWリセット</button>' : '') +
        (isOwner && m.role !== 'owner' && m.hasAccount ? '<button class="btn sub sm" style="flex:0 0 auto" onclick="App.setRole(\'' + m.id + '\',\'' + (m.role === 'admin' ? 'member' : 'admin') + '\')">' + (m.role === 'admin' ? '管理者を外す' : '管理者にする') + '</button>' : '') +
        (isOwner && m.role !== 'owner' && m.hasAccount ? '<button class="btn sub sm" style="flex:0 0 auto" onclick="App.transferOwner(\'' + m.id + '\')">オーナー譲渡</button>' : '') +
        '</div></div>').join('') + '</div>';

    const opts = list.map(m => '<option value="' + m.id + '">' + esc(m.name) + '</option>').join('');
    html += '<div class="card"><h3><i class="fa-solid fa-link"></i>重複メンバーの統合</h3><p class="muted">「新井田」と「新井田恵介」のように同じ人が2人いる場合、左の記録を右に移して左を削除します。</p>' +
      '<div class="row"><select id="mg-from">' + opts + '</select><span style="flex:0 0 auto">→</span><select id="mg-into">' + opts + '</select></div>' +
      '<div class="spacer"></div><button class="btn sub" onclick="App.mergeMembers()">統合する</button></div>';
    return html;
  }

  // ----- 設定 -----
  function adminSettings() {
    const s = D().settings;
    return '<div class="card"><h3><i class="fa-solid fa-sliders"></i>基本設定</h3>' +
      '<label class="lbl">クラブ名</label><input id="st-name" value="' + esc(s.club_name) + '">' +
      '<div class="row"><div><label class="lbl">既定の参加費</label><input id="st-fee" type="number" value="' + s.default_fee + '"></div>' +
      '<div><label class="lbl">繰越金（アプリ開始時の残高）</label><input id="st-open" type="number" value="' + s.opening_balance + '"></div></div>' +
      '<label class="lbl">手持ちのビブスの色（1行に1色。上から A, B, C… チームに割り当て）</label>' +
      '<textarea id="st-bibs">' + esc(s.bib_colors.join('\n')) + '</textarea>' +
      '<p class="muted">使える色名：' + Object.keys(BIB_CSS).join('・') + '（それ以外も登録できますが灰色で表示）</p>' +
      '<button class="btn" onclick="App.saveSettings()">保存</button></div>' +
      '<div class="card"><h3><i class="fa-solid fa-id-badge"></i>役職と参加費</h3><p class="muted">参加費を空欄にすると開催日の参加費が適用されます（部長＝0円 など）。</p><div id="titles-box">' +
      D().titles.map(t => titleRow(t.title, t.fee)).join('') + '</div>' +
      '<button class="btn sub sm" onclick="App.addTitleRow()">＋ 行を追加</button><div class="spacer"></div>' +
      '<button class="btn" onclick="App.saveTitles()">役職を保存</button></div>' +
      '<div class="card"><h3><i class="fa-regular fa-bell"></i>通知のテスト</h3><p class="muted">自分の端末に「テスト通知」を送ります。先にマイページで「通知を受け取る」をオンにしてください。</p>' +
      '<button class="btn sub" onclick="App.testPush()">自分にテスト通知を送る</button></div>';
  }
  const titleRow = (title, fee) => '<div class="row title-row" style="margin-bottom:6px"><input class="tt-name" placeholder="役職名" value="' + esc(title) + '"><input class="tt-fee" type="number" placeholder="参加費（空欄可）" value="' + (fee === null || fee === undefined ? '' : fee) + '"></div>';

  // ===================================================================
  //  キャラ編集（本人／管理者）
  // ===================================================================
  function renderAvatarEditor() {
    const ed = S.avatarEdit;
    const m = memberOf(ed.id) || {};
    const c = ed.cfg;
    const tab = ed.tab || 'face';
    const q = v => JSON.stringify(v).replace(/"/g, '&quot;');
    // 選択肢：今のキャラにそのパーツを当てはめた顔をサムネイルにする（選ぶ前に見た目がわかる）
    const thumbs = (key, list) => '<div class="av-grid">' + list.map(o =>
      '<button class="av-opt' + (c[key] === o[0] ? ' on' : '') + '" onclick="App.avatarSet(\'' + key + '\',' + q(o[0]) + ')">' +
      Avatar.svg(Object.assign({}, c, { [key]: o[0] }), { face: true, size: 46, animate: false }) + '<small>' + o[1] + '</small></button>').join('') + '</div>';
    const swatches = (key, colors) => '<div class="av-swatches">' + colors.map((col, i) =>
      '<button class="av-sw' + (c[key] === i ? ' on' : '') + '" onclick="App.avatarSet(\'' + key + '\',' + i + ')"><span style="background:' + (Array.isArray(col) ? col[0] : col) + '"></span></button>').join('') + '</div>';
    const toggle = (key, label) => '<button class="av-toggle' + (c[key] ? ' on' : '') + '" onclick="App.avatarSet(\'' + key + '\',' + !c[key] + ')">' + label + (c[key] ? '：あり' : '：なし') + '</button>';
    const tabs = [['face', '顔'], ['hair', '髪'], ['expr', '表情'], ['acc', '小物'], ['cloth', '服'], ['pose', 'ポーズ'], ['img', '画像']];
    let body = '';
    if (tab === 'face') body = '<h4>顔の形</h4>' + thumbs('face', Avatar.FACES) + '<h4>肌の色</h4>' + swatches('skin', Avatar.SKINS) +
      '<h4>ほっぺ・そばかす</h4><div class="row">' + toggle('blush', 'ほっぺ') + toggle('freckles', 'そばかす') + '</div>';
    if (tab === 'hair') body = '<h4>髪型</h4>' + thumbs('hair', Avatar.HAIRS) + '<h4>髪の色</h4>' + swatches('hairColor', Avatar.HAIR_COLORS);
    if (tab === 'expr') body = '<h4>目</h4>' + thumbs('eyes', Avatar.EYES) + '<h4>口</h4>' + thumbs('mouth', Avatar.MOUTHS) + '<h4>眉</h4>' + thumbs('brows', Avatar.BROWS);
    if (tab === 'acc') body = '<h4>めがね</h4>' + thumbs('glasses', Avatar.GLASSES) + '<h4>ひげ</h4>' + thumbs('beard', Avatar.BEARDS) +
      '<h4>帽子</h4>' + thumbs('hat', Avatar.HATS) + (c.hat && c.hat !== 'none' ? '<h4>帽子の色</h4>' + swatches('hatColor', Avatar.CLOTH_COLORS) : '');
    if (tab === 'pose') body = '<h4>決めポーズ</h4><p class="muted">チーム発表のときに、あなたのキャラがこのポーズで動きます（その日ゴールを決めたらバンザイ）。</p>' +
      '<div class="av-grid pose-grid">' + Avatar.POSES.map(o => '<button class="av-opt' + ((c.pose || 'wave') === o[0] ? ' on' : '') + '" onclick="App.avatarSet(\'pose\',' + q(o[0]) + ')">' +
        Avatar.svg(c, { size: 64, pose: o[0] }) + '<small>' + o[1] + '</small></button>').join('') + '</div>';
    if (tab === 'img') body = '<h4>イラスト画像を使う（任意）</h4>' +
      '<p class="muted">画像生成サービスなどで作ったイラストを使うときだけ。背景が透明なPNGがおすすめです。GitHubの <b>img/avatars/</b> フォルダに置いた画像なら「img/avatars/ファイル名.png」と入力します。空欄にすると、パーツで作ったキャラに戻ります。</p>' +
      '<input id="av-img" placeholder="img/avatars/leon.png" value="' + esc(c.img || '') + '">' +
      '<div class="spacer"></div><div class="row"><button class="btn sub" onclick="App.avatarSet(\'img\', document.getElementById(\'av-img\').value.trim())">プレビューに反映</button>' +
      (c.img ? '<button class="btn sub" onclick="App.avatarSet(\'img\', \'\')">画像をやめる</button>' : '') + '</div>';
    if (tab === 'cloth') body = '<h4>いつもの服の色</h4><p class="muted">チームが決まっている日は、ビブスの色で表示されます。</p>' + swatches('cloth', Avatar.CLOTH_COLORS);
    return '<div class="av-editor">' +
      '<div class="av-preview">' + Avatar.svg(c, { size: 150, pose: c.pose || 'wave' }) + '<div class="muted">' + esc(m.name || '') + ' さんのキャラ</div>' +
      '<button class="btn sub sm" style="margin-top:8px" onclick="App.avatarRandom()"><i class="fa-solid fa-shuffle"></i> おまかせ</button></div>' +
      '<div class="subtabs">' + tabs.map(t => '<button class="tab' + (tab === t[0] ? ' active' : '') + '" onclick="App.avatarTab(\'' + t[0] + '\')">' + t[1] + '</button>').join('') + '</div>' +
      '<div class="card">' + body + '</div>' +
      '<div class="av-actions"><button class="btn sub" onclick="App.avatarClose()">やめる</button><button class="btn" onclick="App.avatarSave()">このキャラにする</button></div></div>';
  }

  // ===================================================================
  //  描画
  // ===================================================================
  function render() {
    const app = $('#app');
    const loggedIn = !!(S.token && S.data);
    $('#nav').classList.toggle('hidden', !loggedIn);
    $('#reload-btn').classList.toggle('hidden', !loggedIn);
    if (!loggedIn) { app.innerHTML = renderAuth(); return; }
    $('#club-name').textContent = D().settings.club_name;
    $('#nav-admin').classList.toggle('hidden', !D().me.isAdmin);
    if (S.page === 'admin' && !D().me.isAdmin) S.page = 'home';
    document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === S.page));
    const pages = { home: renderHome, events: renderEvents, matches: renderMatches, admin: renderAdmin };
    // 開いている「▶ …」（details）は、描き直しても開いたままにする（見出しの文字で見分ける）
    const keyOf = d => (d.querySelector('summary') || {}).textContent || '';
    const openNow = new Set(), closedNow = new Set();
    app.querySelectorAll('details').forEach(d => (d.open ? openNow : closedNow).add(keyOf(d)));
    const oldModal = app.querySelector('.modal');
    const modalScroll = oldModal ? oldModal.scrollTop : 0;
    app.innerHTML = S.avatarEdit ? renderAvatarEditor() : pages[S.page]();
    app.querySelectorAll('details').forEach(d => {
      const k = keyOf(d);
      if (openNow.has(k)) d.open = true; else if (closedNow.has(k)) d.open = false;
    });
    if (S.matchDetail && !S.matchEdit) app.insertAdjacentHTML('beforeend', matchDetail());
    if (S.matchEdit) app.insertAdjacentHTML('beforeend', matchEditor());
    if (S.memberRec && !S.matchDetail && !S.matchEdit) app.insertAdjacentHTML('beforeend', memberRecordModal());
    document.body.classList.toggle('modal-open', !!(S.matchDetail || S.matchEdit || S.memberRec));
    // 同じ画面を描き直しただけなら、下から出てくる動きをせず、スクロール位置もそのまま
    const modalKey = S.matchEdit ? 'e' + S.matchEdit.d.id : S.matchDetail ? 'd' + S.matchDetail : S.memberRec ? 'r' + S.memberRec.id : '';
    const bg = app.querySelector('.modal-bg');
    if (bg && modalKey === lastModalKey) { bg.classList.add('still'); bg.querySelector('.modal').scrollTop = modalScroll; }
    lastModalKey = modalKey;
  }

  let lastModalKey = '';
  // ===================================================================
  //  操作（画面のボタンから呼ばれる）
  // ===================================================================
  const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };

  // ===================================================================
  //  手元のデータへの反映（サーバーと同じ考え方で、すぐ画面に出すための近似）
  //   同期が終わると、サーバーの正しいデータで置き換わるので、多少の違いはそこで直る
  // ===================================================================
  const numOrNull = v => (v === '' || v === null || v === undefined) ? null : Math.max(0, parseInt(v, 10) || 0);

  /** 参加費の目安（初参加・紹介者・役職・開催日の参加費） */
  function localFee(d, member, ev) {
    const t = (d.titles || []).find(x => member.title && x.title === member.title);
    let fee = t && t.fee !== null && t.fee !== undefined && t.fee !== '' ? Number(t.fee)
      : (ev.fee_default !== null && ev.fee_default !== undefined && ev.fee_default !== '' ? Number(ev.fee_default) : Number(d.settings.default_fee) || 0);
    const dateOf = {};
    d.events.forEach(e => { dateOf[e.id] = e.date; });
    const isFirst = m => !m.not_first &&
      !d.attendance.some(a => a.member_id === m.id && a.status === 'yes' && a.event_id !== ev.id && (dateOf[a.event_id] || '') < ev.date && dateOf[a.event_id]) &&
      !d.history.some(h => h.member_id === m.id && String(h.date).slice(0, 10) < ev.date);
    if (fee > 0 && isFirst(member)) return { fee: 0, note: 'first' };
    const referred = d.me.id === member.id ? (d.me.referred || []) : d.members.filter(x => x.referrer_id === member.id).map(x => x.id);
    if (fee > 0 && referred.some(id => d.attendance.some(a => a.event_id === ev.id && a.member_id === id && a.status === 'yes') &&
        isFirst(d.members.find(x => x.id === id) || { id: id }))) return { fee: 0, note: 'referrer' };
    return { fee: fee, note: '' };
  }
  /** その人の今日以降・未払いの参加費を見直す */
  function localRecalc(d, member) {
    const t = todayStr();
    d.attendance.forEach(a => {
      if (a.member_id !== member.id || a.status !== 'yes' || a.paid || a.fee === undefined) return;
      const ev = d.events.find(e => e.id === a.event_id);
      if (!ev || ev.date < t) return;
      const f = localFee(d, member, ev);
      a.fee = f.fee; a.fee_note = f.note;
    });
  }
  function localUpsertAttendance(d, member, eventId, status, newId) {
    const ev = d.events.find(e => e.id === eventId);
    if (!ev) return;
    let a = d.attendance.find(x => x.event_id === eventId && x.member_id === member.id);
    if (!a) { a = { id: newId, event_id: eventId, member_id: member.id, status: status, fee: 0, paid: false, fee_note: '' }; d.attendance.push(a); }
    a.status = status;
    if (status === 'yes' && !a.paid) { const f = localFee(d, member, ev); a.fee = f.fee; a.fee_note = f.note; }
    localRecalc(d, member);
  }
  const memberIn = (d, id) => id === d.me.id ? Object.assign({}, d.members.find(m => m.id === id) || {}, d.me) : d.members.find(m => m.id === id);

  const LOCAL = {
    rsvp(d, p) { localUpsertAttendance(d, d.me, p.event_id, p.status, p.attendance_id); },
    declareNotFirst(d) {
      d.me.not_first = true;
      const m = d.members.find(x => x.id === d.me.id); if (m) m.not_first = true;
      localRecalc(d, d.me);
    },
    setAttendance(d, p) { const m = memberIn(d, p.member_id); if (m) localUpsertAttendance(d, m, p.event_id, p.status, p.attendance_id); },
    setPayment(d, p) {
      const a = d.attendance.find(x => x.id === p.attendance_id);
      if (!a) return;
      if (p.fee !== undefined) { a.fee = Number(p.fee) || 0; a.fee_note = ''; }
      if (p.paid !== undefined) a.paid = !!p.paid;
    },
    saveEvent(d, p) {
      const e = p.event;
      const fields = { date: e.date, start_time: e.start_time || '', place: e.place || '', note: e.note || '',
        fee_default: e.fee_default === '' || e.fee_default === undefined ? null : Number(e.fee_default),
        status: e.date < todayStr() ? 'done' : (e.status || 'open') }; // 日付が過ぎていたら自動で終了
      const cur = d.events.find(x => x.id === e.id);
      if (cur) Object.assign(cur, fields);
      else d.events.push(Object.assign({ id: e.id, format: '', stage: 1, published_at: '' }, fields));
    },
    deleteEvent(d, p) {
      const id = p.event_id;
      ['events', 'attendance', 'teams', 'matches', 'goals'].forEach(k => { d[k] = d[k].filter(x => (k === 'events' ? x.id : x.event_id) !== id); });
    },
    saveTeams(d, p) {
      const ev = d.events.find(e => e.id === p.event_id);
      if (!ev) return;
      d.teams = d.teams.filter(t => !(t.event_id === p.event_id && (t.stage || 1) === ev.stage));
      p.teams.forEach(t => t.member_ids.forEach(id => d.teams.push({ event_id: p.event_id, team_key: t.key, bib_color: t.bib, member_id: id, stage: ev.stage })));
      ev.published_at = '';
    },
    moveMember(d, p) {
      const ev = d.events.find(e => e.id === p.event_id);
      const inStage = t => t.event_id === p.event_id && (t.stage || 1) === ev.stage;
      const target = d.teams.find(t => inStage(t) && t.team_key === p.team_key);
      if (!target) return;
      const cur = d.teams.find(t => inStage(t) && t.member_id === p.member_id);
      if (cur) { cur.team_key = target.team_key; cur.bib_color = target.bib_color; }
      else d.teams.push({ event_id: p.event_id, team_key: target.team_key, bib_color: target.bib_color, member_id: p.member_id, stage: ev.stage });
      ev.published_at = '';
    },
    saveMatches(d, p) {
      const old = new Set(d.matches.filter(m => m.event_id === p.event_id && m.stage === p.stage).map(m => m.id));
      d.goals = d.goals.filter(g => !old.has(g.match_id));
      d.matches = d.matches.filter(m => !old.has(m.id)).concat(p.rows.map(r => Object.assign({
        event_id: p.event_id, stage: p.stage, status: '', home_score: null, away_score: null, home_pk: null, away_pk: null,
        youtube_url: '', next_match_id: '', next_side: '',
      }, r)));
      const ev = d.events.find(e => e.id === p.event_id); if (ev) { ev.format = p.format; ev.stage = p.stage; }
    },
    addMatch(d, p) {
      const ev = d.events.find(e => e.id === p.event_id);
      if (!ev) return;
      d.matches.push({ id: p.id, event_id: ev.id, type: 'league', round: 1, slot: d.matches.filter(m => m.event_id === ev.id && m.stage === ev.stage).length,
        home: p.home, away: p.away, home_score: numOrNull(p.home_score), away_score: numOrNull(p.away_score), home_pk: null, away_pk: null,
        stage: ev.stage, status: p.status === 'done' ? 'done' : '', youtube_url: '', next_match_id: '', next_side: '' });
      if (!ev.format) ev.format = 'league';
    },
    saveMatchRecord(d, p) {
      const r = p.match;
      const fields = { type: r.type, label: r.type === 'tournament' ? r.label || '' : '', home: r.home, away: r.away, stage: Number(r.stage) || 1,
        home_score: numOrNull(r.home_score), away_score: numOrNull(r.away_score),
        home_pk: r.type === 'tournament' ? numOrNull(r.home_pk) : null, away_pk: r.type === 'tournament' ? numOrNull(r.away_pk) : null,
        home_members: r.home_members.slice(), away_members: r.away_members.slice() };
      const scored = fields.home_score !== null && fields.away_score !== null;
      const cur = d.matches.find(x => x.id === r.id);
      if (cur) {
        Object.assign(cur, fields);
        if (scored && cur.status !== 'live') cur.status = 'done';
        d.goals = d.goals.filter(g => {
          if (g.match_id !== cur.id) return true;
          const k = g.member_id ? (fields.home_members.includes(g.member_id) ? cur.home : fields.away_members.includes(g.member_id) ? cur.away : '') : g.team_key;
          if (!k) return false;
          g.team_key = k; return true;
        });
      } else {
        d.matches.push(Object.assign({ id: r.id, event_id: r.event_id, round: 1, slot: d.matches.filter(m => m.event_id === r.event_id && m.stage === fields.stage).length,
          status: scored ? 'done' : '', youtube_url: '', next_match_id: '', next_side: '' }, fields));
      }
    },
    deleteMatch(d, p) {
      const m = d.matches.find(x => x.id === p.match_id);
      if (!m) return;
      if (m.next_match_id) { const n = d.matches.find(x => x.id === m.next_match_id); if (n) n[m.next_side] = ''; }
      d.goals = d.goals.filter(g => g.match_id !== m.id);
      d.matches = d.matches.filter(x => x.id !== m.id);
    },
    endStage(d, p) {
      const ev = d.events.find(e => e.id === p.event_id);
      const ms = d.matches.filter(m => m.event_id === ev.id && m.stage === ev.stage);
      const played = m => m.home_score !== null || m.away_score !== null || m.status === 'live' || m.status === 'done' || d.goals.some(g => g.match_id === m.id);
      const keep = ms.filter(played);
      d.matches = d.matches.filter(m => !(ms.includes(m) && !played(m)));
      keep.forEach(m => { m.status = 'done'; if (m.home_score === null) m.home_score = 0; if (m.away_score === null) m.away_score = 0; });
      const stage = ev.stage, next = keep.length ? stage + 1 : stage;
      ev.format = '';
      ev.stage = next;
      if (p.next === 'same') { // 同じチームのまま次の部へ
        if (next !== stage) d.teams.filter(t => t.event_id === ev.id && (t.stage || 1) === stage).forEach(t => d.teams.push(Object.assign({}, t, { stage: next })));
        ev.teams_fixed = true;
      } else { // 組み直す
        ev.teams_fixed = false;
        ev.published_at = '';
      }
    },
    setMatchStatus(d, p) {
      const m = d.matches.find(x => x.id === p.match_id);
      if (!m) return;
      if (p.status === 'live') d.matches.forEach(x => {
        if (x.event_id === m.event_id && x.id !== m.id && x.status === 'live') x.status = x.home_score !== null && x.away_score !== null ? 'done' : '';
      });
      m.status = p.status;
      if (p.status === 'done') { if (m.home_score === null) m.home_score = 0; if (m.away_score === null) m.away_score = 0; }
    },
    saveScore(d, p) {
      const m = d.matches.find(x => x.id === p.match_id);
      if (!m) return;
      m.home_score = numOrNull(p.home_score); m.away_score = numOrNull(p.away_score);
      m.home_pk = numOrNull(p.home_pk); m.away_pk = numOrNull(p.away_pk);
      if (m.type === 'tournament' && m.next_match_id) { // 勝ったチームを次の試合へ
        const n = d.matches.find(x => x.id === m.next_match_id);
        if (n) n[m.next_side] = Logic.winnerOf(m);
      }
    },
    addGoal(d, p) {
      const m = d.matches.find(x => x.id === p.match_id);
      if (!m) return;
      if (p.delta < 0) {
        const list = d.goals.filter(g => g.match_id === m.id && (p.goal_id ? g.id === p.goal_id : g.member_id === p.member_id));
        if (list.length) { const last = list[list.length - 1]; d.goals = d.goals.filter(g => g !== last); }
        return;
      }
      const t = p.team_key ? { team_key: p.team_key } : d.teams.find(x => x.event_id === m.event_id && (x.stage || 1) === m.stage && x.member_id === p.member_id);
      if (!t) return;
      d.goals.push({ id: p.goal_id, event_id: m.event_id, match_id: m.id, member_id: p.member_id || '', team_key: t.team_key });
    },
    setYoutube(d, p) { const m = d.matches.find(x => x.id === p.match_id); if (m) m.youtube_url = p.url; },
    updateMember(d, p) {
      const m = d.members.find(x => x.id === p.member_id);
      if (!m) return;
      Object.assign(m, p.patch);
      if (p.patch.title !== undefined) m.title_pending = '';
      if (m.id === d.me.id) Object.assign(d.me, p.patch);
      if (p.patch.title !== undefined || p.patch.not_first !== undefined || p.patch.referrer_id !== undefined) localRecalc(d, memberIn(d, m.id));
    },
    approveTitle(d, p) {
      const m = d.members.find(x => x.id === p.member_id);
      if (!m) return;
      if (p.approve) m.title = m.title_pending;
      m.title_pending = '';
    },
    addMember(d, p) { d.members.push({ id: p.id, name: p.name, gender: p.gender, level: Number(p.level) || 3, title: '', role: 'member', active: true, hasAccount: false, avatar: '' }); },
    saveLedger(d, p) { d.ledger.push(Object.assign({}, p.entry, { amount: Number(p.entry.amount) || 0 })); },
    deleteLedger(d, p) { d.ledger = d.ledger.filter(l => l.id !== p.id); },
    saveSettings(d, p) {
      const st = p.settings;
      Object.assign(d.settings, { club_name: st.club_name, default_fee: Number(st.default_fee) || 0, opening_balance: Number(st.opening_balance) || 0,
        bib_colors: st.bib_colors.map(x => x.trim()).filter(Boolean) });
    },
    saveTitles(d, p) { d.titles = p.titles.filter(t => t.title).map(t => ({ title: t.title, fee: t.fee === '' ? null : Number(t.fee) })); },
    setAvatar(d, p) {
      const m = d.members.find(x => x.id === p.member_id);
      const v = JSON.stringify(p.avatar);
      if (m) m.avatar = v;
      if (p.member_id === d.me.id) d.me.avatar = v;
    },
    updateMyProfile(d, p) {
      ['name', 'gender', 'level', 'birth_year'].forEach(k => { if (p[k] !== undefined && p[k] !== '') d.me[k] = k === 'level' || k === 'birth_year' ? Number(p[k]) : p[k]; });
      const m = d.members.find(x => x.id === d.me.id); if (m) Object.assign(m, { name: d.me.name, gender: d.me.gender });
      if (p.email !== undefined) d.me.email = String(p.email).trim().toLowerCase();
    },
  };

  // ===================================================================
  //  チーム分け・対戦表づくりを画面側で一瞬で計算する（計算方法はサーバーと共通の logic.js）
  // ===================================================================
  /** 過去に同じチームになった回数（この開催日は除く）。アプリ導入前の実績も含める */
  function pairCountsLocal(eventId) {
    const groups = {};
    D().teams.forEach(t => { if (t.event_id !== eventId) { const k = t.event_id + '|' + (t.stage || 1) + '|' + t.team_key; (groups[k] = groups[k] || []).push(t.member_id); } });
    D().history.forEach(h => { const k = 'H|' + h.date + '|' + h.session + '|' + h.team; (groups[k] = groups[k] || []).push(h.member_id); });
    const counts = {};
    Object.values(groups).forEach(ids => {
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const k = Logic.pairKey_(ids[i], ids[j]); counts[k] = (counts[k] || 0) + 1;
      }
    });
    return counts;
  }

  /** その日の試合実績：試合をした部で同じチームだったペアと回数（やり直しの下書きは数えない） */
  function dayPairCounts(eid) {
    const played = {};
    matchesOf(eid).forEach(m => { if (m.status || m.home_score !== null || m.away_score !== null) played[m.stage] = true; });
    const groups = {};
    D().teams.forEach(t => {
      if (t.event_id !== eid || !played[t.stage || 1]) return;
      const k = (t.stage || 1) + '|' + t.team_key;
      (groups[k] = groups[k] || []).push(t.member_id);
    });
    const counts = {};
    Object.values(groups).forEach(ids => { for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) { const k = Logic.pairKey_(ids[i], ids[j]); counts[k] = (counts[k] || 0) + 1; } });
    return counts;
  }
  /** 分け方の比較用（チーム名や並び順に関係なく、同じメンバー構成なら同じ文字列） */
  const groupSig = groups => groups.map(g => g.slice().sort().join(',')).sort().join('|');
  // 以前のバージョンで端末に覚えていた下書きは使わないので消しておく
  try { Object.keys(localStorage).filter(k => k.indexOf('futsal_drafts_') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) { /* なくても動く */ }

  function doMakeTeams(eid, n) {
    const ev = eventOf(eid);
    const thisYear = new Date().getFullYear();
    const players = attendeesOf(eid).map(a => memberIn(D(), a.member_id)).filter(Boolean).map(m => ({
      id: m.id, gender: m.gender, level: Number(m.level) || 3, age: m.birth_year ? thisYear - m.birth_year : null,
    }));
    const known = players.filter(p => p.age !== null);
    const avgAge = known.length ? known.reduce((s, p) => s + p.age, 0) / known.length : 30;
    players.forEach(p => { if (p.age === null) p.age = avgAge; });
    // その日の試合実績で同じチームだったペアを避ける
    const avoid = dayPairCounts(eid);
    const cur = teamsOf(eid, ev.stage, true);
    const prevKeys = cur.map(t => t.key).join();
    // やり直したのに、いま画面に出ているのと全く同じ分け方になったときだけ引き直す
    const curSig = groupSig(cur.map(t => t.members));
    let result = Logic.divideTeams(players, n, pairCountsLocal(eid), avoid);
    for (let i = 0; i < 5 && groupSig(result.map(t => t.map(p => p.id))) === curSig; i++) result = Logic.divideTeams(players, n, pairCountsLocal(eid), avoid);
    const bibs = D().settings.bib_colors || [];
    const teams = result.map((members, i) => ({ key: Logic.TEAM_KEYS[i], bib: bibs[i % bibs.length] || '', member_ids: members.map(p => p.id) }));
    Sync.queue('saveTeams', { event_id: eid, teams: teams }, 'チーム分けしました！');
    // チーム数が変わったら、いまの部の対戦表だけ同じ形式で作り直す（同じなら試合の設定はそのまま）
    const newKeys = Logic.TEAM_KEYS.slice(0, n).join();
    if (ev.format && prevKeys && prevKeys !== newKeys) {
      const cur = matchesOf(eid).filter(m => m.stage === ev.stage);
      queueMatches(eid, ev.format, ev.format === 'league' ? maxRoundOf(cur) : 1);
    }
  }

  /** いまの部の対戦表をつくって保存（リーグ戦は周回数、トーナメントは組み合わせをくじ引き） */
  function queueMatches(eid, format, rounds, msg) {
    const ev = eventOf(eid);
    const keys = teamsOf(eid, ev.stage, true).map(t => t.key);
    if (keys.length < 2) return alert('先にチーム分けをしてください');
    const rows = format === 'league' ? Logic.buildLeague(keys, Math.max(1, rounds || 1)) : Logic.buildTournament(Logic.shuffle_(keys.slice()));
    Sync.queue('saveMatches', { event_id: eid, stage: ev.stage, format: format, rows: rows }, msg);
  }

  window.App = {
    go(page) { S.page = page; S.eventId = null; S.homeView = 'main'; S.avatarEdit = null; render(); window.scrollTo(0, 0); },
    async reload() {
      // 送信待ちを先に送ってから、最新の状態を取り直す
      try { await Sync.flush(); S.data = await api('bootstrap'); Sync.ops.forEach(o => { if (LOCAL[o.action]) LOCAL[o.action](S.data, o); }); render(); } catch (e) { alert(e.message); }
    },
    syncNow() { Sync.flush(); },
    authMode(m) { S.authMode = m; S.forgotMsg = ''; render(); },
    async requestReset() {
      const email = val('fg-email');
      if (!email) return alert('メールアドレスを入力してください');
      try { const r = await api('requestPasswordReset', { email: email }); S.forgotMsg = r.message; render(); } catch (e) { alert(e.message); }
    },
    async submitReset() {
      const pw = document.getElementById('rs-pass').value, pw2 = document.getElementById('rs-pass2').value;
      if (pw.length < 4) return alert('パスワードは4文字以上にしてください');
      if (pw !== pw2) return alert('2回入れたパスワードが違います');
      try {
        const r = await api('resetPasswordByLink', { reset_token: S.resetToken, newPassword: pw });
        S.resetToken = ''; S.authMode = 'login';
        S.token = r.token;
        localStorage.setItem(TOKEN_KEY, r.token);
        localStorage.setItem(LOGIN_DAY_KEY, todayStr());
        setTimeout(() => Push.link(), 0);
        S.data = await api('bootstrap');
        S.page = 'home';
        Sync.load();
        render();
        toast('パスワードを決め直しました。次からは ' + r.name + ' ＋新しいパスワードでログインします');
      } catch (e) { alert(e.message); }
    },
    editEmail(id) {
      const m = memberOf(id);
      const v = prompt(m.name + ' さんのメールアドレス（パスワード再設定のメールの送り先。空欄で削除）', m.email || '');
      if (v === null) return;
      const e = v.trim();
      if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return alert('メールアドレスの形が正しくありません');
      Sync.queue('updateMember', { member_id: id, patch: { email: e.toLowerCase() } }, e ? 'メールアドレスを保存しました' : 'メールアドレスを消しました');
    },
    sendResetMail(id) {
      const m = memberOf(id);
      if (!confirm(m.name + ' さん（' + m.email + '）に、パスワード再設定のメールを送りますか？\n本人がメールのリンクから新しいパスワードを決めます（1時間有効）。')) return;
      actNow('sendResetMail', { member_id: id }).then(ok => { if (ok && S.data.notice) toast(S.data.notice); });
    },
    homeView(v) { S.homeView = v; render(); window.scrollTo(0, 0); },
    editAvatar(id) { S.avatarEdit = { id: id, cfg: Object.assign({}, avatarCfg(id)) }; render(); window.scrollTo(0, 0); },
    avatarSet(key, value) {
      // ボタンを押すたびにプレビューだけ描き直す（保存はまだしない）
      S.avatarEdit.cfg[key] = value;
      const y = window.scrollY;
      render();
      window.scrollTo(0, y);
    },
    avatarClose() { S.avatarEdit = null; render(); },
    avatarTab(t) { S.avatarEdit.tab = t; render(); },
    avatarRandom() {
      const m = memberOf(S.avatarEdit.id) || {};
      S.avatarEdit.cfg = Avatar.random(m.gender);
      const y = window.scrollY; render(); window.scrollTo(0, y);
    },
    avatarSave() {
      const ed = S.avatarEdit;
      S.avatarEdit = null;
      Sync.queue('setAvatar', { member_id: ed.id, avatar: ed.cfg }, 'キャラを保存しました');
    },
    recordFy(v) { S.recordFy = v === 'all' ? 'all' : Number(v); render(); },
    memberRecord(id) { S.memberRec = id ? { id: id, fy: null } : null; render(); },
    memberRecFy(v) { S.memberRec.fy = v === 'all' ? 'all' : Number(v); render(); },
    saveProfile() {
      const p = readProfile();
      p.name = val('pf-name');
      if (!p.name) return alert('名前を入力してください');
      p.email = val('pf-email');
      if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) return alert('メールアドレスの形が正しくありません');
      Sync.queue('updateMyProfile', p, 'プロフィールを保存しました（参加費が変わる役職は、管理者の承認後に反映されます）');
    },
    approveTitle(id, ok) {
      const m = memberOf(id);
      if (!confirm(m.name + ' さんの「' + m.title_pending + '」を' + (ok ? '承認' : '却下') + 'しますか？')) return;
      Sync.queue('approveTitle', { member_id: id, approve: ok }, ok ? '承認しました' : '却下しました');
    },
    notFirst() {
      if (!confirm('初参加ではない（前に参加したことがある）ですか？\n参加費が通常の金額に戻ります。')) return;
      Sync.queue('declareNotFirst', {}, '参加費を通常の金額に戻しました');
    },
    cancelJoin(eid) { if (confirm('参加を取り消しますか？')) Sync.queue('rsvp', { event_id: eid, status: 'no' }, '参加を取り消しました'); },
    addGoal(mid, memberId, delta) { Sync.queue('addGoal', { match_id: mid, member_id: memberId, delta: delta, goal_id: Logic.newId_('S') }, delta > 0 ? 'ゴールを記録しました' : '取り消しました'); },

    async submitAuth() {
      const reg = S.authMode === 'register';
      const payload = { name: val('au-name'), password: document.getElementById('au-pass').value };
      if (reg) Object.assign(payload, readProfile(), { referrer: val('pf-referrer'), email: val('au-email') });
      try {
        const r = await api(reg ? 'register' : 'login', payload);
        S.token = r.token;
        localStorage.setItem(TOKEN_KEY, r.token);
        localStorage.setItem(LOGIN_DAY_KEY, todayStr());
        setTimeout(() => Push.link(), 0); // ログインした人とこの端末を結びつける
        S.data = await api('bootstrap');
        S.page = 'home';
        Sync.load();
        render();
        toast(reg ? '登録しました！ようこそ⚽' : 'ログインしました');
      } catch (e) { alert(e.message); }
    },
    async logout() {
      if (!confirm('ログアウトしますか？')) return;
      await Sync.flush(); // 送信待ちを送ってからログアウト
      try { await api('logout'); } catch (e) { /* 失敗しても手元のログインは消す */ }
      S.homeView = 'main';
      Push.unlink(); // 自分でログアウトしたときだけ、この端末への通知を止める（日付が変わっての自動ログアウトでは止めない）
      clearLogin();
    },
    changePassword() {
      const old = document.getElementById('pw-old');
      actNow('changePassword', { oldPassword: old ? old.value : '', newPassword: document.getElementById('pw-new').value }, old ? 'パスワードを変更しました' : 'パスワードを決めました');
    },

    rsvp(eid, status) { Sync.queue('rsvp', { event_id: eid, status: status, attendance_id: Logic.newId_('A') }, status === 'yes' ? '参加で登録しました！' : '不参加で登録しました'); },
    openEvent(id) { S.eventId = id; render(); window.scrollTo(0, 0); },
    openMatches(id) { S.matchEventId = id; S.page = 'matches'; render(); window.scrollTo(0, 0); },

    // --- 管理：開催 ---
    adminTab(t) { S.adminTab = t; render(); },
    adminEvent(id) { S.adminEventId = id; render(); },
    createEvent() {
      const date = val('ne-date');
      if (!date) return alert('日付を選んでください');
      const id = Logic.newId_('E');
      // 過去の日付なら「終了」として作る（あとから記録を入力する用）
      const status = date < todayStr() ? 'done' : 'open';
      S.adminEventId = id;
      Sync.queue('saveEvent', { event: { id: id, date: date, start_time: val('ne-time'), place: val('ne-place'), fee_default: val('ne-fee'), status: status } },
        status === 'done' ? '過去の開催日を作成しました。参加者・チーム・試合を入力できます' : '開催日を作成しました');
    },
    updateEvent(id) {
      Sync.queue('saveEvent', { event: { id: id, date: val('ee-date'), start_time: val('ee-time'), place: val('ee-place'), fee_default: val('ee-fee'), status: val('ee-status'), note: val('ee-note') } }, '保存しました');
    },
    deleteEvent(id) {
      if (!confirm('この開催日を削除します。出欠・チーム・試合結果もすべて消え、元に戻せません。よろしいですか？')) return;
      S.adminEventId = null;
      Sync.queue('deleteEvent', { event_id: id }, '削除しました');
    },
    setAttendance(eid, mid, status) { Sync.queue('setAttendance', { event_id: eid, member_id: mid, status: status, attendance_id: Logic.newId_('A') }); },
    setFee(aid, fee) { Sync.queue('setPayment', { attendance_id: aid, fee: fee }, '参加費を変更しました'); },
    setPaid(aid, paid) { Sync.queue('setPayment', { attendance_id: aid, paid: paid }, paid ? '支払済にしました' : '未払いに戻しました'); },
    checkTeamCount(people) {
      const err = teamCountError(people, parseInt(val('team-count'), 10));
      document.getElementById('tc-err').textContent = err;
      document.getElementById('team-btn').disabled = !!err;
    },
    makeTeams(eid) {
      const n = parseInt(val('team-count'), 10);
      const err = teamCountError(attendeesOf(eid).length, n);
      if (err) { alert(err); return; }
      doMakeTeams(eid, n); // 決定（OK）するまでは下書きなので、確認なしで何度でもやり直せる
    },
    /** チームを手で決める：参加者1人のチームを変える（今のチームの組み合わせごと保存） */
    assignTeam(eid, mid, key) {
      const ev = eventOf(eid);
      if (isPublished(ev) && !confirm('配信済みです。変更すると下書きに戻るので、確認後にもう一度配信してください。変更しますか？')) { render(); return; }
      const bibs = D().settings.bib_colors || [];
      const cur = {};
      teamsOf(eid, ev.stage, true).forEach(t => { cur[t.key] = { key: t.key, bib: t.bib, member_ids: t.members.filter(id => id !== mid) }; });
      if (key) {
        if (!cur[key]) cur[key] = { key: key, bib: bibs[Logic.TEAM_KEYS.indexOf(key) % bibs.length] || '', member_ids: [] };
        cur[key].member_ids.push(mid);
      }
      const teams = Object.values(cur).filter(t => t.member_ids.length).sort((a, b) => a.key.localeCompare(b.key));
      Sync.queue('saveTeams', { event_id: eid, teams: teams });
    },
    importHistory(eid, session) {
      if (teamsOf(eid, eventOf(eid).stage, true).length && !confirm('今のチームを、チーム分け実績の内容で置き換えます。よろしいですか？')) return;
      actNow('importHistoryTeams', { event_id: eid, session: session }, 'チーム分け実績を取り込みました');
    },
    addMatch(eid) {
      const home = val('am-home'), away = val('am-away');
      if (!home || !away || home === away) return alert('違う2チームを選んでください');
      const ev = eventOf(eid);
      const hs = val('am-hs'), as = val('am-as');
      Sync.queue('addMatch', { event_id: eid, id: Logic.newId_('G'), home: home, away: away, home_score: hs, away_score: as,
        status: ev.date < todayStr() && hs !== '' && as !== '' ? 'done' : '' }, '試合を追加しました');
    },
    deleteMatch(mid) {
      if (!confirm('この試合を削除します。スコアと得点者も消えます。よろしいですか？')) return;
      S.matchEdit = null; S.matchDetail = null;
      Sync.queue('deleteMatch', { match_id: mid }, '試合を削除しました');
    },
    moveMember(eid, mid, key) {
      if (!key) return;
      if (isPublished(eventOf(eid)) && !confirm('配信済みです。移動すると下書きに戻るので、確認後にもう一度配信してください。移動しますか？')) { render(); return; }
      Sync.queue('moveMember', { event_id: eid, member_id: mid, team_key: key }, '移動しました');
    },
    publish(eid, on) {
      const ev = eventOf(eid);
      const msg = on
        ? fmtDate(ev.date) + ' のチーム・ビブス・対戦表を、みんなのマイページに配信します。\n通知をオンにしている参加者には「チームが発表されました！」が届きます。よろしいですか？'
        : '配信を取り下げます。みんなのマイページからチーム・試合情報が消えます。よろしいですか？';
      if (!confirm(msg)) return;
      actNow('publishTeams', { event_id: eid, publish: on }).then(ok => {
        if (ok) toast(on ? '配信しました！' + (S.data.notice ? ' ' + S.data.notice : '') : '取り下げました');
      });
    },
    makeMatches(eid, format) {
      queueMatches(eid, format, format === 'league' ? (parseInt(val('mf-rounds'), 10) || 1) : 1, FORMAT_LABEL[format] + 'の対戦表をつくりました');
    },
    remakeMatches(eid) {
      const ev = eventOf(eid);
      const cur = stagesOf(eid).find(st => st.stage === ev.stage);
      if (!cur || !confirm('いまの' + FORMAT_LABEL[ev.format] + 'の組み合わせを作り直します。この' + FORMAT_LABEL[ev.format] + 'で入力したスコア・得点者は消えます。よろしいですか？')) return;
      queueMatches(eid, ev.format, ev.format === 'league' ? maxRoundOf(cur.matches) : 1, '組み合わせを作り直しました');
    },
    /** 試合を終える：next='redivide' で再度チーム分け、'same' で同じチームのまま次の形式へ */
    endStage(eid, next) {
      const label = FORMAT_LABEL[eventOf(eid).format] || '試合';
      const msg = next === 'same'
        ? label + 'を終えて、同じチームのまま次の試合形式を選びますか？'
        : label + 'を終えて、チーム分けからやり直しますか？\n新しいチームを決定（OK）するまで、みんなのマイページには「チーム発表をお待ちください」と表示されます。';
      if (!confirm(msg + '\n\n終わった試合の結果は記録に残り、まだやっていない試合は消えます。')) return;
      S.focus[eid] = null;
      Sync.queue('endStage', { event_id: eid, next: next === 'same' ? 'same' : 'redivide' }, next === 'same' ? '次の試合形式を選んでください' : 'チーム分けをしてください');
      window.scrollTo(0, 0);
    },
    /** 形式を選ぶ前に、チーム分けへ戻る（試合をまだ1つもしていないとき） */
    backToTeams(eid) {
      Sync.queue('endStage', { event_id: eid, next: 'redivide' }, 'チーム分けに戻りました');
    },
    /** 「OK！このチームで決定」：配信＋チーム固定（結果をすぐ確かめたいので、その場で送る） */
    fixTeams(eid) {
      const ev = eventOf(eid);
      const past = ev.date < todayStr();
      if (!confirm('このチームで決定します。' + (past ? '' : '\nみんなのマイページにチームが表示され、通知が届きます。') + '\n試合が終わるまでチームは変更できなくなります。よろしいですか？')) return;
      actNow('fixTeams', { event_id: eid }).then(ok => { if (ok) toast('チームを決定しました！' + (S.data.notice ? ' ' + S.data.notice : '')); });
    },
    matchStatus(mid, st) {
      const m = D().matches.find(x => x.id === mid);
      Sync.queue('setMatchStatus', { match_id: mid, status: st }, st === 'live' ? '試合開始！みんなのマイページに表示されます' : st === 'done' ? '試合終了！' : '戻しました');
      if (st === 'done' && m) { // 終わったら、次の試合を表示する
        const ms = matchesOf(m.event_id).filter(x => x.stage === m.stage);
        const next = ms.find(x => x.status !== 'done' && x.home && x.away && x.id !== mid);
        S.focus[m.event_id] = next ? next.id : mid;
        requestRender();
      }
    },
    focusMatch(eid, mid) { if (!mid || mid === 'undefined') return; S.focus[eid] = mid; S.pick = null; render(); },
    pickScorer(mid, side) { S.pick = mid ? { mid: mid, side: side } : null; requestRender(); },
    /** 得点者を選んだ：ゴールを記録して、そのチームの点を1点増やす（まだ始まっていなければ試合開始にする） */
    addGoalFor(mid, side, memberId) {
      const m = D().matches.find(x => x.id === mid);
      if (!m) return;
      S.pick = null;
      if (!m.status) Sync.queue('setMatchStatus', { match_id: mid, status: 'live' });
      Sync.queue('addGoal', { match_id: mid, member_id: memberId, team_key: m[side], delta: 1, goal_id: Logic.newId_('S') });
      // 点数がすでに得点者の数より多い（スコアを先に手入力した）ときは、点は増やさず得点者だけ付ける
      const goalsOn = k => goalsOfMatch(mid).filter(g => g.team_key === m[k]).length;
      const up = k => (m[k + '_score'] || 0) <= goalsOn(k) ? (m[k + '_score'] || 0) + 1 : m[k + '_score'];
      const hs = side === 'home' ? up('home') : m.home_score, as = side === 'away' ? up('away') : m.away_score;
      Sync.queue('saveScore', { match_id: mid, home_score: hs, away_score: as, home_pk: m.home_pk === null ? '' : m.home_pk, away_pk: m.away_pk === null ? '' : m.away_pk },
        '⚽ ' + (memberId ? nameOf(memberId) : m[side] + 'チーム') + ' のゴール！');
    },
    /** 得点者の名前をタップ：そのゴールを取り消して1点減らす */
    removeGoal(mid, goalId) {
      const m = D().matches.find(x => x.id === mid);
      const g = D().goals.find(x => x.id === goalId);
      if (!m || !g) return;
      if (!confirm((g.member_id ? nameOf(g.member_id) : '得点者なし') + ' のゴールを1点取り消しますか？')) return;
      const side = g.team_key === m.home ? 'home' : 'away';
      // 点数が得点者の数と同じなら1点減らす。手入力で点数の方が多いときは点数はそのまま
      const n = goalsOfMatch(mid).filter(x => x.team_key === g.team_key).length;
      const down = k => side === k && (m[k + '_score'] || 0) <= n ? Math.max(0, (m[k + '_score'] || 0) - 1) : m[k + '_score'];
      Sync.queue('addGoal', { match_id: mid, delta: -1, goal_id: goalId });
      Sync.queue('saveScore', { match_id: mid, home_score: down('home'), away_score: down('away'),
        home_pk: m.home_pk === null ? '' : m.home_pk, away_pk: m.away_pk === null ? '' : m.away_pk }, '取り消しました');
    },
    savePk(mid) {
      const m = D().matches.find(x => x.id === mid);
      Sync.queue('saveScore', { match_id: mid, home_score: m.home_score, away_score: m.away_score, home_pk: val('hp-' + mid), away_pk: val('ap-' + mid) }, 'PKを保存しました');
    },
    openMatch(mid) { S.matchDetail = mid || null; S.pick = null; render(); },
    /** 試合履歴に試合を追加：形式・チームはいまの部から、出場メンバーはチーム分けがあればそこから */
    newMatch(eid) {
      const ev = eventOf(eid);
      const ts = teamsOf(eid, ev.stage, true);
      const d = { isNew: true, id: Logic.newId_('G'), stage: ev.stage || 1, type: ev.format || 'league', label: '決勝',
        home: ts[0] ? ts[0].key : 'A', away: ts[1] ? ts[1].key : 'B', home_score: null, away_score: null, home_pk: null, away_pk: null, side: {} };
      S.matchEdit = { eid: eid, d: d };
      fillSides(d, eid);
      render();
    },
    editMatch(mid) {
      const m = D().matches.find(x => x.id === mid);
      if (!m) return;
      const side = {};
      sideOf(m, 'home').members.forEach(id => { side[id] = 'home'; });
      sideOf(m, 'away').members.forEach(id => { side[id] = 'away'; });
      S.matchEdit = { eid: m.event_id, d: { isNew: false, id: m.id, stage: m.stage, type: m.type, label: m.label || (m.type === 'tournament' ? roundLabel(m) : '決勝'),
        home: m.home, away: m.away, home_score: m.home_score, away_score: m.away_score, home_pk: m.home_pk, away_pk: m.away_pk, side: side } };
      render();
    },
    closeMatchEdit() { S.matchEdit = null; render(); },
    /** 入力欄の値を下書きに入れる（ボタンやチーム名を変えたときだけ描き直す） */
    meSet(field, value, redraw) {
      const d = S.matchEdit.d;
      if (field === 'stage') { d.stage = Number(value) || 1; render(); return; }
      if (/_score$|_pk$/.test(field)) d[field] = value === '' ? null : Math.max(0, parseInt(value, 10) || 0);
      else d[field] = value;
      if (redraw) render();
    },
    meSide(id, side) {
      const d = S.matchEdit.d;
      if (side) d.side[id] = side; else delete d.side[id];
      render();
    },
    meFillTeams() { fillSides(S.matchEdit.d, S.matchEdit.eid, true); render(); },
    saveMatchEdit() {
      const e = S.matchEdit, d = e.d;
      const hm = Object.keys(d.side).filter(id => d.side[id] === 'home'), am = Object.keys(d.side).filter(id => d.side[id] === 'away');
      if (d.home === d.away) return alert('対戦する2チームは別のチームにしてください');
      if (!hm.length || !am.length) return alert('両チームの出場メンバーを選んでください');
      if ((d.home_score === null) !== (d.away_score === null)) return alert('スコアは両チーム入れてください（まだなら両方空欄）');
      const v = x => x === null ? '' : x;
      Sync.queue('saveMatchRecord', { match: { id: d.id, event_id: e.eid, stage: d.stage, type: d.type, label: d.type === 'tournament' ? d.label : '',
        home: d.home, away: d.away, home_score: v(d.home_score), away_score: v(d.away_score), home_pk: v(d.home_pk), away_pk: v(d.away_pk),
        home_members: hm, away_members: am } }, d.isNew ? '試合を追加しました' : '試合を修正しました');
      S.matchEdit = null;
      S.matchDetail = d.id; // そのまま詳細を開き、得点者を入れられるように
      render();
    },
    pushOn() { Push.enable(); },
    pushOff() { if (confirm('この端末で通知を受け取らないようにしますか？')) Push.disable(); },
    pushLater() { try { localStorage.setItem(LATER_KEY, String(Date.now())); } catch (e) { /* 保存できなくても閉じるだけ */ } render(); },
    testPush() { actNow('testPush', {}).then(ok => { if (ok && S.data.notice) toast(S.data.notice); }); },
    ackTeam(eid) { setAcked(eventOf(eid), true); render(); window.scrollTo(0, 0); },
    unackTeam(eid) { setAcked(eventOf(eid), false); render(); window.scrollTo(0, 0); },
    async refresh() { await App.reload(); toast('最新の状態にしました'); },
    saveScore(mid) {
      // 画面にある入力欄の値を使い、ない欄（PKなど）は今の値のまま
      const m = D().matches.find(x => x.id === mid);
      const pick = (id, cur) => document.getElementById(id) ? val(id) : (cur === null || cur === undefined ? '' : cur);
      Sync.queue('saveScore', { match_id: mid, home_score: pick('hs-' + mid, m.home_score), away_score: pick('as-' + mid, m.away_score),
        home_pk: pick('hp-' + mid, m.home_pk), away_pk: pick('ap-' + mid, m.away_pk) }, 'スコアを保存しました');
    },
    setYoutube(mid) {
      const url = val('yt-' + mid);
      if (url && !/^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//.test(url)) return alert('YouTubeのURL（https://youtu.be/… など）を入れてください');
      Sync.queue('setYoutube', { match_id: mid, url: url }, '動画リンクを保存しました');
    },

    // --- 管理：お金 ---
    saveLedger() {
      const entry = { id: Logic.newId_('L'), date: val('lg-date'), kind: val('lg-kind') === 'in' ? 'in' : 'out', category: val('lg-cat') || 'その他', amount: val('lg-amount'), note: val('lg-note') };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return alert('日付を入力してください');
      if (!(parseInt(entry.amount, 10) > 0)) return alert('金額を入力してください');
      Sync.queue('saveLedger', { entry: entry }, '記録しました');
    },
    deleteLedger(id) { if (confirm('この記録を削除しますか？')) Sync.queue('deleteLedger', { id: id }, '削除しました'); },

    // --- 管理：メンバー ---
    addMember() {
      const name = val('am-name');
      if (!name) return alert('名前を入力してください');
      if (D().members.some(m => m.name === name)) return alert('同じ名前のメンバーがいます');
      Sync.queue('addMember', { id: Logic.newId_('M'), name: name, gender: val('am-gender') === '女' ? '女' : '男', level: val('am-level') }, '追加しました');
    },
    updateMember(id, patch) { Sync.queue('updateMember', { member_id: id, patch: patch }, '保存しました'); },
    renameMember(id) {
      const m = memberOf(id);
      const name = prompt('新しい名前\n（名前はログインに使うので、本人は次から新しい名前でログインします。パスワードはそのままです）', m.name);
      if (name && name.trim() !== m.name) {
        if (D().members.some(x => x.name === name.trim() && x.id !== id)) return alert('同じ名前のメンバーがいます');
        Sync.queue('updateMember', { member_id: id, patch: { name: name.trim() } }, '名前を変更しました。次からは新しい名前でログインします');
      }
    },
    resetPassword(id) {
      if (confirm(memberOf(id).name + ' さんのパスワードを消します。本人は名前だけ（パスワード空欄）でログインして、設定画面で新しいパスワードを決められます。よろしいですか？')) actNow('resetPassword', { member_id: id }, 'リセットしました');
    },
    setRole(id, role) { actNow('setRole', { member_id: id, role: role }, role === 'admin' ? '管理者にしました' : '管理者を外しました'); },
    transferOwner(id) {
      if (confirm(memberOf(id).name + ' さんにオーナーを譲渡します。あなたは管理者になります。よろしいですか？')) actNow('transferOwner', { member_id: id }, '譲渡しました');
    },
    mergeMembers() {
      const from = val('mg-from'), into = val('mg-into');
      if (from === into) return alert('違うメンバーを選んでください');
      if (confirm('「' + memberOf(from).name + '」の記録を「' + memberOf(into).name + '」に移して、「' + memberOf(from).name + '」を削除します。元に戻せません。よろしいですか？')) {
        actNow('mergeMembers', { from_id: from, into_id: into }, '統合しました');
      }
    },

    // --- 管理：設定 ---
    saveSettings() {
      Sync.queue('saveSettings', { settings: { club_name: val('st-name'), default_fee: val('st-fee'), opening_balance: val('st-open'), bib_colors: val('st-bibs').split('\n') } }, '保存しました');
    },
    addTitleRow() { document.getElementById('titles-box').insertAdjacentHTML('beforeend', titleRow('', '')); },
    saveTitles() {
      const titles = Array.from(document.querySelectorAll('.title-row')).map(r => ({ title: r.querySelector('.tt-name').value, fee: r.querySelector('.tt-fee').value }));
      Sync.queue('saveTitles', { titles: titles }, '役職を保存しました');
    },
  };

  // ===================================================================
  //  起動
  // ===================================================================
  (async function init() {
    if (!GAS_URL || GAS_URL.indexOf('XXXX') !== -1) {
      $('#app').innerHTML = '<div class="card">config.js に GAS のURLを設定してください。</div>';
      return;
    }
    // パスワード再設定メールのリンクから開いたとき：合言葉を読み取り、アドレス欄からは消しておく
    const rs = new URLSearchParams(location.search).get('reset');
    if (rs) {
      S.resetToken = rs; S.authMode = 'reset';
      S.token = ''; localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(LOGIN_DAY_KEY);
      try { history.replaceState(null, '', location.pathname); } catch (e) { /* 消せなくても動く */ }
    }
    // 日付が変わっていたら、ログインをやり直してもらう（サーバー側でも翌0時で期限切れになる）
    if (S.token && localStorage.getItem(LOGIN_DAY_KEY) !== todayStr()) {
      S.token = '';
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(LOGIN_DAY_KEY);
    }
    if (S.token) {
      try { S.data = await api('bootstrap'); Push.link(); } catch (e) { /* トークン切れならログイン画面へ */ }
    }
    if (S.data) {
      // 前回送り切れなかった操作があれば、手元に反映してから送る
      Sync.load();
      Sync.ops.forEach(o => { try { if (LOCAL[o.action]) LOCAL[o.action](S.data, o); } catch (e) { /* 送れば正しくなる */ } });
      if (Sync.ops.length) Sync.schedule(500);
    }
    if (!S.data) await loadPublic();
    render();
    Sync.badge();
    Push.init();
  })();

  // 開きっぱなしで日をまたいだ場合も、画面に戻ってきたときに確認する
  function checkDayChange() {
    if (S.token && localStorage.getItem(LOGIN_DAY_KEY) !== todayStr()) {
      clearLogin();
      toast('日付が変わったので、もう一度ログインしてください');
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkDayChange();
    else if (Sync.ops.length) Sync.flush(); // 別のアプリに切り替えたら、すぐ送る
  });
  window.addEventListener('pagehide', () => Sync.beacon()); // 閉じるときは返事を待たずに送る

  // 当日、チーム発表後のマイページを開いている間は30秒ごとに自動で更新（試合中のスコアを追いかけるため）
  setInterval(async () => {
    if (document.hidden || !S.token || !S.data || S.page !== 'home' || S.homeView === 'settings' || S.avatarEdit) return;
    if (Sync.ops.length || Sync.busy) return; // 送信待ちがあるときは、送ったときに最新になる
    const ev = D().events.find(e => e.date === todayStr());
    const mine = ev && myAttendance(ev.id);
    if (!ev || !isPublished(ev) || !mine || mine.status !== 'yes') return;
    try {
      const data = await api('bootstrap', {}, true);
      if (S.page === 'home' && S.homeView !== 'settings' && !S.avatarEdit && !Sync.ops.length) { S.data = data; requestRender(); }
    } catch (e) { /* 通信できなければ次の機会に */ }
  }, 30000);
  window.addEventListener('focus', checkDayChange);
})();
