'use strict';
/**
 * 다국어 층 시험 — 가짜 사전으로 번역 층(src/cl-i18n.js)의 동작과 안전 규칙을 확인한다.
 * (실제 21개 언어 사전의 품질·누락은 i18n/check.js, 실제 화면의 한글 잔존은 i18n-screens 시험이 맡는다)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const I = require('../src/cl-i18n.js');

const CODE = fs.readFileSync(path.join(__dirname, '../src/cl-i18n.js'), 'utf8');
const EN = { '당첨금 청구': 'Claim prize', '제{0}회 {1}등': 'Draw #{0} · {1} prize', '응모권 {0}장 발급 완료': '{0} tickets issued',
  '받을 주소를 입력하세요': 'Enter the payout address', '지갑 주소': 'Wallet address', '장째': 'th', '입금 확인 중': 'Checking deposit',
  '청구 기한이 지났습니다': 'The claim deadline has passed', '정말 청구할까요?': 'Submit the claim?', '한국': 'Korea', '일본': 'Japan', '설정': 'Settings' };
const JA = { '당첨금 청구': '当選金を請求', '설정': '設定' };

function boot(html, opt = {}) {
  const dom = new JSDOM('<!DOCTYPE html><html><head><title>코인 로또</title></head><body>' + html + '</body></html>', { runScripts: 'outside-only', url: 'https://coinlotto.app/' });
  const w = dom.window, alerts = [];
  w.alert = (m) => alerts.push(m);
  w.fetch = async (u) => { const code = /i18n\/(.+)\.json/.exec(u)[1]; const d = { en: EN, ja: JA }[code]; return { ok: !!d, status: d ? 200 : 404, json: async () => ({ strings: d }) }; };
  Object.defineProperty(w.navigator, 'languages', { value: opt.langs || ['ko-KR'], configurable: true });
  if (opt.stored) w.localStorage.setItem('cl_lang', opt.stored);
  w.eval(CODE);
  return { w, d: w.document, alerts, tick: () => new Promise(r => setTimeout(r, 0)) };
}
const $ = (b, s) => b.d.querySelector(s);

test('i18n — 정규화: 숫자·주소·시리얼은 자리표시, 글자는 그대로', () => {
  assert.deepEqual(I.norm('  제1253회   1등 '), { key: '제{0}회 {1}등', vals: ['1253', '1'] });
  assert.deepEqual(I.norm('WLD 15.4개 당첨').key, 'WLD {0}개 당첨');
  assert.equal(I.norm('0x78191c911374CBa7C75B25A19A4e5C6b87F89ad9 로 송금').key, '{0} 로 송금');
  assert.equal(I.norm('CL-1253-AB12CD 확인').key, '{0} 확인');
  assert.equal(I.fill('Draw #{0} · {1} prize', ['1253', '1']), 'Draw #1253 · 1 prize');
});

test('i18n — 폰 언어 고르기: 지원 언어 · 중국어 간체/번체 · 필리핀어 · 미지원은 다음 후보', () => {
  assert.equal(I.pickLang(['ja-JP']), 'ja'); assert.equal(I.pickLang(['zh-TW']), 'zh-TW'); assert.equal(I.pickLang(['zh-Hans-CN']), 'zh-CN');
  assert.equal(I.pickLang(['tl-PH']), 'fil'); assert.equal(I.pickLang(['sw-KE']), 'sw'); assert.equal(I.pickLang(['nb-NO', 'en-GB']), 'en');
  assert.equal(I.pickLang(['xx']), null);
  assert.equal(I.LANGS.length, 21, '한국어 + 20개 언어');
  assert.ok(I.COUNTRIES.every(c => I.CODES.includes(c.lang)), '국가는 모두 지원 언어로 연결');
  assert.ok(I.COUNTRIES.some(c => c.lang === 'sw'), '스와힐리어(케냐·탄자니아)');
});

test('i18n — 영어로 바꾸면 화면·속성·제목이 번역되고, 한국어로 돌아가면 원문 그대로 복원', async () => {
  const b = boot('<button id="c">당첨금 청구</button><p id="r">제1253회 1등</p><input id="a" placeholder="받을 주소를 입력하세요"><span id="t" title="지갑 주소">i</span>');
  await b.tick();
  assert.equal($(b, '#c').textContent, '당첨금 청구', '한국어 폰은 한국어로 시작');
  await b.w.CLI18N.setLang('en');
  assert.equal($(b, '#c').textContent, 'Claim prize');
  assert.equal($(b, '#r').textContent, 'Draw #1253 · 1 prize', '숫자는 원래 값 그대로 다시 들어간다');
  assert.equal($(b, '#a').getAttribute('placeholder'), 'Enter the payout address');
  assert.equal($(b, '#t').getAttribute('title'), 'Wallet address');
  assert.equal(b.d.documentElement.getAttribute('lang'), 'en');
  await b.w.CLI18N.setLang('ko');
  assert.equal($(b, '#c').textContent, '당첨금 청구'); assert.equal($(b, '#r').textContent, '제1253회 1등');
  assert.equal($(b, '#a').getAttribute('placeholder'), '받을 주소를 입력하세요'); assert.equal(b.d.title, '코인 로또');
});

test('i18n — 돈과 관련된 값은 절대 바뀌지 않는다 (주소·금액·시리얼·입력값·관리자 패널·translate=no)', async () => {
  const addr = '0x78191c911374CBa7C75B25A19A4e5C6b87F89ad9', xrp = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
  const b = boot(`<div id="w">${addr}</div><div id="x">${xrp}</div><div id="m">15.4 WLD</div><div id="s">CL-1253-AB12CD</div>
    <input id="i" value="당첨금 청구"><textarea id="ta">당첨금 청구</textarea><div id="v-adm-panel"><b id="adm">당첨금 청구</b></div><div translate="no"><i id="tn">설정</i></div>`, { stored: 'en' });
  await b.tick(); await b.tick();
  assert.equal(b.w.CLI18N.lang(), 'en');
  assert.equal($(b, '#w').textContent, addr); assert.equal($(b, '#x').textContent, xrp);
  assert.equal($(b, '#m').textContent, '15.4 WLD'); assert.equal($(b, '#s').textContent, 'CL-1253-AB12CD');
  assert.equal($(b, '#i').value, '당첨금 청구', '사용자가 입력한 값은 번역하지 않는다');
  assert.equal($(b, '#ta').value, '당첨금 청구', '입력창(textarea) 내용도 번역하지 않는다');
  assert.equal($(b, '#adm').textContent, '당첨금 청구', '관리자 패널은 한국어 유지');
  assert.equal($(b, '#tn').textContent, '설정', 'translate=no 영역 제외');
});

test('i18n — 나중에 앱이 넣는 글자도 번역 (새 화면·토스트·글자 교체), 알림창도 번역', async () => {
  const b = boot('<div id="box"></div><p id="p">입금 확인 중</p>', { stored: 'en' });
  await b.tick(); await b.tick();
  $(b, '#box').innerHTML = '<div class="toast">응모권 5장 발급 완료</div>';
  await b.tick();
  assert.equal($(b, '.toast').textContent, '5 tickets issued');
  $(b, '#p').firstChild.nodeValue = '청구 기한이 지났습니다';   /* 앱이 글자를 바꿈 → 새 원문으로 인식 */
  await b.tick();
  assert.equal($(b, '#p').textContent, 'The claim deadline has passed');
  await b.w.CLI18N.setLang('ko');
  assert.equal($(b, '#p').textContent, '청구 기한이 지났습니다', '복원도 새 원문 기준');
  await b.w.CLI18N.setLang('en');
  b.w.alert('정말 청구할까요?\n입금 확인 중');
  assert.equal(b.alerts[0], 'Submit the claim?\nChecking deposit');
});

test('i18n — 빠진 문구는 영어로, 영어에도 없으면 한국어 원문 그대로 (깨진 글자 없음)', async () => {
  const b = boot('<a id="a">당첨금 청구</a><a id="b">입금 확인 중</a><a id="c">사전에 없는 문장</a>', { stored: 'ja' });
  await b.tick(); await b.tick();
  assert.equal($(b, '#a').textContent, '当選金を請求', '일본어 사전에 있음');
  assert.equal($(b, '#b').textContent, 'Checking deposit', '일본어에 없으면 영어');
  assert.equal($(b, '#c').textContent, '사전에 없는 문장', '둘 다 없으면 원문');
});

test('i18n — 국가 선택 격자: 국가를 누르면 그 나라 언어로, 언어 이름은 번역하지 않는다', async () => {
  const b = boot('<div id="langGrid"></div><span id="s">설정</span>');
  await b.tick();
  b.w.buildLangGrid();
  const btns = b.d.querySelectorAll('#langGrid .lang-btn');
  assert.equal(btns.length, I.COUNTRIES.length);
  assert.equal($(b, '#langGrid').getAttribute('translate'), 'no');
  b.w.selectLang(I.COUNTRIES.findIndex(c => c.country === '일본'));
  await b.tick(); await b.tick(); await b.tick();
  assert.equal(b.w.CLI18N.lang(), 'ja'); assert.equal($(b, '#s').textContent, '設定');
  assert.equal(b.w.localStorage.getItem('cl_lang'), 'ja', '선택은 기억된다');
  assert.match($(b, '#langGrid .lang-btn.active').textContent, /日本語/);
});

test('i18n — 날짜·요일·시각은 언어 표준 형식으로 (사전의 한 글자 조각에 기대지 않음)', async () => {
  const b = boot('<p id="a">2026년 12월 5일 토요일</p><p id="b">12/5(토) 20:45</p><p id="c">추첨 오후 8:45</p><p id="d">일</p>', { stored: 'en' });
  await b.tick(); await b.tick();
  assert.equal($(b, '#a').textContent, 'Saturday, December 5, 2026');
  assert.equal($(b, '#b').textContent, '12/5(Sat) 20:45', 'CL.kst 형식의 요일');
  assert.match($(b, '#c').textContent, /8:45\sPM$/, '오후 시각');
  await b.w.CLI18N.setLang('ja');
  assert.equal($(b, '#a').textContent, '2026年12月5日土曜日');
  await b.w.CLI18N.setLang('ko');
  assert.equal($(b, '#a').textContent, '2026년 12월 5일 토요일', '한국어로 돌아가면 원문');
});
