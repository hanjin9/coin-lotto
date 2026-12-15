'use strict';
/**
 * 다국어 실화면 시험 — 실제 빌드된 고객 화면을 언어마다 열고 모든 탭·주요 창을 돌린 뒤
 * 화면에 '한글이 남은 글자'를 센다. (관리자 패널·입력칸·translate=no 제외)
 * 결과는 i18n/coverage.json 에 남기고, 남은 문구는 다음 번역 보강의 재료가 된다.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const T = require('./harness');

const ACTIONS = ["switchTop('home')", "switchTop('qr')", "switchTop('nums')", "switchTop('my')", "switchTop('adm')", 'buildLangGrid()', 'openLoginModal()',
  "switchLoginTab('email')", "switchLoginTab('phone')", "switchLoginTab('signup')", 'openPolicy()', 'openPolicyInfo()', 'openWalletCert()', 'openWalletTickets()',
  'openWalletTransfer()', 'openWalletWin()', 'openCert()', 'openCaptureViewer()', 'showCompleteScreen()', 'showWinScreen()'];
function residual(win) {
  const d = win.document, H = /[가-힣ㄱ-ㆎ]/, out = new Set();
  const skip = (e) => { for (; e && e !== d.body; e = e.parentNode) { if (e.nodeType !== 1) continue; if (/^(SCRIPT|STYLE|TEXTAREA|NOSCRIPT|CODE)$/.test(e.tagName) || e.id === 'v-adm-panel' || e.getAttribute('translate') === 'no') return true; } return false; };
  const w = d.createTreeWalker(d.body, 4);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (H.test(n.nodeValue) && !skip(n.parentNode)) out.add(n.nodeValue.replace(/\s+/g, ' ').trim());
  d.querySelectorAll('[placeholder],[title],[alt],[aria-label]').forEach(e => { if (skip(e)) return; ['placeholder', 'title', 'alt', 'aria-label'].forEach(a => { const v = e.getAttribute(a); if (v && H.test(v)) out.add(v); }); });
  return out;
}
let DIR, LANGS = [];
test.before(() => { DIR = T.build('local'); LANGS = fs.existsSync(path.join(DIR, 'i18n')) ? fs.readdirSync(path.join(DIR, 'i18n')).map(f => f.replace('.json', '')).sort() : []; });
test.after(() => T.closeAll());

test('다국어 실화면 — 언어마다 전 화면을 돌려 한글 잔존을 센다', { timeout: 600000 }, async () => {
  if (!LANGS.length) { console.log('    (사전이 아직 없어 건너뜀)'); return; }
  const report = {}, all = new Map();
  for (const code of LANGS) {
    const p = await T.loadPage(DIR, 'index.html', { lang: code, settle: 300 });
    await T.until(() => p.win.CLI18N && p.win.CLI18N.lang() === code, 4000, code + ' 사전 적용');
    const left = new Set();
    for (const a of ACTIONS) { try { p.win.eval('try{' + a + '}catch(e){}'); } catch (e) {} await T.sleep(20); residual(p.win).forEach(t => left.add(t)); }
    report[code] = [...left].sort();
    left.forEach(t => all.set(t, (all.get(t) || 0) + 1));
    p.close();
  }
  const summary = Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.length]));
  fs.writeFileSync(path.join(__dirname, '..', 'i18n', 'coverage.json'), JSON.stringify({ summary, residual: report }, null, 1));
  console.log('    언어별 한글 잔존(고유 문구 수):', JSON.stringify(summary));
  const worst = Math.max(...Object.values(summary));
  assert.ok(worst <= Number(process.env.I18N_MAX_RESIDUAL || 0), '한글이 남은 문구가 있습니다 → i18n/coverage.json 확인 (최대 ' + worst + ')');
});
