'use strict';
/**
 * PWA 시험 — 빌드 산출물이 '설치 가능한 앱'의 조건을 갖췄는지, 서비스 워커가 돈과 관련된 요청을 건드리지 않는지.
 * (실제 크롬 설치 판정은 docs 의 수동 점검표 + 세션 기록에 남김: 고객·관리자 모두 설치 오류 0건)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), os = require('os'), vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-pwa-'));
execFileSync(process.execPath, [path.join(ROOT, 'build.js'), '--out', OUT], { stdio: 'pipe' });
const rd = (f) => fs.readFileSync(path.join(OUT, f), 'utf8');
function pngSize(f) { const b = fs.readFileSync(path.join(OUT, f)); assert.equal(b.toString('ascii', 1, 4), 'PNG', f + ' PNG 아님'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; }

test('PWA — 매니페스트 2개(고객·관리자)가 설치 조건을 갖춘다', () => {
  for (const [file, name, start, scope] of [['manifest.webmanifest', 'COIN LOTTO', './?source=pwa', './'], ['admin.webmanifest', 'COIN LOTTO 관리자', './admin.html?source=pwa', './admin.html']]) {
    const m = JSON.parse(rd(file));
    assert.equal(m.name, name); assert.ok(m.short_name && m.short_name.length <= 12, file + ' 짧은 이름 12자 이하');
    assert.equal(m.start_url, start); assert.equal(m.scope, scope); assert.ok(m.start_url.startsWith(m.scope.replace(/\/$/, '/')) || m.scope === './', 'start_url 은 scope 안');
    assert.equal(m.display, 'standalone'); assert.equal(m.lang, 'ko'); assert.ok(m.id);
    const sizes = m.icons.map(i => i.sizes + '/' + i.purpose);
    assert.ok(sizes.includes('192x192/any') && sizes.includes('512x512/any') && sizes.includes('512x512/maskable'), file + ' 아이콘 192·512·마스커블');
    for (const i of m.icons) { const [w, h] = pngSize(i.src.replace('./', '')); assert.equal(w + 'x' + h, i.sizes, i.src + ' 실제 크기'); }
  }
  assert.notEqual(JSON.parse(rd('manifest.webmanifest')).id, JSON.parse(rd('admin.webmanifest')).id, '두 앱은 서로 다른 앱으로 설치된다');
});

test('PWA — 화면에 매니페스트·아이콘·서비스 워커 등록이 정확히 한 번씩 들어간다', () => {
  for (const [f, man, app] of [['index.html', 'manifest.webmanifest', 'user'], ['admin.html', 'admin.webmanifest', 'admin']]) {
    const h = rd(f);
    assert.equal(h.split('<link rel="manifest" href="./' + man + '">').length - 1, 1, f + ' manifest 링크');
    assert.equal(h.split("window.CL_PWA = { app: '" + app + "' }").length - 1, 1, f + ' 설치 스크립트');
    assert.equal(h.split("navigator.serviceWorker.register('./sw.js'").length - 1, 1, f + ' 서비스 워커 등록');
    assert.match(h, /apple-touch-icon/); assert.match(h, /name="theme-color"/);
    assert.ok(h.indexOf('<link rel="manifest"') < h.indexOf('</head>'), f + ' manifest 는 head 안');
  }
  for (const f of ['offline.html', 'icons/favicon-32.png', 'icons/icon-apple-180.png', 'icons/icon-admin-apple-180.png']) assert.ok(fs.existsSync(path.join(OUT, f)), f);
  assert.deepEqual(pngSize('icons/icon-apple-180.png'), [180, 180]);
});

test('PWA — 호스팅 헤더: 서비스 워커·화면은 캐시 금지, 매니페스트 형식, 보안 헤더', () => {
  const v = JSON.parse(rd('vercel.json')).headers;
  const get = (src) => (v.find(x => x.source === src) || {}).headers || [];
  assert.ok(get('/sw.js').some(x => x.key === 'Cache-Control' && /no-store/.test(x.value)));
  assert.ok(get('/(index|admin|offline).html').some(x => x.key === 'Cache-Control' && /no-store/.test(x.value)));
  assert.ok(get('/(.*).webmanifest').some(x => x.value === 'application/manifest+json'));
  assert.ok(get('/(.*)').some(x => x.key === 'X-Content-Type-Options'));
  assert.match(rd('_headers'), /\/sw\.js\n {2}Cache-Control: no-cache, no-store/);
});

// ── 서비스 워커 동작 시험: 가짜 브라우저 환경에서 sw.js 를 그대로 실행 ──
function loadSw(online) {
  const listeners = {}, store = new Map(), deleted = [];
  const cacheObj = { addAll: async (l) => { l.forEach(u => store.set(new URL(u, 'https://coinlotto.app/').href, 'cached:' + u)); }, put: async (r, res) => { store.set(r.url, res); } };
  const self = { location: { origin: 'https://coinlotto.app' }, addEventListener: (k, f) => { listeners[k] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const caches = { open: async () => cacheObj, keys: async () => ['coinlotto-old', 'other-app', 'coinlotto-' + VERSION_PLACEHOLDER],
    delete: async (k) => { deleted.push(k); return true; },
    match: async (req) => store.get(typeof req === 'string' ? new URL(req, 'https://coinlotto.app/').href : req.url) };
  const fetched = [];
  const fetch = async (req, opt) => { fetched.push([req.url || req, opt]); if (!online) throw new TypeError('offline'); return { ok: true, clone() { return this; }, body: 'net:' + (req.url || req) }; };
  const code = rd('sw.js');
  const VERSION_PLACEHOLDER = /var VERSION = "([0-9a-f]+)"/.exec(code)[1];
  vm.runInNewContext(code, { self, caches, fetch, URL, Promise, console });
  return { listeners, store, deleted, fetched, version: VERSION_PLACEHOLDER };
}
function fire(sw, req) {
  let responded = null;
  const ev = { request: Object.assign({ method: 'GET', mode: 'cors', headers: { get: () => '' } }, req), respondWith: (p) => { responded = p; } };
  sw.listeners.fetch(ev);
  return responded;
}

test('서비스 워커 — 외부 요청(Firebase·서버 함수·RPC·시세)과 POST 는 절대 가로채지 않는다', () => {
  const sw = loadSw(true);
  for (const url of ['https://asia-northeast3-proj.cloudfunctions.net/userApi', 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword',
    'https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js', 'https://opt-mainnet.g.alchemy.com/v2/x', 'https://api.coingecko.com/api/v3/simple/price', 'https://corsproxy.io/?x'])
    assert.equal(fire(sw, { url }), null, url);
  // 1차 방어선만 따로: 경로가 캐시 대상처럼 보여도, 화면 이동이어도 다른 도메인이면 손대지 않는다
  assert.equal(fire(sw, { url: 'https://cdn.example.com/icons/icon-192.png' }), null, '다른 도메인의 아이콘 경로');
  assert.equal(fire(sw, { url: 'https://xumm.app/sign/abc', mode: 'navigate' }), null, '다른 도메인으로 화면 이동(지갑 앱 등)');
  assert.equal(fire(sw, { url: 'https://coinlotto.app/index.html', method: 'POST', mode: 'navigate' }), null, '같은 도메인 POST');
  assert.equal(fire(sw, { url: 'https://coinlotto.app/config.js' }), null, '목록에 없는 같은 도메인 파일도 손대지 않음');
});

test('서비스 워커 — 화면은 항상 네트워크(no-store), 끊기면 연결 안내 화면', async () => {
  const on = loadSw(true);
  await on.listeners.install({ waitUntil: (p) => p });
  const r1 = await fire(on, { url: 'https://coinlotto.app/', mode: 'navigate' });
  assert.equal(r1.body, 'net:https://coinlotto.app/'); assert.equal(on.fetched[0][1].cache, 'no-store', '화면은 캐시를 거치지 않는다');
  const off = loadSw(false);
  let p; await off.listeners.install({ waitUntil: (x) => { p = x; } }); await p;
  const r2 = await fire(off, { url: 'https://coinlotto.app/admin.html', mode: 'navigate' });
  assert.equal(r2, 'cached:./offline.html', '오프라인이면 예전 화면이 아니라 안내 화면');
});

test('서비스 워커 — 아이콘·매니페스트만 캐시, 새 버전이 오면 이전 캐시 삭제', async () => {
  const sw = loadSw(false);
  let p; await sw.listeners.install({ waitUntil: (x) => { p = x; } }); await p;
  assert.equal(await fire(sw, { url: 'https://coinlotto.app/icons/icon-192.png' }), 'cached:./icons/icon-192.png');
  assert.equal(await fire(sw, { url: 'https://coinlotto.app/manifest.webmanifest' }), 'cached:./manifest.webmanifest');
  let a; sw.listeners.activate({ waitUntil: (x) => { a = x; } }); await a;
  assert.deepEqual(sw.deleted, ['coinlotto-old'], '이전 COIN LOTTO 캐시만 지우고 다른 앱 캐시·현재 캐시는 남긴다');
});
