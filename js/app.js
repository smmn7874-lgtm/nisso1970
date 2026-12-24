/* =========================================================
   app.js — 生産数記録アプリ本体
   依存: api.js (window.ProdApi), Chart.js (任意)
   ========================================================= */
(function () {
  'use strict';

  var API = window.ProdApi;
  var T_LOG = API.TABLES.logs;
  var T_PROD = API.TABLES.products;
  var T_TARGET = 'product_targets';
  var PAGE_SIZE = 50;

  /* ---------- 状態 ---------- */
  var state = {
    records: [],
    products: [],
    targets: [],
    targetsOk: false,
    product: '',        // 入力画面で選択中の品名（品名マスタの code）
    loadError: false,
    filtered: [],
    shown: PAGE_SIZE,
    rangeDays: 7,
    loaded: false,
    saving: false,
    refreshing: false,
    lastRefreshAt: 0,
    charts: {},
    toastTimer: null
  };

  /* ---------- 小道具 ---------- */
  var $ = function (id) { return document.getElementById(id); };

  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function num(value) {
    var n = Number(value);
    return isFinite(n) ? n : 0;
  }

  // 手入力の件数（仕込回数・生産数）を整数にする。全角数字は半角に直す。
  // 数字以外が含まれる場合は null（保存を止めるために使う）
  function parseCount(value) {
    var s = String(value === null || value === undefined ? '' : value).trim();
    s = s.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
    if (!/^\d+$/.test(s)) return null;
    return Number(s);
  }

  function fmt(value) {
    return num(value).toLocaleString('ja-JP');
  }

  function pct(part, whole) {
    if (!whole) return '—';
    return (part / whole * 100).toFixed(1) + '%';
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function shiftISO(isoDate, days) {
    var parts = isoDate.split('-');
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    d.setDate(d.getDate() + days);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  var WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

  function fmtDateJP(iso) {
    if (!iso) return '—';
    var parts = String(iso).slice(0, 10).split('-');
    if (parts.length !== 3) return esc(iso);
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return Number(parts[1]) + '/' + Number(parts[2]) + '(' + WEEKDAYS[d.getDay()] + ')';
  }

  function fmtDateFull(iso) {
    if (!iso) return '—';
    var parts = String(iso).slice(0, 10).split('-');
    if (parts.length !== 3) return iso;
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return parts[0] + '年' + Number(parts[1]) + '月' + Number(parts[2]) + '日（' + WEEKDAYS[d.getDay()] + '）';
  }

  // 休憩時間帯（分の0時起点）。この時間帯と重なる分だけ稼働時間から除外する
  // 12:00〜13:00 → 720〜780分
  var BREAK_START = 12 * 60;
  var BREAK_END = 13 * 60;

  // 開始〜終了の経過時間（分）。休憩は差し引かない。不正なら null
  function elapsedMinutes(start, end) {
    if (!start || !end) return null;
    var s = start.split(':');
    var e = end.split(':');
    if (s.length < 2 || e.length < 2) return null;
    var sm = Number(s[0]) * 60 + Number(s[1]);
    var em = Number(e[0]) * 60 + Number(e[1]);
    if (em < sm) em += 24 * 60;
    var diff = em - sm;
    if (diff <= 0) return null;
    return diff;
  }

  // 休憩時間帯（12:00〜13:00）と開始〜終了の重なり（分）。日跨ぎ（+24時間）の分も確認する
  function breakOverlapMinutes(start, end) {
    var s = start.split(':');
    var e = end.split(':');
    var sm = Number(s[0]) * 60 + Number(s[1]);
    var em = Number(e[0]) * 60 + Number(e[1]);
    if (em < sm) em += 24 * 60;
    var overlap = 0;
    [0, 24 * 60].forEach(function (offset) {
      var from = Math.max(sm, BREAK_START + offset);
      var to = Math.min(em, BREAK_END + offset);
      if (to > from) overlap += to - from;
    });
    return overlap;
  }

  // 稼働時間（分）＝ 経過時間 − 休憩時間帯（12:00〜13:00）と重なる分。
  // 除外後に0分以下になる場合は null
  function workHours(start, end) {
    var elapsed = elapsedMinutes(start, end);
    if (elapsed === null) return null;
    var net = elapsed - breakOverlapMinutes(start, end);
    return net > 0 ? net : null;
  }

  function hoursLabel(minutes) {
    if (minutes === null) return '—';
    var h = Math.floor(minutes / 60);
    var m = minutes % 60;
    return h + '時間' + (m ? pad2(m) + '分' : '');
  }

  function toast(message, kind) {
    var el = $('toast');
    el.textContent = message;
    el.className = 'toast is-show' + (kind ? ' is-' + kind : '');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      el.className = 'toast';
    }, 3400);
  }

  function showFormError(message) {
    var el = $('formError');
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = message;
    el.hidden = false;
  }

  /* ---------- 確認ダイアログ ---------- */
  var dialogResolve = null;

  function askConfirm(opts) {
    var dialog = $('confirmDialog');
    $('confirmTitle').textContent = opts.title || '確認';
    $('confirmBody').textContent = opts.body || '';
    $('confirmOk').textContent = opts.okLabel || 'OK';
    $('confirmOk').className = opts.danger === false ? 'primary-btn' : 'danger-btn';

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
      return new Promise(function (resolve) {
        dialogResolve = resolve;
      });
    }
    // フォールバック
    return Promise.resolve(window.confirm((opts.title || '') + '\n' + (opts.body || '')));
  }

  function closeConfirm(result) {
    var dialog = $('confirmDialog');
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    if (dialogResolve) {
      dialogResolve(result);
      dialogResolve = null;
    }
  }

  /* ---------- 記録削除のパスコード ---------- */
  // パスコードそのものは保存しない。入力値の SHA-256（16進）と比べる。
  // 注意：画面のプログラムはブラウザで読めるため、誤操作の防止が目的（悪意のある操作を完全には防げない）。
  var DELETE_PASSCODE_SHA256 = 'ad1f3889d0032e7c2791053060e4c044837353325fbd42cdeeef65638ed31c2a';

  function sha256Hex(text) {
    return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    });
  }

  // パスコードが正しければ true、キャンセルなら false を返す（違う場合は入力し直せる）
  function askPasscode() {
    var dialog = $('passDialog');
    var form = $('passForm');
    var input = $('passInput');
    var err = $('passError');
    var cancelBtn = $('passCancel');

    if (!window.crypto || !window.crypto.subtle) {
      toast('この接続ではパスコードを確認できないため削除できません（https で開いてください）', 'error');
      return Promise.resolve(false);
    }

    // ダイアログが使えない環境では、簡易的に入力欄を出す
    if (!dialog || typeof dialog.showModal !== 'function') {
      var entered = window.prompt('記録を削除するにはパスコードを入力してください');
      if (entered === null) return Promise.resolve(false);
      return sha256Hex(entered.trim()).then(function (h) { return h === DELETE_PASSCODE_SHA256; });
    }

    input.value = '';
    err.hidden = true;

    return new Promise(function (resolve) {
      function finish(result) {
        form.removeEventListener('submit', onSubmit);
        cancelBtn.removeEventListener('click', onCancel);
        dialog.removeEventListener('cancel', onCancel);
        if (dialog.open) dialog.close();
        resolve(result);
      }
      function onCancel(event) {
        if (event) event.preventDefault();
        finish(false);
      }
      function onSubmit(event) {
        event.preventDefault();
        sha256Hex(input.value.trim()).then(function (h) {
          if (h === DELETE_PASSCODE_SHA256) {
            finish(true);
          } else {
            err.textContent = 'パスコードが違います。';
            err.hidden = false;
            input.select();
          }
        }, function () {
          err.textContent = 'パスコードを確認できませんでした。';
          err.hidden = false;
        });
      }

      form.addEventListener('submit', onSubmit);
      cancelBtn.addEventListener('click', onCancel);
      dialog.addEventListener('cancel', onCancel);
      dialog.showModal();
      input.focus();
    });
  }

  /* ---------- 画面切り替え ---------- */
  var VIEWS = ['home', 'entry', 'records', 'analytics', 'master', 'target'];

  function switchView(name, options) {
    var opts = options || {};
    if (VIEWS.indexOf(name) === -1) name = 'home';
    var target = 'view-' + name;
    Array.prototype.forEach.call(document.querySelectorAll('.view'), function (view) {
      var on = view.id === target;
      view.hidden = !on;
      view.classList.toggle('is-active', on);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
      var on = tab.dataset.view === name;
      tab.classList.toggle('is-active', on);
      if (on) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });
    if (!opts.keepScroll) window.scrollTo({ top: 0, behavior: 'smooth' });

    // URLハッシュに同期（リロード・共有・戻るボタンで同じ画面を開ける）
    if (!opts.skipHash) {
      var hash = name === 'home' ? location.pathname + location.search : '#' + name;
      if (location.hash !== (name === 'home' ? '' : '#' + name)) {
        try {
          history.replaceState(null, '', hash);
        } catch (historyError) {
          /* file:// などで失敗しても致命的ではない */
        }
      }
    }

    if (name === 'analytics') renderAnalytics();
    if (name === 'records') renderRecords();
    if (name === 'master') renderMaster();
    if (name === 'target') renderTargetPanel();
  }

  function viewFromHash() {
    var name = String(location.hash || '').replace('#', '').trim();
    return VIEWS.indexOf(name) === -1 ? 'home' : name;
  }

  /* ---------- セグメント ---------- */
  // ライン・工程の正規の選択肢
  var LINE_OPTIONS = ['包装機', '手詰め', '液物', 'その他'];

  function clearLegacySegs(group) {
    Array.prototype.forEach.call(group.querySelectorAll('.seg[data-legacy="1"]'), function (b) {
      b.remove();
    });
  }

  function bindSegmented(groupId, hiddenId, onChange) {
    var group = $(groupId);
    var hidden = $(hiddenId);
    if (!group || !hidden) return;
    group.addEventListener('click', function (event) {
      var btn = event.target.closest('.seg');
      if (!btn || !group.contains(btn)) return;
      // 旧い値を示す一時ボタンは、別の選択肢を選んだ時点で役目を終える
      if (!btn.dataset.legacy) clearLegacySegs(group);
      Array.prototype.forEach.call(group.querySelectorAll('.seg'), function (b) {
        b.classList.toggle('is-active', b === btn);
      });
      hidden.value = btn.dataset.value;
      if (onChange) onChange(btn.dataset.value);
    });
  }

  function setSegmented(groupId, hiddenId, value) {
    var group = $(groupId);
    var hidden = $(hiddenId);
    if (!group || !hidden) return;
    hidden.value = value;
    var matc
