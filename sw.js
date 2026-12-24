/* =========================================================
   sw.js — 生産数記録 PWA Service Worker
   方針:
   - 画面・CSS・JS・アイコンなど静的なアセットは「ネットワーク優先」。
     つながっているときは必ず最新版を使い、取得できたものをキャッシュに保存する。
     オフラインのときだけキャッシュから表示する。
     （キャッシュ優先にすると、画面を更新したのに古いJSが動く事故が起きるため）
   - データ通信（Supabase の /rest/v1/ など）や /files/ /api/ などの動的リクエストは
     絶対にキャッシュしない（現場で入力したデータが古いままで表示される事故を防ぐ）
   ========================================================= */
'use strict';

var CACHE_NAME = 'prodlog-shell-v4';

var SHELL_ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './js/config.js',
  './js/api.js',
  './js/app.js',
  './js/pwa.js',
  './install.html',
  './js/install-qr.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

// Service Worker が手を出さない（ブラウザ既定の通信に任せる）リクエストの判定
function isDynamicRequest(url, request) {
  if (request.method !== 'GET') return true;

  var path = url.pathname;

  // データ通信・ファイル配信は常に最新を取得（キャッシュしない）
  if (path.indexOf('/rest/') !== -1) return true;   // Supabase REST API
  if (path.indexOf('/tables/') !== -1) return true; // 旧 Table API
  if (path.indexOf('/files/') !== -1) return true;
  if (path.indexOf('/api/') !== -1) return true;

  // 別オリジン（Supabase / CDN / Chart.js など）はブラウザに任せる
  if (url.origin !== self.location.origin) return true;

  return false;
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      // 1件でも失敗するとインストール全体が失敗するため、個別に追加する
      return Promise.all(
        SHELL_ASSETS.map(function (asset) {
          return cache.add(new Request(asset, { cache: 'reload' })).catch(function () {
            /* 取得できないアセットはスキップ（致命的ではない） */
          });
        })
      );
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (key) {
          if (key !== CACHE_NAME) return caches.delete(key);
          return null;
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  var url;
  try {
    url = new URL(request.url);
  } catch (parseError) {
    return;
  }

  if (isDynamicRequest(url, request)) return; // ブラウザ既定の動作に任せる

  // ネットワーク優先。失敗（オフライン）のときだけキャッシュを使う
  event.respondWith(
    fetch(request)
      .then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(request, copy).catch(function () {});
          });
        }
        return response;
      })
      .catch(function () {
        return caches.match(request).then(function (cached) {
          if (cached) return cached;
          if (request.mode === 'navigate') {
            return caches.match('./index.html').then(function (shell) {
              return shell || Response.error();
            });
          }
          return Response.error();
        });
      })
  );
});
