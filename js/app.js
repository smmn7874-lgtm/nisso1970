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

    // URLハッシュに同期（リロード・共有で同じ画面を開ける）。
    // 画面を切り替えた時は履歴に1件積むので、ブラウザ／スマホの「戻る」で前の画面に戻れる。
    // 戻る操作で移動した時（skipHash）は履歴を増やさない。
    if (!opts.skipHash) {
      var hash = name === 'home' ? location.pathname + location.search : '#' + name;
      if (location.hash !== (name === 'home' ? '' : '#' + name)) {
        try {
          if (opts.replaceHistory) history.replaceState({ app: true }, '', hash);
          else history.pushState({ app: true }, '', hash);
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
    var matched = false;
    Array.prototype.forEach.call(group.querySelectorAll('.seg'), function (b) {
      var on = b.dataset.value === value;
      if (on) matched = true;
      b.classList.toggle('is-active', on);
    });

    // 選択肢を変更する前の古い値（例: Aライン）が残っている記録を編集する場合、
    // 値を勝手に書き換えず、その値を示すボタンを一時的に追加して表示する。
    clearLegacySegs(group);
    if (!matched && value) {
      var legacy = document.createElement('button');
      legacy.type = 'button';
      legacy.className = 'seg is-active seg-legacy';
      legacy.dataset.value = value;
      legacy.dataset.legacy = '1';
      legacy.textContent = value;
      legacy.title = '現在の選択肢にはありません（過去の値）';
      legacy.setAttribute('aria-label', value + '（現在の選択肢にはありません）');
      group.appendChild(legacy);
    }
  }

  /* ---------- 複数選択（作業者名） ---------- */
  // 作業者名は複数人を選べる。保存形式は「水口,飯塚」のようなカンマ区切りの文字列（operator 欄）。
  // 単一の値だけの旧い記録（「水口」など）もそのまま読める。
  function splitNames(value) {
    if (!value) return [];
    return String(value).split(/[,、，\/・\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  // 画面・CSV表示用（「水口・飯塚」）
  function displayNames(value) {
    return splitNames(value).join('・');
  }

  function readMultiValue(group) {
    var values = [];
    Array.prototype.forEach.call(group.querySelectorAll('.seg.is-active'), function (b) {
      values.push(b.dataset.value);
    });
    return values.join(',');
  }

  function bindMultiSegmented(groupId, hiddenId, onChange) {
    var group = $(groupId);
    var hidden = $(hiddenId);
    if (!group || !hidden) return;
    group.addEventListener('click', function (event) {
      var btn = event.target.closest('.seg');
      if (!btn || !group.contains(btn)) return;
      var on = !btn.classList.contains('is-active');
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      // 過去の値を示す一時ボタンは、外した時点で役目を終える
      if (!on && btn.dataset.legacy === '1') btn.remove();
      hidden.value = readMultiValue(group);
      if (onChange) onChange(hidden.value);
    });
  }

  function setMultiSegmented(groupId, hiddenId, value) {
    var group = $(groupId);
    var hidden = $(hiddenId);
    if (!group || !hidden) return;
    var names = splitNames(value);
    hidden.value = names.join(',');

    clearLegacySegs(group);
    var known = {};
    Array.prototype.forEach.call(group.querySelectorAll('.seg'), function (b) {
      var on = names.indexOf(b.dataset.value) !== -1;
      known[b.dataset.value] = true;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    // 選択肢にない過去の作業者名は、一時ボタンとして表示する（値は書き換えない）
    names.forEach(function (name) {
      if (known[name]) return;
      var legacy = document.createElement('button');
      legacy.type = 'button';
      legacy.className = 'seg is-active seg-legacy';
      legacy.dataset.value = name;
      legacy.dataset.legacy = '1';
      legacy.textContent = name;
      legacy.title = '現在の選択肢にはありません（過去の値）';
      legacy.setAttribute('aria-pressed', 'true');
      group.appendChild(legacy);
    });
  }

  // 値が入っているか（0 は有効な値として扱う）
  function hasValue(v) {
    return v !== undefined && v !== null && v !== '';
  }

  /* ---------- 品番マスタ参照 ---------- */
  function findProduct(code) {
    if (!code) return null;
    for (var i = 0; i < state.products.length; i += 1) {
      if (state.products[i].code === code) return state.products[i];
    }
    return null;
  }

  // 品名の表示名。品名マスタの品名をそのまま使う（マスタに無い場合は保存されている値）
  function productLabel(code) {
    var p = findProduct(code);
    if (p && p.name) return String(p.name);
    return code ? String(code) : '—';
  }

  // 記録1件の生産数。quantity 導入前の記録は 良品数+不良数 を生産数として扱う
  function recordQty(r) {
    // quantity が保存されていれば、0 でもその値を正とする
    if (hasValue(r.quantity)) return num(r.quantity);
    return num(r.good_qty) + num(r.defect_qty);
  }

  /* ---------- 品名の選択（プルダウン） ---------- */
  // 品名マスタ（有効なもの）をプルダウンの選択肢にする（表示は品名、保存は品番）
  // 現在選択中の生産ライン（ボタンの選択値）
  function currentLine() {
    var el = $('line');
    return el ? el.value : '';
  }

  function renderProductList() {
    var sel = $('productSelect');
    if (!sel) return;
    var selected = state.product;
    var line = currentLine();
    // 品名マスタの「生産ライン」が、選択中の生産ラインと一致する有効な品名だけを表示する
    var active = state.products.filter(function (p) {
      return p.active !== false && (p.line || '') === line;
    });
    var known = active.some(function (p) { return p.code === selected; });
    var anyActive = state.products.some(function (p) { return p.active !== false; });

    var placeholder = '品名を選択してください';
    if (!active.length && !selected) {
      if (state.loadError) placeholder = '品名マスタを読み込めませんでした';
      else if (!state.loaded) placeholder = 'マスタを読み込み中…';
      else if (!anyActive) placeholder = '品名マスタが未登録です（「マスタ」タブで登録）';
      else placeholder = '「' + line + '」の品名がマスタにありません（マスタで生産ラインを設定）';
    }
    var html = '<option value="">' + esc(placeholder) + '</option>';

    // 編集中の記録の品名が、現在の生産ラインの一覧に無い場合は値を書き換えず残す
    if (selected && !known) {
      var inMaster = findProduct(selected);
      var note = inMaster
        ? '（この生産ラインの品名ではありません）'
        : '（マスタにない品名）';
      html += '<option value="' + esc(selected) + '" data-legacy="1">' +
        esc(productLabel(selected)) + note + '</option>';
    }

    active.forEach(function (p) {
      html += '<option value="' + esc(p.code) + '">' + esc(p.name || p.code) + '</option>';
    });

    sel.innerHTML = html;
    sel.value = selected || '';
    updateProductHint();
  }

  function selectProduct(code) {
    state.product = code || '';
    var sel = $('productSelect');
    if (sel) {
      // マスタに無い旧い品名の選択肢は、別の品名を選んだ時点で役目を終える
      Array.prototype.slice.call(sel.querySelectorAll('option[data-legacy="1"]')).forEach(function (opt) {
        if (opt.value !== state.product) opt.remove();
      });
      sel.value = state.product;
    }
    updateProductHint();
  }

  function currentProductCode() {
    return state.product || '';
  }

  function updateProductHint() {
    var code = currentProductCode();

    var picked = $('productPicked');
    picked.textContent = code ? productLabel(code) : '未選択';
    picked.classList.toggle('is-set', !!code);

    // 品名が未選択（案内文を表示中）の時は、他の入力欄の案内文と同じ薄い色にする
    var sel = $('productSelect');
    if (sel) sel.classList.toggle('is-placeholder', !sel.value);

    updateQtySummary();
  }

  // 編集時に、選択中の品名の欄までスクロールする（欄が無い・画面外でも例外にしない）
  function scrollToSelectedProduct() {
    var sel = $('productSelect');
    if (!sel || typeof sel.scrollIntoView !== 'function') return;
    try {
      sel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {
      sel.scrollIntoView();
    }
  }

  /* ---------- 時刻（1時間単位） ---------- */
  // 開始・終了時刻の選択肢を 00:00〜23:00 の1時間単位で作る
  function fillHourOptions() {
    ['startTime', 'endTime'].forEach(function (id) {
      var sel = $(id);
      if (!sel) return;
      var html = '<option value="">--:--</option>';
      for (var h = 0; h < 24; h += 1) {
        var v = pad2(h) + ':00';
        html += '<option value="' + v + '">' + v + '</option>';
      }
      sel.innerHTML = html;
    });
  }

  // 1時間単位以外の既存の時刻（旧データ：例 08:30）は消さず、「（旧）」付きの選択肢として表示する
  function setTimeValue(id, value) {
    var sel = $(id);
    var v = value || '';
    var exists = Array.prototype.some.call(sel.options, function (o) { return o.value === v; });
    if (v && !exists) {
      var opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v + '（旧）';
      sel.appendChild(opt);
    }
    sel.value = v;
  }

  /* ---------- 稼働時間（自動計算） ---------- */
  function updateQtySummary() {
    var minutes = workHours($('startTime').value, $('endTime').value);
    $('workHours').value = minutes === null ? '' : hoursLabel(minutes);
  }

  /* ---------- フォーム ------------------------------------------------- */

  function resetForm(options) {
    var opts = options || {};
    $('recordId').value = '';
    $('editBanner').hidden = true;
    $('btnSave').querySelector('.btn-label').textContent = '記録を保存';

    $('workDate').value = opts.keepDate || $('workDate').value || todayISO();
    setSegmented('lineGroup', 'line', opts.line || '包装機');
    state.product = opts.product || '';
    renderProductList();
    setSegmented('prepStaffGroup', 'prepStaff', opts.prepStaff || '');
    // 仕込回数の初期値は空欄（連続入力の時だけ前回の値を引き継ぎます）
    $('roundNo').value = hasValue(opts.roundNo) ? String(opts.roundNo) : '';
    $('lot').value = '';
    if ($('quantity')) $('quantity').value = '';
    setMultiSegmented('operatorGroup', 'operator', opts.operator || '');
    setTimeValue('startTime', '');
    setTimeValue('endTime', '');
    $('note').value = '';
    setSegmented('statusGroup', 'status', '確定');
    showFormError('');
    updateQtySummary();
  }

  function fillForm(record) {
    $('recordId').value = record.id;
    $('editBanner').hidden = false;
    $('btnSave').querySelector('.btn-label').textContent = '変更を保存';

    $('workDate').value = record.work_date || todayISO();
    setSegmented('lineGroup', 'line', record.line || '包装機');
    state.product = record.product || '';
    renderProductList();
    setSegmented('prepStaffGroup', 'prepStaff', record.prep_staff || '');
    // 仕込回数が無い旧記録は空欄のまま表示（値を勝手に入れない）
    $('roundNo').value = hasValue(record.round_no) ? String(num(record.round_no)) : '';
    $('lot').value = record.lot || '';
    if ($('quantity')) $('quantity').value = String(recordQty(record));
    setMultiSegmented('operatorGroup', 'operator', record.operator || '');
    setTimeValue('startTime', record.start_time || '');
    setTimeValue('endTime', record.end_time || '');
    $('note').value = record.note || '';
    setSegmented('statusGroup', 'status', record.status || '確定');

    showFormError('');
    updateQtySummary();
    switchView('entry');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    scrollToSelectedProduct(); // 画面が表示されてから、選択中の品名までリストを送る
  }

  function collectForm() {
    var payload = {
      work_date: $('workDate').value,
      line: $('line').value,
      product: currentProductCode(),
      prep_staff: $('prepStaff').value.trim(),
      round_no: parseCount($('roundNo').value) || 0,
      lot: $('lot').value.trim(),
      operator: $('operator').value.trim(),
      start_time: $('startTime').value,
      end_time: $('endTime').value,
      note: $('note').value.trim(),
      status: $('status').value
    };

    // 生産数は、入力欄が画面にある場合だけ送る。
    // 欄が無いのに 0 を送ると、既存の記録を編集したときに保存済みの生産数を消してしまうため。
    var qtyInput = $('quantity');
    if (qtyInput) payload.quantity = parseCount(qtyInput.value) || 0;

    return payload;
  }

  function validateForm(payload) {
    if (!payload.work_date) return '稼働日を入力してください。';
    if (!payload.product) return '品名を選択してください。';
    if ($('roundNo')) {
      var rv = $('roundNo').value.trim();
      if (rv === '') return '仕込回数を入力してください（0 の場合は 0）。';
      if (parseCount(rv) === null) return '仕込回数は半角の数字で入力してください（0 も可）。';
    }
    if ($('quantity')) {
      var qv = $('quantity').value.trim();
      if (qv === '') return '生産数を入力してください（0 の場合は 0 と入力）。';
      if (parseCount(qv) === null) return '生産数は半角の数字で入力してください（0 も可）。';
    }
    if (!payload.operator) return '作業者名を選択してください。';
    if (payload.start_time && payload.end_time) {
      if (elapsedMinutes(payload.start_time, payload.end_time) === null) {
        return '終了時刻は開始時刻より後にしてください。';
      }
      if (workHours(payload.start_time, payload.end_time) === null) {
        return '12:00〜13:00は休憩のため稼働時間に含めません。除外すると稼働時間が0以下になるため、時刻を確認してください。';
      }
    }
    return '';
  }

  async function submitForm(event) {
    event.preventDefault();
    if (state.saving) return;

    var payload = collectForm();
    var problem = validateForm(payload);
    if (problem) {
      showFormError(problem);
      return;
    }
    showFormError('');

    var id = $('recordId').value;
    var btn = $('btnSave');
    var label = btn.querySelector('.btn-label');

    state.saving = true;
    btn.disabled = true;
    label.textContent = '保存中…';

    try {
      if (id) {
        // 部分更新にして、画面に無い旧項目（良品数・不良数など）の値を消さない
        await API.patch(T_LOG, id, payload);
        toast('記録を更新しました', 'success');
      } else {
        await API.create(T_LOG, payload);
        toast(payload.quantity === undefined ? '記録を保存しました' : fmt(payload.quantity) + '個を記録しました', 'success');
      }

      var keepDate = payload.work_date;
      var keepLine = payload.line;
      var keepOperator = payload.operator;
      var keepProduct = payload.product;
      var keepStaff = payload.prep_staff;
      var keepRound = payload.round_no;

      await refreshAll();

      // 連続入力しやすくするため、日付・ライン・品名・仕込担当者は保持して数量だけリセット
      resetForm({
        keepDate: keepDate,
        line: keepLine,
        operator: keepOperator,
        product: keepProduct,
        prepStaff: keepStaff,
        roundNo: keepRound
      });
      $('lot').value = '';
    } catch (error) {
      showFormError(error.message || '保存に失敗しました。');
      toast('保存に失敗しました', 'error');
    } finally {
      state.saving = false;
      btn.disabled = false;
      label.textContent = $('recordId').value ? '変更を保存' : '記録を保存';
    }
  }

  /* ---------- データ読み込み ------------------------------------------- */
  async function refreshAll() {
    var results = await Promise.all([
      API.listAll(T_LOG, { limit: 200, maxPages: 30, sort: '-work_date' }),
      API.listAll(T_PROD, { limit: 200, maxPages: 10 })
    ]);

    state.records = results[0] || [];
    state.products = results[1] || [];
    state.loaded = true;

    // 新しい順（同日はライン順）
    state.records.sort(function (a, b) {
      var d = String(b.work_date || '').localeCompare(String(a.work_date || ''));
      if (d !== 0) return d;
      return String(a.line || '').localeCompare(String(b.line || ''));
    });

    state.products.sort(function (a, b) {
      return String(a.code || '').localeCompare(String(b.code || ''));
    });

    state.loadError = false;
    renderProductList();
    renderLineFilterOptions();
    renderTodayPanel();
    renderRecords();
    renderMaster();
    if (!$('view-analytics').hidden) renderAnalytics();
    updateQtySummary();

    await loadTargets();
    // 目標の入力中は、入力値を消さないように再描画しない
    var typing = document.activeElement && (document.activeElement.id === 'targetQty' || document.activeElement.id === 'actualQty');
    if (!$('view-target').hidden && !typing) renderTargetPanel();
  }

  // 絞り込みのライン選択肢を組み立てる。
  // 正規の選択肢は常に表示し、選択肢変更前の旧い値がデータに残っていれば
  // 「（旧）」付きで追加して、過去の記録も絞り込めるようにする。
  function renderLineFilterOptions() {
    var select = $('filterLine');
    if (!select) return;
    var current = select.value;

    var present = {};
    state.records.forEach(function (r) {
      if (r.line) present[r.line] = (present[r.line] || 0) + 1;
    });

    var html = '<option value="">すべて</option>';
    LINE_OPTIONS.forEach(function (name) {
      html += '<option value="' + esc(name) + '">' + esc(name) +
        (present[name] ? '（' + present[name] + '件）' : '') + '</option>';
    });

    var legacy = Object.keys(present).filter(function (name) {
      return LINE_OPTIONS.indexOf(name) === -1;
    }).sort();

    legacy.forEach(function (name) {
      html += '<option value="' + esc(name) + '">' + esc(name) + '（旧・' + present[name] + '件）</option>';
    });

    select.innerHTML = html;

    // 選択中の値を維持（消えた値なら「すべて」に戻す）
    var stillThere = Array.prototype.some.call(select.options, function (o) {
      return o.value === current;
    });
    select.value = stillThere ? current : '';
  }

  /* ---------- 本日パネル ----------------------------------------------- */
  function renderTodayPanel() {
    var date = $('workDate').value || todayISO();
    $('todayPanelDate').textContent = fmtDateFull(date);
    $('todayLabel').textContent = fmtDateJP(todayISO());

    var rows = state.records.filter(function (r) { return r.work_date === date; });
    var qtyTotal = 0;
    rows.forEach(function (r) { qtyTotal += recordQty(r); });

    $('todayQty').textContent = fmt(qtyTotal);
    $('todayCount').textContent = fmt(rows.length);

    var listEl = $('todayList');
    if (!rows.length) {
      listEl.innerHTML = '<li class="empty-state">この日の記録はまだありません</li>';
      return;
    }

    listEl.innerHTML = rows.slice(0, 12).map(function (r) {
      var meta = [];
      if (r.prep_staff) meta.push('仕込 ' + r.prep_staff);
      if (hasValue(r.round_no)) meta.push(r.round_no + '回');
      if (r.operator) meta.push('作業 ' + displayNames(r.operator));
      return '<li>' +
        '<div>' +
          '<div class="tl-main">' + esc(productLabel(r.product)) + '</div>' +
          '<div class="tl-sub">' + esc(r.line || '—') + (meta.length ? ' ・ ' + esc(meta.join(' ・ ')) : '') + '</div>' +
        '</div>' +
        '<div class="tl-qty">' + fmt(recordQty(r)) + '個</div>' +
      '</li>';
    }).join('');
  }

  /* ---------- 記録一覧 ------------------------------------------------- */
  function applyFilters() {
    var from = $('filterFrom').value;
    var to = $('filterTo').value;
    var line = $('filterLine').value;
    var term = $('filterSearch').value.trim().toLowerCase();

    state.filtered = state.records.filter(function (r) {
      if (from && String(r.work_date || '') < from) return false;
      if (to && String(r.work_date || '') > to) return false;
      if (line && r.line !== line) return false;
      if (term) {
        var haystack = [
          r.product, r.lot, r.operator, r.prep_staff, r.note, r.line,
          (findProduct(r.product) || {}).name
        ].join(' ').toLowerCase();
        if (haystack.indexOf(term) === -1) return false;
      }
      return true;
    });
  }

  function renderRecords() {
    applyFilters();
    if (state.shown < PAGE_SIZE) state.shown = PAGE_SIZE;

    var rows = state.filtered;
    var total = 0;
    rows.forEach(function (r) { total += recordQty(r); });

    $('kpiTotal').textContent = fmt(total);
    $('kpiCount').textContent = fmt(rows.length);

    var body = $('recordsBody');
    var slice = rows.slice(0, state.shown);

    body.innerHTML = slice.map(function (r) {
      var isDraft = r.status === '仮入力';
      var name = productLabel(r.product);
      var meta = [];
      if (r.lot) meta.push('LOT ' + r.lot);
      return '<tr>' +
        '<td class="td-date">' + esc(fmtDateJP(r.work_date)) + '</td>' +
        '<td><span class="pill pill-line">' + esc(r.line || '—') + '</span></td>' +
        '<td><strong>' + esc(name) + '</strong>' +
          (meta.length ? '<div class="td-muted">' + esc(meta.join(' ・ ')) + '</div>' : '') + '</td>' +
        '<td class="num">' + (hasValue(r.round_no) ? esc(r.round_no) + '回' : '<span class="td-muted">—</span>') + '</td>' +
        '<td class="num td-qty">' + fmt(recordQty(r)) + '</td>' +
        '<td>' + esc(r.prep_staff || '—') + '</td>' +
        '<td>' + esc(displayNames(r.operator) || '—') + '</td>' +
        '<td><span class="pill ' + (isDraft ? 'pill-draft' : 'pill-confirmed') + '">' + esc(r.status || '確定') + '</span></td>' +
        '<td class="actions-col"><span class="row-actions">' +
          '<button type="button" class="icon-btn" data-action="edit" data-id="' + esc(r.id) + '">編集</button>' +
          '<button type="button" class="icon-btn is-danger" data-action="delete" data-id="' + esc(r.id) + '">削除</button>' +
        '</span></td>' +
      '</tr>';
    }).join('');

    $('recordsEmpty').hidden = rows.length > 0;
    $('recordsCountLabel').textContent = rows.length
      ? fmt(slice.length) + ' / ' + fmt(rows.length) + ' 件を表示'
      : '0 件';

    var more = $('btnLoadMore');
    more.hidden = slice.length >= rows.length;
  }

  async function handleRecordAction(event) {
    var btn = event.target.closest('[data-action]');
    if (!btn) return;
    var id = btn.dataset.id;
    var record = state.records.find(function (r) { return r.id === id; });
    if (!record) return;

    if (btn.dataset.action === 'edit') {
      fillForm(record);
      return;
    }

    if (btn.dataset.action === 'delete') {
      var ok = await askConfirm({
        title: '記録を削除しますか？',
        body: fmtDateJP(record.work_date) + ' ' + (record.line || '') + ' / ' +
              productLabel(record.product) + '（生産数 ' + fmt(recordQty(record)) + '個）を削除します。この操作は元に戻せません。',
        okLabel: '削除する'
      });
      if (!ok) return;

      // 削除の前にパスコードを確認する（誤操作の防止）
      var passed = await askPasscode();
      if (!passed) {
        toast('パスコードが確認できなかったため、削除しませんでした', 'error');
        return;
      }

      btn.disabled = true;
      try {
        await API.remove(T_LOG, id);
        toast('記録を削除しました', 'success');
        await refreshAll();
      } catch (error) {
        toast(error.message || '削除に失敗しました', 'error');
        btn.disabled = false;
      }
    }
  }

  /* ---------- CSV 出力 ------------------------------------------------- */
  function csvCell(value) {
    var s = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function exportCsv() {
    var rows = state.filtered.length ? state.filtered : state.records;
    downloadRecordsCsv(rows, '生産数記録_' + todayISO().replace(/-/g, ''));
  }

  // 記録をCSV（記録1件につき1行）にしてダウンロードする。記録一覧と集計で共通
  function downloadRecordsCsv(rows, baseName) {
    if (!rows.length) {
      toast('出力できる記録がありません', 'error');
      return;
    }

    var header = [
      '稼働日', 'ライン', '品名', 'ロット', '仕込担当者', '仕込み回数', '生産数',
      '作業者', '開始時刻', '終了時刻', '稼働時間', '状態', '備考'
    ];

    var lines = [header.map(csvCell).join(',')];

    rows.forEach(function (r) {
      var minutes = workHours(r.start_time, r.end_time);
      // 稼働時間は作業者の人数分を合計した延べ時間（例：8時間×3人＝24.00）。
      // 作業者が未入力の記録は人数を1として扱う
      var workerCount = Math.max(splitNames(r.operator).length, 1);
      var hours = minutes === null ? '' : (minutes / 60 * workerCount).toFixed(2);
      // 記録1件につき1行。作業者は1つのセルにまとめ（「水口・飯塚」）、
      // 生産数・仕込み回数は人数分に重複させない
      lines.push([
        r.work_date || '',
        r.line || '',
        productLabel(r.product),
        r.lot || '',
        r.prep_staff || '',
        num(r.round_no),
        recordQty(r),
        displayNames(r.operator) || '',
        r.start_time || '',
        r.end_time || '',
        hours,
        r.status || '',
        r.note || ''
      ].map(csvCell).join(','));
    });

    var csv = '\ufeff' + lines.join('\r\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = baseName + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast(rows.length + '件をCSV出力しました', 'success');
  }

  // 集計画面：表示中の期間の記録を、記録CSVと同じ形式で出力する
  function exportAnalyticsCsv() {
    var days = state.rangeDays;
    var rows = recordsInRange(days);
    if (!rows.length) {
      toast('出力できる記録がありません（' + rangeLabel(days) + '）', 'error');
      return;
    }
    downloadRecordsCsv(rows, '集計_' + rangeLabel(days) + '_' + todayISO().replace(/-/g, ''));
  }

  /* ---------- 生産目標のCSV出力 ----------------------------------------- */
  // 生産目標（product_targets）をCSV出力する。1行＝日付・ライン・品名・担当の1組（作業事故列を含む）
  // 出力月（input type="month"）を指定した場合はその月だけ、空欄の場合は全件を出力する。過去の月も指定できる。
  async function exportTargetCsv() {
    var month = ($('targetExportMonth').value || '').trim();
    if (month && !/^\d{4}-\d{2}$/.test(month)) {
      toast('出力する月を正しく選んでください', 'error');
      return;
    }
    // 担当（空欄＝全員）。担当の絞り込みは月の絞り込みと組み合わせて使う
    var staff = ($('targetExportStaff') ? $('targetExportStaff').value : '').trim();

    await loadTargets();
    if (!state.targetsOk) {
      toast('目標の読み込みに失敗したためCSVを出力できません', 'error');
      return;
    }
    var rows = state.targets.filter(function (t) {
      if (month && String(t.work_date || '').indexOf(month + '-') !== 0) return false;
      if (staff && String(t.staff || '') !== staff) return false;
      return true;
    });
    if (!rows.length) {
      var scope = (month ? month.replace('-', '年') + '月' : '') + (staff ? staff + 'の' : '');
      toast((scope ? scope : '') + '生産目標はありません', 'error');
      return;
    }

    rows.sort(function (a, b) {
      return String(a.work_date || '').localeCompare(String(b.work_date || '')) ||
        String(a.line || '').localeCompare(String(b.line || ''), 'ja') ||
        productLabel(a.product).localeCompare(productLabel(b.product), 'ja') ||
        String(a.staff || '').localeCompare(String(b.staff || ''), 'ja');
    });

    var header = ['日付', '生産ライン', '作業事故', '品名', '担当', '目標', '実績', '達成率', '目標未達成の理由'];
    var lines = [header.map(csvCell).join(',')];

    rows.forEach(function (t) {
      var target = hasValue(t.target_qty) ? num(t.target_qty) : '';
      var actual = hasValue(t.actual_qty) ? num(t.actual_qty) : '';
      var rate = target !== '' && actual !== '' && target > 0 ? Math.round(actual / target * 100) + '%' : '';
      lines.push([
        t.work_date || '',
        t.line || '',
        t.has_work_accident === true ? 'あり' : 'なし',
        productLabel(t.product),
        t.staff || '',
        target,
        actual,
        rate,
        t.reason || ''
      ].map(csvCell).join(','));
    });

    var csv = '\ufeff' + lines.join('\r\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var stamp = month ? month.replace('-', '') : todayISO().replace(/-/g, '');
    a.href = url;
    a.download = '生産目標_' + (month ? month.replace('-', '') + '_' : '') + (staff ? staff + '_' : '') + stamp + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast(rows.length + '件の生産目標をCSV出力しました', 'success');
  }

  /* ---------- 集計 ----------------------------------------------------- */
  // 集計期間（日数）。1ヵ月=30日、1年=365日として換算する
  var DAILY_MAX_DAYS = 90;
  var RANGE_OPTIONS = [
    { days: 1, label: '1日' },
    { days: 7, label: '1週間' },
    { days: 30, label: '1ヵ月' },
    { days: 90, label: '3ヶ月' },
    { days: 180, label: '半年' },
    { days: 365, label: '1年' },
    { days: 730, label: '2年' },
    { days: 1095, label: '3年' }
  ];

  function rangeLabel(days) {
    for (var i = 0; i < RANGE_OPTIONS.length; i += 1) {
      if (RANGE_OPTIONS[i].days === days) return RANGE_OPTIONS[i].label;
    }
    return '直近' + days + '日';
  }

  function rangeStartISO(days) {
    return shiftISO(todayISO(), -(days - 1));
  }

  function recordsInRange(days) {
    var start = rangeStartISO(days);
    return state.records.filter(function (r) {
      var d = String(r.work_date || '');
      return d >= start && d <= todayISO();
    });
  }

  function destroyChart(key) {
    if (state.charts[key]) {
      state.charts[key].destroy();
      delete state.charts[key];
    }
  }

  function chartReady() {
    return typeof window.Chart !== 'undefined';
  }

  function renderAnalytics() {
    var days = state.rangeDays;
    var rows = recordsInRange(days);

    renderProductSummary(rows);

    if (!chartReady()) return;

    if (window.Chart) {
      window.Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
      window.Chart.defaults.color = '#5b6b7d';
      window.Chart.defaults.font.size = 12;
    }

    /* --- 日別（90日以下）／月別（91日以上）--- */
    var monthly = days > DAILY_MAX_DAYS;
    var bucketMap = {};
    var labels = [];
    var shortLabels = [];
    if (monthly) {
      // 開始月から今月まで、月ごとに集計
      var startYm = rangeStartISO(days).slice(0, 7);
      var endYm = todayISO().slice(0, 7);
      var cur = startYm;
      while (cur <= endYm) {
        bucketMap[cur] = 0;
        labels.push(cur);
        shortLabels.push(cur.slice(0, 4) + '年' + Number(cur.slice(5, 7)) + '月');
        var cy = Number(cur.slice(0, 4));
        var cm = Number(cur.slice(5, 7)) + 1;
        if (cm > 12) { cy += 1; cm = 1; }
        cur = cy + '-' + (cm < 10 ? '0' + cm : String(cm));
      }
      rows.forEach(function (r) {
        var key = String(r.work_date || '').slice(0, 7);
        if (bucketMap[key] === undefined) return;
        bucketMap[key] += recordQty(r);
      });
    } else {
      for (var i = days - 1; i >= 0; i -= 1) {
        var iso = shiftISO(todayISO(), -i);
        bucketMap[iso] = 0;
        labels.push(iso);
        shortLabels.push(fmtDateJP(iso));
      }
      rows.forEach(function (r) {
        if (bucketMap[r.work_date] === undefined) return;
        bucketMap[r.work_date] += recordQty(r);
      });
    }
    var qtyData = labels.map(function (k) { return bucketMap[k]; });

    var titleEl = $('dailyTitle');
    if (titleEl) titleEl.textContent = (monthly ? '月別の生産数' : '日別の生産数') + '（' + rangeLabel(days) + '）';

    destroyChart('daily');
    state.charts.daily = new window.Chart($('chartDaily'), {
      type: 'bar',
      data: {
        labels: shortLabels,
        datasets: [
          { label: '生産数', data: qtyData, backgroundColor: '#0f5f9c', borderRadius: 4 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function (ctx) { return ctx.dataset.label + ': ' + fmt(ctx.parsed.y) + '個'; }
            }
          }
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxRotation: 60, autoSkip: true } },
          y: { beginAtZero: true, grid: { color: '#eef2f6' }, ticks: { callback: function (v) { return fmt(v); } } }
        }
      }
    });

    /* --- ライン別ドーナツ --- */
    var lineMap = {};
    rows.forEach(function (r) {
      var key = r.line || '未設定';
      lineMap[key] = (lineMap[key] || 0) + recordQty(r);
    });
    var lineKeys = Object.keys(lineMap).filter(function (k) { return lineMap[k] > 0; });
    var palette = ['#0f5f9c', '#0f7a55', '#b46b00', '#6b5bb5', '#c0392b', '#0d8b9c'];

    destroyChart('line');
    state.charts.line = new window.Chart($('chartLine'), {
      type: 'doughnut',
      data: {
        labels: lineKeys.length ? lineKeys : ['データなし'],
        datasets: [{
          data: lineKeys.length ? lineKeys.map(function (k) { return lineMap[k]; }) : [1],
          backgroundColor: lineKeys.length ? lineKeys.map(function (_, idx) { return palette[idx % palette.length]; }) : ['#e2e8ef'],
          borderWidth: 2,
          borderColor: '#fff'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '58%',
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 12, usePointStyle: true } },
          tooltip: {
            callbacks: {
              label: function (ctx) { return ctx.label + ': ' + fmt(ctx.parsed) + '個'; }
            }
          }
        }
      }
    });

  }

  // 品名別の実績。品名と生産ラインの組ごとに生産数を合計する（同じ品名でもラインが違えば別の行）
  function renderProductSummary(rows) {
    var map = {};
    rows.forEach(function (r) {
      var product = r.product || '（未設定）';
      var line = r.line || '';
      var key = product + '\u0001' + line;
      if (!map[key]) map[key] = { product: product, line: line, qty: 0 };
      map[key].qty += recordQty(r);
    });

    var keys = Object.keys(map).sort(function (a, b) {
      return map[b].qty - map[a].qty;
    });

    $('productSummaryBody').innerHTML = keys.map(function (key) {
      var item = map[key];

      return '<tr>' +
        '<td><strong>' + esc(productLabel(item.product)) + '</strong></td>' +
        '<td>' + (item.line ? esc(item.line) : '<span class="td-muted">—</span>') + '</td>' +
        '<td class="num td-qty">' + fmt(item.qty) + '</td>' +
      '</tr>';
    }).join('');

    $('summaryEmpty').hidden = keys.length > 0;
  }

  /* ---------- 品名マスタのCSV出力 --------------------------------------- */
  // 品名マスタを全件出力する。1行＝品番・生産ライン・品名・状態の1組（品名は登録どおりの表記）
  function exportMasterCsv() {
    var rows = state.products.slice();
    if (!rows.length) {
      toast('出力できる品名がありません', 'error');
      return;
    }

    var header = ['品番', '生産ライン', '品名', '状態'];
    var lines = [header.map(csvCell).join(',')];

    rows.forEach(function (p) {
      lines.push([
        p.code || '',
        p.line || '',
        p.name || '',
        p.active === false ? '無効' : '有効'
      ].map(csvCell).join(','));
    });

    var csv = '\ufeff' + lines.join('\r\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '品名マスタ_' + todayISO().replace(/-/g, '') + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast(rows.length + '件の品名をCSV出力しました', 'success');
  }

  /* ---------- マスタ --------------------------------------------------- */
  function renderMaster() {
    var body = $('masterBody');
    body.innerHTML = state.products.map(function (p) {
      var active = p.active !== false;
      return '<tr>' +
        '<td><strong>' + esc(p.code) + '</strong></td>' +
        '<td>' + (p.line ? esc(p.line) : '<span class="td-muted">—</span>') + '</td>' +
        '<td>' + (p.name ? esc(p.name) : '<span class="td-muted">—</span>') + '</td>' +
        '<td><span class="pill ' + (active ? 'pill-confirmed' : 'pill-draft') + '">' + (active ? '有効' : '無効') + '</span></td>' +
        '<td class="actions-col"><span class="row-actions">' +
          '<button type="button" class="icon-btn" data-master="edit" data-id="' + esc(p.id) + '">編集</button>' +
          '<button type="button" class="icon-btn" data-master="toggle" data-id="' + esc(p.id) + '">' + (active ? '無効化' : '有効化') + '</button>' +
          '<button type="button" class="icon-btn is-danger" data-master="delete" data-id="' + esc(p.id) + '">削除</button>' +
        '</span></td>' +
      '</tr>';
    }).join('');

    $('masterEmpty').hidden = state.products.length > 0;
  }

  function resetMasterForm() {
    $('masterId').value = '';
    $('mCode').value = '';
    $('mLine').value = '';
    $('mName').value = '';
    $('masterError').hidden = true;
    $('btnMasterSave').textContent = '品名を追加';
    $('btnMasterCancel').hidden = true;
  }

  async function submitMaster(event) {
    event.preventDefault();
    var id = $('masterId').value;
    var code = $('mCode').value.trim();
    var errEl = $('masterError');

    if (!code) {
      errEl.textContent = '品番（管理番号）は必須です。';
      errEl.hidden = false;
      $('mCode').focus();
      return;
    }
    var duplicate = state.products.some(function (p) {
      return p.code === code && p.id !== id;
    });
    if (duplicate) {
      errEl.textContent = 'この品番はすでに登録されています。';
      errEl.hidden = false;
      return;
    }
    errEl.hidden = true;

    var payload = {
      code: code,
      line: $('mLine').value,
      name: $('mName').value.trim(),
      active: true
    };

    var btn = $('btnMasterSave');
    btn.disabled = true;
    try {
      if (id) {
        var existing = state.products.find(function (p) { return p.id === id; });
        payload.active = existing ? existing.active !== false : true;
        // 部分更新（PATCH）にして、画面にない旧項目の既存値を消さない
        await API.patch(T_PROD, id, payload);
        toast('品名を更新しました', 'success');
      } else {
        await API.create(T_PROD, payload);
        toast('品名を追加しました', 'success');
      }
      resetMasterForm();
      await refreshAll();
    } catch (error) {
      errEl.textContent = error.message || '保存に失敗しました。';
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  async function handleMasterAction(event) {
    var btn = event.target.closest('[data-master]');
    if (!btn) return;
    var id = btn.dataset.id;
    var product = state.products.find(function (p) { return p.id === id; });
    if (!product) return;

    if (btn.dataset.master === 'edit') {
      // 編集もパスコードで保護する（誤操作・無断変更の防止）
      if (!(await askPasscode())) {
        toast('パスコードが確認できなかったため、編集できません', 'error');
        return;
      }
      $('masterId').value = product.id;
      $('mCode').value = product.code || '';
      $('mLine').value = product.line || '';
      $('mName').value = product.name || '';
      $('btnMasterSave').textContent = '変更を保存';
      $('btnMasterCancel').hidden = false;
      $('masterError').hidden = true;
      $('mCode').focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (btn.dataset.master === 'toggle') {
      var nextActive = product.active === false;
      if (!(await askPasscode())) {
        toast('パスコードが確認できなかったため、変更しませんでした', 'error');
        return;
      }
      btn.disabled = true;
      try {
        await API.patch(T_PROD, id, { active: nextActive });
        toast(nextActive ? '品番を有効化しました' : '品番を無効化しました', 'success');
        await refreshAll();
      } catch (error) {
        toast(error.message || '更新に失敗しました', 'error');
        btn.disabled = false;
      }
      return;
    }

    if (btn.dataset.master === 'delete') {
      var used = state.records.filter(function (r) { return r.product === product.code; }).length;
      var ok = await askConfirm({
        title: '品番を削除しますか？',
        body: product.code + ' をマスタから削除します。' +
              (used ? ' この品番の記録が ' + used + ' 件ありますが、記録は削除されません（目標達成率のみ計算されなくなります）。' : ''),
        okLabel: '削除する'
      });
      if (!ok) return;

      // 削除の前にパスコードを確認する（記録の削除と同じ扱い）
      if (!(await askPasscode())) {
        toast('パスコードが確認できなかったため、削除しませんでした', 'error');
        return;
      }

      btn.disabled = true;
      try {
        await API.remove(T_PROD, id);
        toast('品番を削除しました', 'success');
        await refreshAll();
      } catch (error) {
        toast(error.message || '削除に失敗しました', 'error');
        btn.disabled = false;
      }
    }
  }

  /* ---------- 接続状態 ------------------------------------------------- */
  function setConnState(kind, label) {
    var el = $('connState');
    el.dataset.state = kind;
    el.querySelector('.conn-text').textContent = label;
  }

  /* ---------- 共有データの再読み込み ----------------------------------- */
  // 記録はサーバー側に1つだけあり、同じURLを開いている全員（インストール版を含む）で共有される。
  // 他の人が入力した記録を見るため、アプリを開き直した時・通信が戻った時に最新を取り直す。
  async function refreshShared(options) {
    var opts = options || {};
    if (state.refreshing || state.saving) return;
    if (opts.throttle && Date.now() - state.lastRefreshAt < 15000) return;

    state.refreshing = true;
    var btn = $('btnRefresh');
    if (btn) btn.disabled = true;
    setConnState('loading', '更新中');
    try {
      await refreshAll();
      state.loadError = false;
      state.lastRefreshAt = Date.now();
      setConnState('ok', '接続OK');
      if (opts.toast) toast('最新のデータを読み込みました', 'success');
    } catch (error) {
      setConnState('error', 'オフライン');
      if (opts.toast) toast('データを更新できませんでした。' + (error.message || ''), 'error');
    } finally {
      state.refreshing = false;
      if (btn) btn.disabled = false;
    }
  }

  /* ---------- 個人生産目標 ---------------------------------------------- */
  // 目標・実績は手入力で保存する（品名ごとに1件・期間の指定なし）。
  // 記録からの自動計算は行わない。
  async function loadTargets() {
    try {
      state.targets = await API.listAll(T_TARGET, { limit: 200, maxPages: 10 });
      state.targetsOk = true;
    } catch (error) {
      // 目標テーブルが未公開の環境でも、品名・記録の読み込みは止めない。
      // 読み込めていない時は保存しない（重複して作らないため）
      state.targets = [];
      state.targetsOk = false;
    }
  }

  // 入力欄の現在の組（日付・ライン・品名・担当）
  function targetKey() {
    return {
      date: $('targetDate').value || todayISO(),
      line: $('targetLine').value,
      product: $('targetProduct').value,
      staff: $('targetStaff').value
    };
  }

  // 同じ日・ライン・品名・担当の組は1件（朝の目標と夕方の実績を同じ行に持つ）
  function findTarget(k) {
    var hit = null;
    state.targets.forEach(function (t) {
      if (!hit && t.work_date === k.date && t.line === k.line && t.product === k.product && t.staff === k.staff) hit = t;
    });
    return hit;
  }

  function renderTargetPanel() {
    if (!$('targetDate').value) $('targetDate').value = todayISO();
    renderTargetSelect();
    renderTargetTable();
  }

  // 生産目標の一覧表（新しい日付順）
  function renderTargetTable() {
    var body = $('targetBody');
    if (!body) return;
    // 一覧は直近1か月分だけ表示する（今日から1か月前の同じ日付以降）。CSVは全件のまま。
    var monthAgo = new Date();
    monthAgo.setMonth(monthAgo.getMonth() - 1);
    var since = monthAgo.getFullYear() + '-' + pad2(monthAgo.getMonth() + 1) + '-' + pad2(monthAgo.getDate());
    var rows = state.targets.filter(function (t) {
      return String(t.work_date || '') >= since;
    });
    rows.sort(function (a, b) {
      return String(b.work_date || '').localeCompare(String(a.work_date || '')) ||
        String(a.line || '').localeCompare(String(b.line || ''), 'ja') ||
        productLabel(a.product).localeCompare(productLabel(b.product), 'ja') ||
        String(a.staff || '').localeCompare(String(b.staff || ''), 'ja');
    });

    body.innerHTML = rows.map(function (t) {
      var target = hasValue(t.target_qty) ? num(t.target_qty) : null;
      var actual = hasValue(t.actual_qty) ? num(t.actual_qty) : null;
      var rate = target !== null && actual !== null && target > 0 ? Math.round(actual / target * 100) + '%' : '';
      return '<tr data-target-id="' + esc(t.id) + '" title="タップすると入力欄に読み込みます">' +
        '<td class="td-date">' + esc(fmtDateJP(t.work_date)) + '</td>' +
        '<td><span class="pill pill-line">' + esc(t.line || '—') + '</span></td>' +
        '<td>' + (t.has_work_accident === true ? '<span class="pill pill-accident">あり</span>' : '<span class="pill pill-safe">なし</span>') + '</td>' +
        '<td><strong>' + esc(productLabel(t.product)) + '</strong>' +
          (t.product ? '<div class="td-muted">品番 ' + esc(t.product) + '</div>' : '') + '</td>' +
        '<td class="num">' + (target !== null ? fmt(target) : '<span class="td-muted">—</span>') + '</td>' +
        '<td class="num td-qty">' + (actual !== null ? fmt(actual) : '<span class="td-muted">—</span>') + '</td>' +
        '<td class="num">' + (rate || '<span class="td-muted">—</span>') + '</td>' +
        '<td>' + esc(t.staff || '—') + '</td>' +
        '<td>' + esc(t.reason || '') + '</td>' +
        '<td class="actions-col"><span class="row-actions">' +
          '<button type="button" class="icon-btn" data-action="edit">編集</button>' +
          '<button type="button" class="icon-btn is-danger" data-action="delete">削除</button>' +
        '</span></td>' +
      '</tr>';
    }).join('');

    $('targetEmpty').hidden = rows.length > 0;
    $('targetCountLabel').textContent = fmt(rows.length) + ' 件';
  }

  // 一覧の行を入力欄に読み込む（日付・ライン・品名・担当を合わせ、目標・実績・理由を表示）
  function loadTargetRowToForm(id) {
    var t = state.targets.find(function (x) { return x.id === id; });
    if (!t) return;
    $('targetDate').value = t.work_date || todayISO();
    $('targetLine').value = t.line || '包装機';
    renderTargetSelect();
    $('targetProduct').value = t.product || '';
    $('targetStaff').value = t.staff || '';
    fillTargetInputs();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // 生産ラインを選ぶと、そのラインの有効な品名だけを品名のプルダウンに並べる
  function renderTargetSelect() {
    var line = $('targetLine').value;
    var select = $('targetProduct');
    var current = select.value;
    var list = state.products.filter(function (p) {
      return p.active !== false && (p.line || '') === line;
    });
    select.innerHTML = '<option value="">品名を選択してください</option>' + list.map(function (p) {
      return '<option value="' + esc(p.code) + '">' + esc(productLabel(p.code)) + '</option>';
    }).join('');
    select.value = list.some(function (p) { return p.code === current; }) ? current : '';
    fillTargetInputs();
  }

  // 選んだ組の保存済みの目標・実績を入力欄に表示（未登録なら空欄）
  function fillTargetInputs() {
    var k = targetKey();
    var t = k.product && k.staff ? findTarget(k) : null;
    $('targetQty').value = t && hasValue(t.target_qty) ? String(num(t.target_qty)) : '';
    $('actualQty').value = t && hasValue(t.actual_qty) ? String(num(t.actual_qty)) : '';
    $('targetReason').value = t && t.reason ? String(t.reason) : '';
    $('workAccident').value = t && t.has_work_accident === true ? 'あり' : 'なし';
  }

  // 朝の目標（target_qty）または夕方の実績（actual_qty）を1項目だけ保存する。
  // 同じ組の行があれば、その項目だけを PATCH で更新する（もう一方の項目は消さない）
  async function saveTargetField(field, btn) {
    var errEl = $('targetError');
    errEl.hidden = true;
    function showError(message) {
      errEl.textContent = message;
      errEl.hidden = false;
    }

    var isTarget = field === 'target_qty';
    var label = isTarget ? '目標' : '実績';
    var inputId = isTarget ? 'targetQty' : 'actualQty';
    var k = targetKey();
    if (!k.product) return showError('品名を選択してください。');
    if (!k.staff) return showError('担当を選択してください。');

    var raw = $(inputId).value.trim();
    if (raw === '') return showError(label + 'を入力してください。');
    var qty = parseCount(raw);
    if (qty === null) return showError(label + 'は数字で入力してください。');

    btn.disabled = true;
    try {
      // 別の端末で入力された分も含めて最新の組を確認してから保存する（重複して作らないため）
      await loadTargets();
      if (!state.targetsOk) {
        throw new Error('目標・実績の読み込みに失敗したため保存できません。「更新」を押してから、もう一度お試しください。');
      }
      // 未達成の理由は実績と一緒に保存する（空欄なら既存の理由を消さない）
      var reason = !isTarget ? $('targetReason').value.trim() : '';
      var existing = findTarget(k);
      if (existing) {
        var fields = {};
        fields[field] = qty;
        fields.has_work_accident = $('workAccident').value === 'あり';
        if (reason !== '') fields.reason = reason;
        await API.patch(T_TARGET, existing.id, fields);
      } else {
        var data = { work_date: k.date, line: k.line, product: k.product, staff: k.staff };
        data[field] = qty;
        data.has_work_accident = $('workAccident').value === 'あり';
        if (reason !== '') data.reason = reason;
        await API.create(T_TARGET, data);
      }
      toast(productLabel(k.product) + ' ' + k.staff + ' の' + label + 'を保存しました', 'success');
    } catch (error) {
      showError(error.message || '保存に失敗しました。');
    } finally {
      btn.disabled = false;
    }
    await loadTargets();
    fillTargetInputs();
    renderTargetTable();
  }

  // 一覧の操作：行をタップ・「編集」は入力欄へ読み込み、「削除」は確認とパスコードの後に削除
  async function handleTargetAction(event) {
    var row = event.target.closest('tr[data-target-id]');
    if (!row) return;
    var id = row.dataset.targetId;
    var btn = event.target.closest('[data-action]');

    if (!btn) {
      loadTargetRowToForm(id);
      return;
    }
    if (btn.dataset.action === 'edit') {
      loadTargetRowToForm(id);
      toast('入力欄に読み込みました。直したあと「目標を保存」または「実績を保存」を押してください', 'success');
      return;
    }
    if (btn.dataset.action === 'delete') {
      await deleteTarget(id, btn);
    }
  }

  // 生産目標を1件削除する（確認ダイアログ → パスコード → 削除）
  async function deleteTarget(id, btn) {
    var t = state.targets.find(function (x) { return x.id === id; });
    if (!t) return;

    var ok = await askConfirm({
      title: '生産目標を削除しますか？',
      body: fmtDateJP(t.work_date) + ' ' + (t.line || '') + ' / ' + productLabel(t.product) +
            ' / ' + (t.staff || '') + ' の目標・実績を削除します。この操作は元に戻せません。',
      okLabel: '削除する'
    });
    if (!ok) return;

    var passed = await askPasscode();
    if (!passed) {
      toast('パスコードが確認できなかったため、削除しませんでした', 'error');
      return;
    }

    btn.disabled = true;
    try {
      await API.remove(T_TARGET, id);
      toast('生産目標を削除しました', 'success');
    } catch (error) {
      toast(error.message || '削除に失敗しました', 'error');
      btn.disabled = false;
      return;
    }
    await loadTargets();
    fillTargetInputs();
    renderTargetTable();
  }

  function bindEvents() {
    // タブ
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
      tab.addEventListener('click', function () { switchView(tab.dataset.view); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-goto]'), function (btn) {
      btn.addEventListener('click', function () {
        // 「ホームへ戻る」はアプリ内の履歴を1つ戻す（戻る操作と同じ動きにする）
        if (btn.dataset.goto === 'home' && history.state && history.state.app && viewFromHash() !== 'home') {
          history.back();
          return;
        }
        switchView(btn.dataset.goto);
      });
    });

    // セグメント
    bindSegmented('lineGroup', 'line', function () {
      // 生産ラインを変えたら、選んでいた品名がそのラインの品名でなければ選択を外す
      var current = findProduct(state.product);
      if (current && (current.line || '') !== currentLine()) selectProduct('');
      renderProductList();
      updateQtySummary();
    });
    bindSegmented('statusGroup', 'status');
    bindSegmented('prepStaffGroup', 'prepStaff');
    bindMultiSegmented('operatorGroup', 'operator');

    // 日付
    $('btnToday').addEventListener('click', function () {
      $('workDate').value = todayISO();
      updateQtySummary();
      renderTodayPanel();
    });
    $('workDate').addEventListener('change', function () {
      renderTodayPanel();
      updateQtySummary();
    });

    // 品名（プルダウンから選択）
    $('productSelect').addEventListener('change', function (event) {
      selectProduct(event.target.value);
    });

    // カウンタ
    Array.prototype.forEach.call(document.querySelectorAll('.counter-btn'), function (btn) {
      btn.addEventListener('click', function () {
        var input = btn.parentElement.querySelector('.counter-input');
        var next = num(input.value) + Number(btn.dataset.step);
        input.value = String(Math.max(0, next));
        updateQtySummary();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('.counter-quick button'), function (btn) {
      btn.addEventListener('click', function () {
        var input = btn.closest('.counter').querySelector('.counter-input');
        var next = num(input.value) + Number(btn.dataset.quick);
        input.value = String(Math.max(0, next));
        updateQtySummary();
      });
    });
    ['roundNo', 'quantity'].forEach(function (id) {
      if (!$(id)) return;
      if (id === 'quantity') $(id).addEventListener('input', updateQtySummary);
      $(id).addEventListener('blur', function () {
        // 空欄・数字以外はそのまま残す（勝手に 0 を入れない）。数字だけの時は半角の整数に整える
        var parsed = parseCount($(id).value);
        if (parsed !== null) $(id).value = String(parsed);
        updateQtySummary();
      });
    });

    // 時刻
    $('startTime').addEventListener('change', updateQtySummary);
    $('endTime').addEventListener('change', updateQtySummary);

    // フォーム
    $('entryForm').addEventListener('submit', submitForm);
    $('btnClearForm').addEventListener('click', function () {
      resetForm({ keepDate: $('workDate').value });
      toast('入力をクリアしました');
    });
    $('cancelEdit').addEventListener('click', function () {
      resetForm({ keepDate: $('workDate').value });
    });

    // ダイアログ
    $('confirmCancel').addEventListener('click', function () { closeConfirm(false); });
    $('confirmOk').addEventListener('click', function () { closeConfirm(true); });
    $('confirmDialog').addEventListener('close', function () {
      if (dialogResolve) {
        dialogResolve(false);
        dialogResolve = null;
      }
    });

    // 記録一覧
    ['filterFrom', 'filterTo', 'filterLine'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        state.shown = PAGE_SIZE;
        renderRecords();
      });
    });
    var searchTimer = null;
    $('filterSearch').addEventListener('input', function () {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        state.shown = PAGE_SIZE;
        renderRecords();
      }, 220);
    });
    $('btnFilterReset').addEventListener('click', function () {
      $('filterFrom').value = '';
      $('filterTo').value = '';
      $('filterLine').value = '';
      $('filterSearch').value = '';
      state.shown = PAGE_SIZE;
      renderRecords();
    });
    $('btnExport').addEventListener('click', exportCsv);
    $('btnTargetExport').addEventListener('click', exportTargetCsv);
    $('targetBody').addEventListener('click', handleTargetAction);
    $('btnAnalyticsExport').addEventListener('click', exportAnalyticsCsv);
    $('btnLoadMore').addEventListener('click', function () {
      state.shown += PAGE_SIZE;
      renderRecords();
    });
    $('recordsBody').addEventListener('click', handleRecordAction);

    // 集計
    Array.prototype.forEach.call(document.querySelectorAll('.range-switch .seg'), function (btn) {
      btn.addEventListener('click', function () {
        Array.prototype.forEach.call(document.querySelectorAll('.range-switch .seg'), function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        state.rangeDays = Number(btn.dataset.days) || 7;
        renderAnalytics();
      });
    });

    // マスタ
    $('masterForm').addEventListener('submit', submitMaster);
    $('targetDate').addEventListener('change', fillTargetInputs);
    $('targetLine').addEventListener('change', renderTargetSelect);
    $('targetProduct').addEventListener('change', fillTargetInputs);
    $('targetStaff').addEventListener('change', fillTargetInputs);
    $('btnTargetSave').addEventListener('click', function () { saveTargetField('target_qty', $('btnTargetSave')); });
    $('btnActualSave').addEventListener('click', function () { saveTargetField('actual_qty', $('btnActualSave')); });
    $('btnMasterCancel').addEventListener('click', resetMasterForm);
    $('masterBody').addEventListener('click', handleMasterAction);
    $('btnMasterExport').addEventListener('click', exportMasterCsv);

    // 手動の「更新」ボタン
    $('btnRefresh').addEventListener('click', function () {
      refreshShared({ toast: true });
    });

    // アプリに戻ってきた時・通信が戻った時に、他の人の記録を取り直す
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') refreshShared({ throttle: true });
    });
    window.addEventListener('online', function () {
      refreshShared({ throttle: false });
    });

    // ブラウザ・スマホの戻る/進む、URL直接指定に追従（hashchangeより確実にどちらも拾う）
    window.addEventListener('popstate', function () {
      switchView(viewFromHash(), { skipHash: true });
    });

    // キーボードショートカット: Ctrl/Cmd + Enter で保存
    document.addEventListener('keydown', function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        var entryVisible = !$('view-entry').hidden;
        if (entryVisible) {
          event.preventDefault();
          $('entryForm').requestSubmit();
        }
      }
    });
  }

  /* ---------- 起動 ----------------------------------------------------- */
  async function init() {
    bindEvents();
    fillHourOptions();
    $('workDate').value = todayISO();
    resetForm({ keepDate: todayISO() });
    renderTodayPanel();
    updateQtySummary();
    switchView(viewFromHash(), { skipHash: true, keepScroll: true });
    setConnState('loading', '接続確認中');

    try {
      await refreshAll();
      setConnState('ok', '接続OK');
    } catch (error) {
      setConnState('error', 'オフライン');
      state.loadError = true;
      renderProductList();
      toast('データを読み込めませんでした。' + (error.message || ''), 'error');
      var listEl = $('todayList');
      if (listEl) listEl.innerHTML = '<li class="empty-state">データを読み込めませんでした</li>';
    } finally {
      state.loaded = true;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
