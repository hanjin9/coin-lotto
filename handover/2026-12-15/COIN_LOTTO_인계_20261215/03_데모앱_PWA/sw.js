/* COIN LOTTO 서비스 워커 — 빌드가 버전·사전캐시 목록 자리를 채운다. 직접 고치지 말고 client/pwa/sw.template.js 를 고친다.
 *
 * 돈이 오가는 앱이라 "낡은 화면"을 절대 보여 주지 않는 쪽으로 설계했다.
 *  1. 같은 도메인의 GET 요청만 다룬다. Firebase·서버 함수·지갑·체인 RPC·시세 같은 외부 요청과
 *     POST 는 전혀 건드리지 않는다(가로채지 않음 → 브라우저가 평소대로 처리).
 *  2. 화면(HTML)은 항상 네트워크에서 새로 받는다. 끊겼을 때만 '연결 필요' 안내 화면을 보여 준다.
 *     → 예전 빌드의 화면·설정이 캐시에서 나와 입금 주소 등이 어긋나는 일이 생기지 않는다.
 *  3. 아이콘·매니페스트처럼 바뀌지 않는 파일만 캐시한다. 새 빌드가 올라가면 이전 캐시는 지운다.
 */
'use strict';
var VERSION = "66a3e97ede7f";
var CACHE = 'coinlotto-' + VERSION;
var PRECACHE = ["./offline.html","./manifest.webmanifest","./admin.webmanifest","./icons/favicon-32.png","./icons/icon-192.png","./icons/icon-512.png","./icons/icon-admin-192.png","./icons/icon-admin-512.png","./icons/icon-admin-apple-180.png","./icons/icon-admin-maskable-512.png","./icons/icon-apple-180.png","./icons/icon-maskable-512.png"];
var OFFLINE_URL = './offline.html';

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(PRECACHE); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('coinlotto-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function sameOrigin(url) { try { return new URL(url).origin === self.location.origin; } catch (e) { return false; } }

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET' || !sameOrigin(req.url)) return;            // 1) 외부·POST 는 손대지 않는다
  var accept = (req.headers && req.headers.get && req.headers.get('accept')) || '';
  var isPage = req.mode === 'navigate' || accept.indexOf('text/html') >= 0;
  if (isPage) {                                                         // 2) 화면은 항상 최신, 끊기면 안내
    event.respondWith(fetch(req, { cache: 'no-store' }).catch(function () {
      return caches.match(OFFLINE_URL, { cacheName: CACHE });
    }));
    return;
  }
  var path = new URL(req.url).pathname;
  if (!/\/(icons\/[^/]+\.png|[a-z-]+\.webmanifest)$/.test(path)) return; // 3) 정해진 정적 파일만 캐시 사용
  event.respondWith(caches.match(req, { cacheName: CACHE }).then(function (hit) {
    return hit || fetch(req).then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return res;
    });
  }));
});

self.addEventListener('message', function (event) {
  if (event.data === 'version' && event.source) event.source.postMessage({ type: 'cl-sw-version', version: VERSION });
});
