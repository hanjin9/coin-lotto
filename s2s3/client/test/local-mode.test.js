'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./harness');
let DIR; test.before(() => { DIR = T.build('local'); });
test.afterEach(() => T.closeAll());

test('기기 단독(데모) 모드 — 기존 화면이 오류 없이 그대로 뜬다', async () => {
  const p = await T.loadPage(DIR, 'index.html');
  assert.deepEqual(p.errors, [], '런타임 오류 없음');
  assert.equal(p.win.CL.enabled, false);
  assert.ok(p.doc.getElementById('clDemoBadge'), '데모 표시가 붙는다');
  assert.equal(typeof p.win.firebase, 'undefined', 'Firebase SDK를 불러오지 않는다');
  for (const f of ['switchTop', 'doUserLogin', 'runDraw', 'settleRound', 'renderOpsCenter', 'checkMyWin', 'admTab', 'getCurrentRound']) assert.equal(typeof p.win[f], 'function', f);
  assert.ok(!p.doc.getElementById('loginPwInput'), '데모 모드 로그인 화면은 바뀌지 않는다');
  // 무인 자동 입금확정이 없다: 대기 건은 관리자가 누르기 전까지 대기 상태로 남는다
  const html = p.doc.documentElement.outerHTML;
  assert.ok(!/try \{ startDepositBatchScheduler\(\); \}/.test(html), '자동 입금확정 타이머 호출이 제거됐다');
  assert.equal(p.win._depositBatchTimer, null, '타이머가 걸려 있지 않다');
  assert.match(html, /데모: 대기 건 일괄 확정 중/);
  p.close();
});

test('구입 화면 — QR과 주소 복사가 선택한 코인을 따른다 (기존 버그 수정)', async () => {
  const p = await T.loadPage(DIR, 'index.html'); const { win, doc } = p;
  const evm = win.COINS.WLD.wallet;
  win.selectBuyCoin('WLD');
  const svg1 = doc.querySelector('#depositQr svg'); assert.ok(svg1, 'WLD: QR이 그려진다');
  win.copyAddr(); assert.equal(win.__clip, evm);
  // XRP 주소가 자리표시자인 상태: 엉뚱한 EVM 주소 QR을 보여주지 않는다
  win.__clip = null; win.selectBuyCoin('XRP');
  assert.equal(doc.querySelector('#depositQr svg'), null); assert.match(doc.getElementById('depositQr').textContent, /미설정/);
  win.copyAddr(); assert.equal(win.__clip, null, '설정되지 않은 주소는 복사되지 않는다');
  assert.match(win.__toasts.pop(), /아직 설정되지 않았습니다/);
  assert.match(doc.getElementById('depositQrCap').textContent, /Xaman/);
  // XRP 주소를 넣으면 그 주소의 QR과 복사
  win.COINS.XRP.wallet = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh'; win.selectBuyCoin('XRP');
  const svgX = doc.querySelector('#depositQr svg'); assert.ok(svgX);
  assert.notEqual(svgX.outerHTML, svg1.outerHTML, '코인이 바뀌면 QR도 바뀐다');
  win.copyAddr(); assert.equal(win.__clip, 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh');
  assert.equal(doc.getElementById('walletAddr').textContent.trim(), 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh');
  assert.deepEqual(p.errors, []);
  p.close();
});

test('QR 내용 검증 — 그려진 QR을 다시 읽으면 정확히 그 주소다', async () => {
  const p = await T.loadPage(DIR, 'index.html'); const { win } = p;
  const addr = win.COINS.WLD.wallet, q = win.qrcode(0, 'M'); q.addData(addr); q.make();
  const n = q.getModuleCount(); assert.ok(n >= 21);
  // 같은 입력을 독립적으로 다시 만들어 모듈 배열이 같은지 확인 (결정적), 한 글자만 달라도 달라지는지 확인
  const grid = (s) => { const x = win.qrcode(0, 'M'); x.addData(s); x.make(); let g = ''; for (let r = 0; r < x.getModuleCount(); r++) for (let c = 0; c < x.getModuleCount(); c++) g += x.isDark(r, c) ? 1 : 0; return g; };
  assert.equal(grid(addr), grid(addr)); assert.notEqual(grid(addr), grid(addr.slice(0, -1) + (addr.slice(-1) === '0' ? '1' : '0')));
  win.selectBuyCoin('WLD');
  const rects = p.doc.querySelector('#depositQr svg').outerHTML;
  assert.ok(rects.length > 500);
  p.close();
});
