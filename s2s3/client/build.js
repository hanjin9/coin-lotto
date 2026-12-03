#!/usr/bin/env node
/**
 * COIN LOTTO 화면 빌드
 *   legacy/index.base.html (기존 화면 원본) + src/*  →  dist/index.html, dist/admin.html
 * 원본은 고치지 않고, 정해진 지점만 치환한다. 치환 지점이 정확히 1곳이 아니면 실패한다(조용히 넘어가지 않는다).
 *   node build.js [--config 다른설정.js] [--out 출력폴더]
 */
const fs = require('fs'), path = require('path'), vm = require('vm');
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
  const { minify } = require('terser');
  const qrSrc = fs.readFileSync(require.resolve('qrcode-generator/qrcode.js'), 'utf8');
  const qr = noCloseTag('/*! qrcode-generator 1.4.4 | (c) 2009 Kazuhiko Arase | MIT License | http://www.d-project.com/ */\n' + (await minify(qrSrc, { compress: true, mangle: true })).code, 'qrcode');

  // ── index.html ──
  let h = read('legacy/index.base.html');
  h = once(h, '</head>', cfgTag + '\n</head>', '설정 블록 삽입');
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
  const tail = `<script>${qr}</script>\n<script>\n${core}</script>\n<script>\n${user}</script>\n</body>`;
  const li = h.lastIndexOf('</body>'); if (li < 0) throw new Error('[빌드 실패] </body> 없음');
  h = h.slice(0, li) + tail + h.slice(li + 7);

  // ── admin.html ──
  let ad = read('src/admin.src.html');
  ad = once(ad, '<script src="config.js"></script>', cfgTag, '관리자: 설정 블록');
  ad = once(ad, '/*__CL_CORE__*/', '\n' + core, '관리자: 공용 모듈');

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.html'), h); fs.writeFileSync(path.join(OUT, 'admin.html'), ad);
  const kb = (s) => (Buffer.byteLength(s) / 1024).toFixed(1) + ' KB';
  console.log(`✔ 빌드 완료 → ${OUT}\n   index.html ${kb(h)} · admin.html ${kb(ad)} · 모드: ${cfg.serverMode ? '서버 연결 (' + fb.projectId + ')' : '기기 단독(데모)'}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
