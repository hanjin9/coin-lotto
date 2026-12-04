#!/usr/bin/env node
/**
 * COIN LOTTO 화면 빌드
 *   legacy/index.base.html (기존 화면 원본) + src/* + pwa/*  →  dist/ (index.html, admin.html + PWA 파일 일체)
 *   PWA: manifest.webmanifest(고객) · admin.webmanifest(관리자) · sw.js · offline.html · icons/ · vercel.json · _headers
 * 원본은 고치지 않고, 정해진 지점만 치환한다. 치환 지점이 정확히 1곳이 아니면 실패한다(조용히 넘어가지 않는다).
 *   node build.js [--config 다른설정.js] [--out 출력폴더]
 */
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = __dirname, OUT = path.resolve(arg('--out', path.join(ROOT, 'dist'))), CFG_FILE = path.resolve(arg('--config', path.join(ROOT, 'config.js')));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
function once(h, from, to, label) {
  const n = h.split(from).length - 1;
  if (n !== 1) throw new Error(`[빌드 실패] ${label}: 치환 지점이 ${n}곳입니다 (정확히 1곳이어야 함)`);
  return h.replace(from, () => to);
}
function noCloseTag(code, label) { if (/<\/script/i.test(code)) throw new Error(`[빌드 실패] ${label} 안에 </script 문자열이 있습니다`); return code; }

async function main() {
  // 설정 읽기
  const sandbox = { window: {} }; vm.runInNewContext(fs.readFileSync(CFG_FILE, 'utf8'), sandbox);
  const cfg = sandbox.window.CL_CONFIG;
  if (!cfg || typeof cfg !== 'object') throw new Error('config.js 에서 window.CL_CONFIG 를 찾지 못했습니다');
  const fb = cfg.firebase || {}, filled = !!(fb.apiKey && !/^YOUR_/.test(fb.apiKey) && fb.projectId && !/^YOUR_/.test(fb.projectId));
  if (cfg.serverMode && !filled) throw new Error('serverMode: true 인데 firebase 설정이 비어 있습니다 (apiKey, projectId)');
  const cfgTag = '<script>/* 화면 설정 — client/config.js 에서 생성됨. 직접 고치지 말고 config.js 를 고친 뒤 다시 빌드하세요 */\nwindow.CL_CONFIG = ' + JSON.stringify(cfg, null, 2) + ';</script>';

  const core = noCloseTag(read('src/cl-core.js'), 'cl-core.js'), user = noCloseTag(read('src/cl-user.js'), 'cl-user.js');
  const i18n = noCloseTag(read('src/cl-i18n.js'), 'cl-i18n.js');   /* 다국어 층: 기존 화면 스크립트 뒤에 와야 언어 격자 함수를 대체한다 */
  const { minify } = require('terser');
  const qrSrc = fs.readFileSync(require.resolve('qrcode-generator/qrcode.js'), 'utf8');
  const qr = noCloseTag('/*! qrcode-generator 1.4.4 | (c) 2009 Kazuhiko Arase | MIT License | http://www.d-project.com/ */\n' + (await minify(qrSrc, { compress: true, mangle: true })).code, 'qrcode');

  // ── PWA 공통 ──
  const pwaJs = noCloseTag(read('pwa/pwa-install.js'), 'pwa-install.js');
  const pwaHead = (app) => {
    const a = app === 'admin';
    return ['<link rel="manifest" href="./' + (a ? 'admin' : 'manifest') + '.webmanifest">',
      '<meta name="theme-color" content="#000000">',
      '<link rel="icon" href="./icons/favicon-32.png" sizes="32x32" type="image/png">',
      '<link rel="apple-touch-icon" href="./icons/' + (a ? 'icon-admin-apple-180.png' : 'icon-apple-180.png') + '">',
      '<meta name="mobile-web-app-capable" content="yes">', '<meta name="apple-mobile-web-app-capable" content="yes">',
      '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
      '<meta name="apple-mobile-web-app-title" content="' + (a ? 'CL 관리자' : 'COIN LOTTO') + '">'].join('\n');
  };
  const pwaTail = (app) => `<script>window.CL_PWA = { app: '${app}' };\n${pwaJs}</script>\n`;

  // ── index.html ──
  let h = read('legacy/index.base.html');
  h = once(h, '</head>', cfgTag + '\n' + pwaHead('user') + '\n<style>html.cl-i18n-loading body{visibility:hidden}</style>\n</head>', '설정·PWA·다국어 블록 삽입');
  h = once(h, 'try { initFirebase(); } catch(e) {}', 'try { if (!(window.CL_CONFIG && window.CL_CONFIG.serverMode)) initFirebase(); } catch(e) {}', '기기 단독 Firebase 자동 연결 차단');
  // 무인 자동 입금확정 제거 — 브라우저는 입금을 확인할 수 없으므로, 매일 19시에 대기 건을 '입금됨'으로 바꾸던 타이머를 뺀다.
  h = once(h, 'try { startDepositBatchScheduler(); } catch(e) {}', '/* 자동 입금확정 타이머 제거됨 (서버 모드에서는 서버가 온체인으로 확인) */', '자동 입금확정 타이머 제거');
  h = once(h, "'⏳ 전체 입금 대조 중...'", "'⏳ 데모: 대기 건 일괄 확정 중… (온체인 대조 없음)'", '데모 일괄확정 문구 1');
  h = once(h, "'✅ 입금 확인 완료!<br>'", "'✅ 데모 일괄 확정 완료 — 온체인 대조 없이 대기 건을 확정 처리했습니다<br>'", '데모 일괄확정 문구 2');
  // 고정 QR 이미지 → 선택한 코인의 주소로 그리는 QR
  const a = h.indexOf('id="v-qr"'), s = h.indexOf('<img src="data:image/png;base64,', a), endMark = `</div></div>'">`, e = h.indexOf(endMark, s);
  if (a < 0 || s < 0 || e < 0 || s > h.indexOf('id="v-nums"')) throw new Error('[빌드 실패] 구입 화면의 QR 이미지를 찾지 못했습니다');
  h = h.slice(0, s) + '<div id="depositQr" style="width:180px;height:180px;display:flex;align-items:center;justify-content:center"></div>' + h.slice(e + endMark.length);
  h = once(h, '<div style="margin-top:10px;font-size:13px;color:rgba(255,200,0,.75);font-weight:700">📱 MetaMask · 월드앱으로 스캔하여 송금</div>',
              '<div id="depositQrCap" style="margin-top:10px;font-size:13px;color:rgba(255,200,0,.75);font-weight:700">📱 MetaMask · 월드앱으로 스캔하여 송금</div>', 'QR 안내 문구');
  const tail = `<script>${qr}</script>\n<script>\n${core}</script>\n<script>\n${user}</script>\n<script>\n${i18n}</script>\n${pwaTail('user')}</body>`;
  const li = h.lastIndexOf('</body>'); if (li < 0) throw new Error('[빌드 실패] </body> 없음');
  h = h.slice(0, li) + tail + h.slice(li + 7);

  // ── admin.html ──
  let ad = read('src/admin.src.html');
  ad = once(ad, '<script src="config.js"></script>', cfgTag, '관리자: 설정 블록');
  ad = once(ad, '/*__CL_CORE__*/', '\n' + core, '관리자: 공용 모듈');
  ad = once(ad, '</head>', pwaHead('admin') + '\n</head>', '관리자: PWA 머리');
  ad = once(ad, '</body>', pwaTail('admin') + '</body>', '관리자: PWA 설치·서비스 워커');

  fs.mkdirSync(path.join(OUT, 'icons'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.html'), h); fs.writeFileSync(path.join(OUT, 'admin.html'), ad);

  // ── 다국어 사전: 검증(check.js) 통과한 언어만 dist/i18n/ 으로 ──
  fs.mkdirSync(path.join(OUT, 'i18n'), { recursive: true });
  const langDir = path.join(ROOT, 'i18n/langs');
  const langFiles = fs.existsSync(langDir) ? fs.readdirSync(langDir).filter(f => f.endsWith('.json')).sort() : [];
  const okLangs = [];
  if (langFiles.length) {
    const chk = require('child_process').spawnSync(process.execPath, [path.join(ROOT, 'i18n/check.js')].concat(langFiles.map(f => f.replace(/\.json$/, ''))), { encoding: 'utf8' });
    for (const f of langFiles) {
      const code = f.replace(/\.json$/, '');
      if (new RegExp('^✖ ' + code.replace('-', '\\-') + ':', 'm').test(chk.stdout)) { console.warn('   ⚠ 사전 제외(검증 실패): ' + code); continue; }
      const j = JSON.parse(fs.readFileSync(path.join(langDir, f), 'utf8'));
      fs.writeFileSync(path.join(OUT, 'i18n', f), JSON.stringify({ _meta: j._meta, strings: j.strings }));
      okLangs.push(code);
    }
  }

  // ── PWA 파일 ──
  const icons = fs.readdirSync(path.join(ROOT, 'pwa/icons')).filter(f => f.endsWith('.png')).sort();
  for (const f of icons) fs.copyFileSync(path.join(ROOT, 'pwa/icons', f), path.join(OUT, 'icons', f));
  fs.copyFileSync(path.join(ROOT, 'pwa/offline.html'), path.join(OUT, 'offline.html'));
  const ic = (n, sizes, purpose) => ({ src: './icons/' + n, sizes, type: 'image/png', purpose });
  const common = { lang: 'ko', dir: 'ltr', display: 'standalone', orientation: 'portrait', background_color: '#000000', theme_color: '#000000' };
  const mUser = Object.assign({ id: './', name: 'COIN LOTTO', short_name: 'COIN LOTTO', description: '코인으로 응모하는 로또 6/45 — 동행복권 당첨번호로 매주 토요일 추첨',
    start_url: './?source=pwa', scope: './', categories: ['entertainment', 'lifestyle'],
    icons: [ic('icon-192.png', '192x192', 'any'), ic('icon-512.png', '512x512', 'any'), ic('icon-maskable-512.png', '512x512', 'maskable')] }, common);
  const mAdmin = Object.assign({ id: './admin.html', name: 'COIN LOTTO 관리자', short_name: 'CL 관리자', description: 'COIN LOTTO 운영 콘솔 — 입금·추첨·정산·지급 관리',
    start_url: './admin.html?source=pwa', scope: './admin.html', categories: ['business', 'productivity'],
    icons: [ic('icon-admin-192.png', '192x192', 'any'), ic('icon-admin-512.png', '512x512', 'any'), ic('icon-admin-maskable-512.png', '512x512', 'maskable')] }, common);
  fs.writeFileSync(path.join(OUT, 'manifest.webmanifest'), JSON.stringify(mUser, null, 2));
  fs.writeFileSync(path.join(OUT, 'admin.webmanifest'), JSON.stringify(mAdmin, null, 2));
  const precache = ['./offline.html', './manifest.webmanifest', './admin.webmanifest'].concat(icons.map(f => './icons/' + f));
  const swTpl = read('pwa/sw.template.js');
  const version = crypto.createHash('sha256').update(h).update(ad).update(swTpl).update(JSON.stringify(mUser) + JSON.stringify(mAdmin)).digest('hex').slice(0, 12);
  const sw = once(once(swTpl, "'__VERSION__'", JSON.stringify(version), 'sw 버전'), '__PRECACHE__', JSON.stringify(precache), 'sw 사전캐시 목록');
  fs.writeFileSync(path.join(OUT, 'sw.js'), sw);
  // 호스팅 헤더: 서비스 워커·화면은 캐시 금지(항상 최신), 매니페스트 형식 지정, 기본 보안 헤더
  const sec = [{ key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }, { key: 'X-Frame-Options', value: 'SAMEORIGIN' }];
  const nocache = { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' };
  fs.writeFileSync(path.join(OUT, 'vercel.json'), JSON.stringify({ headers: [
    { source: '/(.*)', headers: sec },
    { source: '/sw.js', headers: [nocache, { key: 'Service-Worker-Allowed', value: '/' }] },
    { source: '/', headers: [nocache] }, { source: '/(index|admin|offline).html', headers: [nocache] },
    { source: '/(.*).webmanifest', headers: [{ key: 'Content-Type', value: 'application/manifest+json' }] },
    { source: '/icons/(.*)', headers: [{ key: 'Cache-Control', value: 'public, max-age=604800' }] }] }, null, 2));
  fs.writeFileSync(path.join(OUT, '_headers'), ['/*', ...sec.map(x => '  ' + x.key + ': ' + x.value),
    '/sw.js', '  ' + nocache.key + ': ' + nocache.value, '/', '  ' + nocache.key + ': ' + nocache.value,
    '/index.html', '  ' + nocache.key + ': ' + nocache.value, '/admin.html', '  ' + nocache.key + ': ' + nocache.value,
    '/*.webmanifest', '  Content-Type: application/manifest+json', ''].join('\n'));
  const kb = (s) => (Buffer.byteLength(s) / 1024).toFixed(1) + ' KB';
  console.log(`✔ 빌드 완료 → ${OUT}\n   index.html ${kb(h)} · admin.html ${kb(ad)} · PWA ${icons.length + 6}개 파일 (sw ${version}) · 언어 ${okLangs.length + 1}개 · 모드: ${cfg.serverMode ? '서버 연결 (' + fb.projectId + ')' : '기기 단독(데모)'}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
