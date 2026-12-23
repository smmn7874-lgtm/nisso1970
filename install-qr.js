/* =========================================================
   install-qr.js — アプリのURLをQRコードにして表示する
   - QRの中身は「このページと同じ場所にあるアプリのURL」
     （公開URLで install.html を開けば、公開URLのQRになる）
   - 依存: qrcode-generator 1.4.4（jsDelivr → cdnjs の順に読み込む）
     ライブラリ → canvas へ自前で描画する（PNG保存も同じ描画結果を使う）
   ========================================================= */
(function () {
  'use strict';

  // QRの中身は公式（公開）URLに固定する。プレビューのURLでQRを作らないため。
  var APP_URL = 'https://4e5d705f-714b-41c2-b427-3a3b401f706e.vip.gensparksite.com/';
  var EC_LEVEL = 'M';
  var LIB_URLS = [
    'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js'
  ];

  var urlEl = document.getElementById('appUrl');
  var canvas = document.getElementById('qrCanvas');
  var fallback = document.getElementById('qrFallback');
  var warn = document.getElementById('qrWarn');
  var copyStatus = document.getElementById('copyStatus');
  var downloadBtn = document.getElementById('btnDownloadPng');
  var copyBtn = document.getElementById('btnCopyUrl');

  function showWarn(message) {
    warn.textContent = message;
    warn.hidden = false;
  }

  function showFallback() {
    canvas.hidden = true;
    fallback.hidden = false;
    downloadBtn.disabled = true;
  }

  /* QRコード（モジュール配列）を作る。失敗時は null */
  function makeMatrix() {
    try {
      var qr = window.qrcode(0, EC_LEVEL);
      qr.addData(APP_URL);
      qr.make();
      var count = qr.getModuleCount();
      var rows = [];
      for (var r = 0; r < count; r++) {
        var row = [];
        for (var c = 0; c < count; c++) row.push(qr.isDark(r, c));
        rows.push(row);
      }
      return rows;
    } catch (e) {
      return null;
    }
  }

  /* 指定サイズ・余白で canvas に描画する */
  function drawTo(targetCanvas, matrix, size, margin) {
    var modules = matrix.length + margin * 2;
    var cell = size / modules;
    var px = Math.round(size);
    targetCanvas.width = px;
    targetCanvas.height = px;
    var ctx = targetCanvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = '#16202b';
    for (var r = 0; r < matrix.length; r++) {
      for (var c = 0; c < matrix.length; c++) {
        if (matrix[r][c]) {
          var x = Math.floor((c + margin) * cell);
          var y = Math.floor((r + margin) * cell);
          var w = Math.ceil((c + margin + 1) * cell) - x;
          var h = Math.ceil((r + margin + 1) * cell) - y;
          ctx.fillRect(x, y, w, h);
        }
      }
    }
    return targetCanvas;
  }

  var matrix = null;

  function render() {
    matrix = makeMatrix();
    if (!matrix) {
      showFallback();
      return;
    }
    drawTo(canvas, matrix, 280, 2);
    downloadBtn.disabled = false;
  }

  /* 配信元を順に試して読み込む */
  function loadLibrary(index) {
    if (typeof window.qrcode === 'function') return render();
    if (index >= LIB_URLS.length) {
      showFallback();
      return;
    }
    var s = document.createElement('script');
    s.src = LIB_URLS[index];
    s.async = true;
    s.onload = function () {
      if (typeof window.qrcode === 'function') render();
      else loadLibrary(index + 1);
    };
    s.onerror = function () { loadLibrary(index + 1); };
    document.head.appendChild(s);
  }

  urlEl.textContent = APP_URL;

  // 公開されていないURL（プレビュー・http）では、スマホからインストールできない
  var isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (location.protocol !== 'https:' && !isLocal) {
    showWarn('このページは https ではありません。スマホにアプリとして追加するには、公開（https）されたURLでこのページを開き直してください。このQRは現在のURLを指しています。');
  } else {
    showWarn('このQRは公式URL（上に表示したURL）を指します。プレビュー用のURLではありません。');
  }

  downloadBtn.addEventListener('click', function () {
    if (!matrix) return;
    var big = document.createElement('canvas');
    drawTo(big, matrix, 1024, 4);
    var a = document.createElement('a');
    a.href = big.toDataURL('image/png');
    a.download = '生産数記録_アプリQR.png';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    copyStatus.textContent = 'PNGを保存しました。';
  });

  copyBtn.addEventListener('click', function () {
    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      copyStatus.textContent = 'この端末ではコピーできません。URLを長押しして選択してください。';
      return;
    }
    navigator.clipboard.writeText(APP_URL).then(function () {
      copyStatus.textContent = 'URLをコピーしました。';
    }, function () {
      copyStatus.textContent = 'コピーできませんでした。URLを長押しして選択してください。';
    });
  });

  downloadBtn.disabled = true;
  loadLibrary(0);
})();
