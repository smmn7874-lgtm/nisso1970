/* =========================================================
   pwa.js — ホーム画面への追加（インストール）導線
   - Service Worker 登録
   - Android/Chrome: beforeinstallprompt で「追加する」ボタンを表示
   - iOS/Safari: インストールAPIが無いため操作手順を案内
   - すでにアプリとして起動中／追加済みならバナーは出さない
   ========================================================= */
(function () {
  'use strict';

  var DISMISS_KEY = 'prodlog.install.dismissed';

  var banner = document.getElementById('installBanner');
  var headerBtn = document.getElementById('btnInstall');
  var acceptBtn = document.getElementById('installAccept');
  var dismissBtn = document.getElementById('installDismiss');
  var descEl = document.getElementById('installDesc');
  var stepsEl = document.getElementById('installSteps');

  var deferredPrompt = null;

  function $(id) { return document.getElementById(id); }

  /* ---------- 起動モードの判定 ---------- */
  function isStandalone() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches ||
      window.navigator.standalone === true
    );
  }

  function isIOS() {
    var ua = window.navigator.userAgent || '';
    var iOSDevice = /iPad|iPhone|iPod/.test(ua);
    // iPadOS 13+ は MacIntel を名乗るためタッチ点数で判定
    var iPadOS = window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1;
    return iOSDevice || iPadOS;
  }

  function isSafari() {
    var ua = window.navigator.userAgent || '';
    return /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|Chrome|Android/.test(ua);
  }

  function isMobile() {
    return window.matchMedia('(max-width: 900px)').matches ||
           /Android|iPhone|iPad|iPod|Mobile/.test(window.navigator.userAgent || '');
  }

  function wasDismissed() {
    try {
      return window.localStorage.getItem(DISMISS_KEY) === '1';
    } catch (error) {
      return false;
    }
  }

  function rememberDismiss() {
    try {
      window.localStorage.setItem(DISMISS_KEY, '1');
    } catch (error) {
      /* ストレージが使えない環境ではそのまま */
    }
  }

  /* ---------- 表示制御 ---------- */
  function hideAll() {
    if (banner) banner.hidden = true;
    if (headerBtn) headerBtn.hidden = true;
    document.body.classList.remove('has-install-banner');
  }

  function showBanner(withNativeButton) {
    if (!banner) return;
    if (isStandalone()) return; // すでにアプリとして起動中

    if (acceptBtn) acceptBtn.hidden = !withNativeButton;
    if (stepsEl) stepsEl.hidden = withNativeButton;
    if (descEl) {
      descEl.textContent = withNativeButton
        ? 'ホーム画面に追加すると、アプリのように全画面で起動できます。'
        : 'ホーム画面に追加すると、アプリのように全画面で起動できます。';
    }

    banner.hidden = false;
    document.body.classList.add('has-install-banner');
    if (headerBtn) headerBtn.hidden = false;
  }

  /* ---------- インストール実行 ---------- */
  function promptInstall() {
    if (!deferredPrompt) return;
    var prompt = deferredPrompt;
    deferredPrompt = null;

    prompt.prompt();
    var choice = prompt.userChoice;

    var settle = function (result) {
      if (result && result.outcome === 'accepted') {
        hideAll();
      } else if (acceptBtn) {
        acceptBtn.hidden = true;
        if (stepsEl) stepsEl.hidden = false;
      }
    };

    if (choice && typeof choice.then === 'function') {
      choice.then(settle).catch(function () {
        if (acceptBtn) acceptBtn.hidden = true;
        if (stepsEl) stepsEl.hidden = false;
      });
    }
  }

  /* ---------- イベント ---------- */
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault(); // 独自バナーで案内するため既定のプロンプトを抑止
    deferredPrompt = event;
    if (isMobile()) showBanner(true);
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    hideAll();
  });

  if (acceptBtn) {
    acceptBtn.addEventListener('click', promptInstall);
  }

  if (headerBtn) {
    headerBtn.addEventListener('click', function () {
      if (deferredPrompt) {
        promptInstall();
        return;
      }
      // ネイティブプロンプトが無い場合（iOS など）はバナーで手順を表示
      if (stepsEl) stepsEl.hidden = false;
      if (acceptBtn) acceptBtn.hidden = true;
      banner.hidden = false;
      banner.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  if (dismissBtn) {
    dismissBtn.addEventListener('click', function () {
      hideAll();
      rememberDismiss();
    });
  }

  /* ---------- Service Worker 登録 ---------- */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;

    // Service Worker は https（または localhost）でのみ登録できる
    var secureContext = location.protocol === 'https:' ||
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1';
    if (!secureContext) return;

    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {
        /* 登録失敗は致命的ではない（通常のWebサイトとして動作） */
      });
    });
  }

  /* ---------- 初期化 ---------- */
  function init() {
    registerServiceWorker();

    if (isStandalone()) {
      document.documentElement.classList.add('is-standalone');
      hideAll();
      return;
    }

    // iOS はネイティブプロンプトが無いので、手順バナーを出す
    if (isIOS() && isSafari() && !wasDismissed()) {
      showBanner(false);
      return;
    }

    // その他（Android Chrome 等）は beforeinstallprompt を待つ。
    // イベントが来ない環境でも、モバイルなら手順を案内しておく。
    if (!wasDismissed() && isMobile()) {
      window.setTimeout(function () {
        if (!deferredPrompt && banner && banner.hidden) showBanner(false);
      }, 2600);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
