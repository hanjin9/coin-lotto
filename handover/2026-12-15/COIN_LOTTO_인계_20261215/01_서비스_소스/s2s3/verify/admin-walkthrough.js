'use strict';
/**
 * 관리자 기능 실제 동작 검증 (2026-12-15)
 *
 * 실제 화면(dist/index.html · dist/admin.html, 서버 연결 모드 빌드)을 띄우고
 * 화면이 부르는 서버 호출을 '실제 서버 코드(server/functions/src) + 메모리 DB + 모의 체인'에 연결한 뒤,
 * 오너·임원·직원과 고객 2명이 한 회차를 처음부터 끝까지 운영한다.
 * 단계마다 그 순간의 화면을 HTML 파일로 저장하고(브라우저로 열면 그때 화면이 그대로 보임),
 * 확인 결과를 results.json 에 남긴다.
 *
 * 실행:  cd s2s3/client && npm install && (cd ../server/functions && npm install)
 *        node ../verify/admin-walkthrough.js [출력폴더]
 *
 * 모의(가짜)인 부분: Firebase 로그인·DB(메모리 DB로 대체), 블록체인(모의 입금 기록),
 *                  메타마스크 서명(실제 키로 서명하는 가짜 지갑), 시계(토요일 마감·추첨 시각으로 이동).
 * 실제인 부분: 화면 코드 전체, 서버 업무 로직 전체(권한·입금 확인·응모·정산·지급·감사 로그).
 */
const fs = require('fs'), path = require('path');
const T = require('../client/test/harness');
const { H, routes, sleep, until } = T;
const DR = require(T.SRV + '/src/draw');
const { verifyAuditChain } = require(T.SRV + '/src/audit');
const { toAtomic } = require(T.SRV + '/src/util');
const { TRANSFER_TOPIC, pad32 } = require(T.SRV + '/src/chain');

const OUT = path.resolve(process.argv[2] || path.join(__dirname, 'out'));
const WIN = [3, 15, 22, 31, 38, 44], BONUS = 7, CUT = H.kst(2026, 12, 5, 12, 0), DRAW = H.kst(2026, 12, 5, 20, 45);
const results = []; let shotNo = 0;

const $ = (p, id) => p.doc.getElementById(id);
const txt = (p, id) => { const e = $(p, id); return e ? e.textContent : ''; };
const toastOf = (p) => txt(p, 'toast');
function clickAct(p, act, extra) { const el = p.doc.querySelector('[data-act="' + act + '"]' + (extra || '')); if (!el) throw new Error('버튼 없음: ' + act + (extra || '')); el.click(); return el; }
async function modalOk(p, values) { await until(() => $(p, 'modal').style.display === 'flex', 3000, '모달 열림'); for (const k of Object.keys(values || {})) $(p, 'mf_' + k).value = values[k]; $(p, 'mOk').click(); await until(() => $(p, 'modal').style.display === 'none'); }
async function pickTickets(p, sets) { p.win.setStampCount(sets.length); p.win.goToNums(); for (const s of sets) { s.forEach(n => p.win.toggleNum(n)); p.win.submitTicket(); } }
function tick(ctx) { ctx.chain.latest += 500; ctx.chain.ledger += 500; }
function receipt(ctx, coin, to, units) {
  const tok = ctx.cfg.tokens[coin], h = H.hash64(0x77000 + Object.keys(ctx.chain.receipts).length);
  ctx.chain.receipts[h] = { status: '0x1', blockNumber: '0x' + (ctx.chain.latest - 100).toString(16), logs: [{ address: tok.address, logIndex: '0x0',
    data: '0x' + BigInt(toAtomic(units, tok.decimals)).toString(16), topics: [TRANSFER_TOPIC, pad32(ctx.cfg.treasuryEvm), pad32(to)] }] };
  return h;
}

/** 확인 항목 하나 기록 */
function check(area, what, ok, detail) {
  results.push({ area, what, ok: !!ok, detail: detail || '' });
  console.log((ok ? '  ✔ ' : '  ✖ ') + area + ' · ' + what + (detail ? ' — ' + detail : ''));
}
/** 지금 화면을 HTML 파일로 저장 (스크립트는 빼고, 입력값은 속성으로 고정) */
function snap(p, title, who, opts) {
  const d = p.doc;
  if (opts && opts.hideToast) { const t = d.getElementById('toast'); if (t) t.style.display = 'none'; }
  d.querySelectorAll('input,textarea,select').forEach(el => {
    if (el.tagName === 'TEXTAREA') el.textContent = el.value;
    else if (el.tagName === 'SELECT') Array.from(el.options).forEach(o => { if (o.selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); });
    else if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked) el.setAttribute('checked', ''); else el.removeAttribute('checked'); }
    else el.setAttribute('value', el.value);
  });
  const clone = d.documentElement.cloneNode(true);
  clone.querySelectorAll('script').forEach(s => s.remove());
  clone.querySelectorAll('link[rel="manifest"],link[rel="serviceworker"]').forEach(s => s.remove());
  const n = String(++shotNo).padStart(2, '0');
  const banner = '<div style="position:sticky;top:0;z-index:2147483647;background:#111;color:#ffd54a;font:600 14px/1.5 sans-serif;padding:8px 12px;border-bottom:2px solid #c9a227">'
    + '검증 화면 ' + n + ' · ' + who + ' — ' + title.replace(/</g, '&lt;') + '</div>';
  const body = clone.querySelector('body'); if (body) body.insertAdjacentHTML('afterbegin', banner);
  const file = n + '_' + who.replace(/[^가-힣A-Za-z0-9]/g, '') + '_' + title.replace(/[^가-힣A-Za-z0-9]+/g, '_').slice(0, 40) + '.html';
  fs.writeFileSync(path.join(OUT, 'screens', file), '<!DOCTYPE html>\n' + clone.outerHTML);
  results.push({ screen: file, title, who });
  return file;
}
async function customer(world, email, wallet) {
  const p = await T.loadPage(DIR, 'index.html', { world, wallet });
  await until(() => p.win.CLUser && p.win.CLUser.pub, 4000, '공개 설정 수신');
  $(p, 'svSignupLink').click(); $(p, 'loginEmailInput').value = email; $(p, 'loginPwInput').value = 'pass1234';
  p.win.doUserLogin(); await until(() => p.win.currentUser && p.win.CLUser.state, 4000, '가입·동기화');
  return p;
}
async function adminPage(world, email) {
  const p = await T.loadPage(DIR, 'admin.html', { world });
  await until(() => $(p, 'lgEmail'), 4000, '관리자 로그인 화면');
  $(p, 'lgEmail').value = email; $(p, 'lgPw').value = 'adminpass1';
  clickAct(p, world.accounts[email] ? 'login' : 'signup');
  await until(() => p.win.CL.user, 3000, '관리자 로그인');
  return p;
}
const tabsOf = (p) => Array.from($(p, 'tabs').children).map(t => t.textContent.trim());

let DIR;
async function main() {
  fs.mkdirSync(path.join(OUT, 'screens'), { recursive: true });
  console.log('서버 연결 모드 화면 빌드…'); DIR = T.build('server');
  const world = T.makeWorld(), ctx = world.ctx;
  const walletA = T.fakeWallet();

  /* ── 1. 고객 가입·지갑·입금 ── */
  console.log('1. 고객 쪽');
  const A = await customer(world, 'alice@test.com', walletA);
  const uidA = A.win.currentUser.id;
  check('고객', '이메일 가입·로그인', /alice@test/.test(txt(A, 'loginBtn')));
  check('고객', '송금 주소를 서버가 내려줌', txt(A, 'walletAddr').trim() === ctx.cfg.treasuryEvm, txt(A, 'walletAddr').trim());
  A.win.selectBuyCoin('WLD'); await A.win.CLUser.registerWallet();
  check('고객', '메타마스크 지갑 서명 등록', A.win.CLUser.state.wallets[0] === walletA.wallet.address.toLowerCase());
  A.win.doTransfer(); await pickTickets(A, [WIN, [1, 2, 4, 5, 6, 8]]);
  await until(() => /입금 확인 후 자동 확정/.test(txt(A, 'certTicketsList')), 5000, '입금 대기');
  snap(A, '번호 2장 선택 후 입금 대기', '고객A');
  tick(ctx); H.evmLog(ctx, { coin: 'WLD', from: walletA.wallet.address, units: 43 });
  await routes.runScans(ctx); await A.win.CLUser.sync();
  check('입금 확인', 'WLD 43개 입금 → 서버가 체인에서 확인 → 예약 2장 자동 확정', A.win.__toasts.some(t => /응모권 2장이 확정/.test(t)));
  await routes.dispatch('user', ctx, { uid: uidA, token: { email: 'alice@test.com' } }, { action: 'reserveNumbers', data: { coin: 'WLD', list: [[3, 15, 22, 31, 38, 45]].concat(Array.from({ length: 40 }, () => [1, 2, 4, 5, 6, 8])) } });
  await A.win.CLUser.sync(); A.win.switchTop('my');
  check('입금 확인', 'WLD 43장 전부 응모 확정', A.win.CLUser.state.entries.filter(e => e.status === 'entered').length === 43);
  snap(A, '마이페이지 응모 43장 확정', '고객A');

  const B = await customer(world, 'bob@test.com');
  B.win.selectBuyCoin('XRP'); await until(() => $(B, 'svXrpTag'), 3000, 'XRP 태그');
  const tag = Number(txt(B, 'svXrpTag'));
  snap(B, 'XRP 송금 주소와 Destination Tag 안내', '고객B');
  tick(ctx); H.xrpEntry(ctx, { from: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe', xrp: 4, tag });
  await routes.runScans(ctx); await B.win.CLUser.sync();
  check('입금 확인', 'XRP 4개 (태그 ' + tag + ') → 응모권 4장 발급', B.win.__toasts.some(t => /응모권 4장 발급/.test(t)));
  B.win.CLUser.pickNumbers('XRP');
  await pickTickets(B, [WIN, [1, 2, 4, 5, 6, 8], [1, 2, 4, 5, 6, 9], [1, 2, 4, 5, 6, 10]]);
  await until(() => B.win.CLUser.state.entries.filter(e => e.status === 'entered').length === 4, 6000, 'XRP 4장 확정');
  check('입금 확인', 'XRP 4장 번호 선택 즉시 확정', true);

  /* ── 2. 관리자 3등급 ── */
  console.log('2. 관리자 3등급');
  const O = await adminPage(world, 'owner@coinlotto.test');
  await until(() => /관리자 권한이 없습니다/.test(txt(O, 'view')));
  snap(O, '최초 로그인 — 권한 없음, 최초 오너 설정 버튼', '오너');
  clickAct(O, 'bootstrap'); await until(() => /이메일 인증/.test(toastOf(O)), 3000);
  check('권한', '이메일 미인증 계정은 오너가 될 수 없음', true, toastOf(O));
  world.accounts['owner@coinlotto.test'].emailVerified = true;
  clickAct(O, 'bootstrap'); await until(() => $(O, 'tabs').style.display === 'flex', 4000, '오너 화면');
  await until(() => /제 1253 회/.test(txt(O, 'view')));
  check('권한', '오너: 탭 7개 전부', $(O, 'tabs').children.length === 7, tabsOf(O).join(' · '));
  snap(O, '오너 운영 현황 (제1253회)', '오너');

  const E = await adminPage(world, 'exec@coinlotto.test');
  await until(() => /관리자 권한이 없습니다/.test(txt(E, 'view')));
  clickAct(E, 'bootstrap'); await until(() => /지정된 계정이 아닙니다|이미 설정/.test(toastOf(E)), 3000);
  check('권한', '오너로 지정되지 않은 계정은 오너 설정 불가', true, toastOf(E));
  const S = await adminPage(world, 'staff@coinlotto.test');
  await until(() => /관리자 권한이 없습니다/.test(txt(S, 'view')));

  clickAct(O, 'tab', '[data-tab="sys"]'); await until(() => /관리자 추가/.test(txt(O, 'view')));
  clickAct(O, 'role', '[data-email=""]'); await modalOk(O, { email: 'exec@coinlotto.test', role: 'exec' });
  await until(() => /exec@coinlotto\.test/.test(txt(O, 'view')), 3000);
  clickAct(O, 'role', '[data-email=""]'); await modalOk(O, { email: 'staff@coinlotto.test', role: 'staff' });
  await until(() => /staff@coinlotto\.test/.test(txt(O, 'view')), 3000);
  check('권한', '오너가 임원·직원 지정', true);
  snap(O, '관리자·설정 — 임원·직원 추가됨', '오너');

  clickAct(E, 'recheck'); await until(() => $(E, 'tabs').style.display === 'flex');
  check('권한', '임원: 설정 탭 없이 6개', $(E, 'tabs').children.length === 6 && /임원/.test(txt(E, 'roleBadge')), tabsOf(E).join(' · '));
  clickAct(S, 'recheck'); await until(() => $(S, 'tabs').style.display === 'flex');
  check('권한', '직원: 조회·입금·청구 접수 중심', /직원/.test(txt(S, 'roleBadge')), tabsOf(S).join(' · '));
  snap(S, '직원 화면 (보이는 탭 제한)', '직원');

  /* 직원이 당첨번호를 내려 하면 서버가 거부 */
  let staffDenied = false;
  try { await routes.dispatch('admin', ctx, { uid: world.accounts['staff@coinlotto.test'].uid, token: { role: 'staff', email: 'staff@coinlotto.test' } }, { action: 'submitDrawNumbers', data: { round: 1253, nums: WIN, bonus: BONUS } }); }
  catch (e) { staffDenied = /권한이 없습니다/.test(e.message); }
  check('권한', '직원이 서버에 당첨번호 제출을 직접 보내도 거부', staffDenied);

  /* ── 3. 미매칭 입금 수동 귀속 (임원) ── */
  console.log('3. 입금 관리');
  tick(ctx); H.evmLog(ctx, { coin: 'USDT', from: '0x5555555555555555555555555555555555555555', units: 2 });
  clickAct(E, 'tab', '[data-tab="dep"]'); await until(() => /미매칭 입금 0건/.test(txt(E, 'view')));
  clickAct(E, 'scan'); await until(() => /미매칭 입금 1건/.test(txt(E, 'view')), 4000);
  check('입금 관리', '등록 안 된 지갑에서 온 USDT 2개 → 미매칭 1건으로 잡힘', true);
  snap(E, '입금 탭 — 미매칭 입금 1건', '임원');
  clickAct(E, 'assign'); await modalOk(E, { uid: uidA, memo: 'ok' });
  await until(() => /메모를 5자 이상/.test(toastOf(E)), 3000);
  check('입금 관리', '근거 메모가 짧으면 귀속 거부', true);
  clickAct(E, 'assign'); await modalOk(E, { uid: uidA, memo: '바이낸스 출금 캡쳐로 TX 대조 완료' });
  await until(() => /미매칭 입금 0건/.test(txt(E, 'view')), 4000);
  check('입금 관리', '임원이 근거 메모와 함께 고객A에게 귀속', true);
  await A.win.CLUser.sync(); A.win.CLUser.pickNumbers('USDT');
  await pickTickets(A, [[3, 15, 22, 31, 9, 10], [1, 2, 4, 5, 6, 8]]);
  await until(() => A.win.CLUser.state.entries.length === 45 && A.win.CLUser.state.entries.every(e => e.status === 'entered'), 6000);

  /* ── 4. 마감 → 응모 확정 → 2인 번호 제출 (불일치 → 정정 → 일치) ── */
  console.log('4. 추첨·정산');
  ctx.setTime(CUT + DR.COMMIT_GRACE_MS + 1000);
  clickAct(O, 'tab', '[data-tab="draw"]'); await until(() => /제1253회 당첨번호 입력/.test(txt(O, 'view')));
  check('추첨', '추첨 방송 전에는 번호 제출 버튼 잠김', O.doc.querySelector('[data-act="submitDraw"]').disabled === true);
  clickAct(O, 'commit'); await until(() => /응모 확정:\s*완료 · 49장/.test(txt(O, 'view')), 4000);
  check('추첨', '토 12:00 마감 후 응모 49장 확정 (WLD 43 · XRP 4 · USDT 2)', true);
  snap(O, '추첨 탭 — 응모 49장 확정', '오너');
  ctx.setTime(DRAW);
  const fillDraw = async (p, nums, bonus) => {
    clickAct(p, 'tab', '[data-tab="draw"]'); await until(() => { const b = p.doc.querySelector('[data-act="submitDraw"]'); return b && !b.disabled; }, 4000, '제출 버튼 활성');
    nums.forEach((n, i) => { $(p, 'dn' + i).value = n; }); $(p, 'dnb').value = bonus;
    clickAct(p, 'submitDraw'); await modalOk(p, {});
  };
  await fillDraw(E, [3, 15, 22, 31, 38, 45], BONUS);     /* 임원이 실수로 44 대신 45 입력 */
  await until(() => /관리자 1명의 일치 제출을 기다립니다/.test(toastOf(E)), 4000);
  check('추첨', '1명 제출만으로는 정산 안 됨', ctx.db.dump('cl/payouts') == null);
  await fillDraw(O, WIN, BONUS);
  await sleep(300);
  check('추첨', '두 사람 번호가 다르면(오타) 정산하지 않고 불일치 표시', ctx.db.dump('cl/payouts') == null && ctx.db.dump('cl/draws/1253/conflict') === true, toastOf(O));
  snap(O, '추첨 탭 — 두 관리자 번호 불일치', '오너');
  await fillDraw(E, [44, 38, 31, 22, 15, 3], BONUS);     /* 임원이 정정 (순서는 상관없음) */
  await until(() => ctx.db.dump('cl/payouts') != null, 5000, '정정 후 2인 일치 → 정산');
  check('추첨', '임원이 정정해 2인 일치 → 자동 정산', ctx.db.dump('cl/draws/1253/state') === 'settled');

  const pays = Object.values(ctx.db.dump('cl/payouts'));
  const byKey = pays.map(p => p.coin + ' ' + p.rank + '등 ' + p.amount + '개').sort();
  check('정산', '당첨 등수 자동 판정 (1~4등)', ['USDT4', 'WLD1', 'WLD3', 'XRP1'].join() === pays.map(p => p.coin + p.rank).sort().join(), byKey.join(' / '));
  const w1 = pays.find(p => p.coin === 'WLD' && p.rank === 1), w3 = pays.find(p => p.coin === 'WLD' && p.rank === 3);
  check('정산', 'WLD 43장 → 재원 21.5 → 1등 70% = 15.05개', w1 && w1.amount === '15.05', w1 && w1.amount);
  check('정산', 'WLD 3등 7% = 1.505 → 지급 단위 0.0001 → 1.505개', w3 && w3.amount === '1.505', w3 && w3.amount);
  const byCoin = ctx.db.dump('cl/draws/1253/byCoin');
  fs.writeFileSync(path.join(OUT, 'settlement_byCoin.json'), JSON.stringify({ byCoin, payouts: pays.map(p => ({ coin: p.coin, rank: p.rank, amount: p.amount, status: p.status })) }, null, 2));
  clickAct(O, 'tab', '[data-tab="draw"]'); await until(() => /제1253회는 정산이 끝났습니다/.test(txt(O, 'view')), 4000);
  snap(O, '추첨 탭 — 정산 완료, 회차 이력', '오너', { hideToast: true });
  clickAct(O, 'tab', '[data-tab="pay"]'); await until(() => O.doc.querySelector('[data-act="payFilter"]'), 4000);
  clickAct(O, 'payFilter', '[data-f="all"]'); await until(() => /15\.05/.test(txt(O, 'view')), 4000, '지급대장 전체 4건');
  check('정산', '지급대장(전체)에 당첨 4건과 금액 표시', /15\.05/.test(txt(O, 'view')) && /1\.505/.test(txt(O, 'view')) && /1\.4/.test(txt(O, 'view')));
  snap(O, '지급 탭 — 지급대장 전체 (당첨 4건)', '오너', { hideToast: true });
  clickAct(O, 'tab', '[data-tab="ops"]'); await until(() => /최근 정산 제1253회/.test(txt(O, 'view')), 4000);
  check('정산', '운영센터에 코인별 직전 지급·이월 합계 표시', /16\.555/.test(txt(O, 'view')) && /4\.945/.test(txt(O, 'view')));
  snap(O, '운영센터 — 코인별 정산 합계(직전 지급·이월)', '오너', { hideToast: true });
  const ownerActor = { uid: world.accounts['owner@coinlotto.test'].uid, token: { role: 'owner', email: 'owner@coinlotto.test' } };
  for (const kind of ['draws', 'payouts']) { const r = await routes.dispatch('admin', ctx, ownerActor, { action: 'exportCsv', data: { kind } }); fs.writeFileSync(path.join(OUT, '정산자료_' + kind + '.csv'), r.csv); }
  check('정산', '회차·지급 CSV 내보내기', fs.existsSync(path.join(OUT, '정산자료_draws.csv')));

  /* ── 5. 고객 당첨 조회·청구 → 임원 승인 → 오너 지급 확정 ── */
  console.log('5. 청구·지급');
  $(A, 'winCheckInput').value = w1.serial; A.win.checkMyWin();
  await until(() => /1등 당첨/.test(txt(A, 'winCheckResult')), 3000);
  check('고객', '시리얼로 당첨 조회 → 1등 WLD 15.05개 · 청구 기한 90일', /15\.05개/.test(txt(A, 'winCheckResult')) && /90일/.test(txt(A, 'winCheckResult')));
  snap(A, '당첨 조회 결과 — 1등', '고객A');
  await A.win.CLUser.sync();
  const claimP = A.win.CLUser.claim(w1.id); await until(() => $(A, 'svSheet'));
  $(A, 'svSheetOk').click(); await claimP;
  await until(() => ctx.db.dump('cl/payouts/' + w1.id).status === 'claimed', 3000);
  check('지급', '고객 청구 접수', true);
  clickAct(E, 'tab', '[data-tab="pay"]'); await until(() => E.doc.querySelector('[data-act="approve"]'), 4000);
  snap(E, '지급 탭 — 청구 1건 승인 대기', '임원');
  clickAct(E, 'approve'); await modalOk(E, {});
  await until(() => ctx.db.dump('cl/payouts/' + w1.id).status === 'approved', 3000);
  clickAct(E, 'payFilter', '[data-f="approved"]'); await until(() => /오너의 지급 확정 대기/.test(txt(E, 'view')));
  check('지급', '임원 승인 · 임원 화면에는 지급 확정 버튼 없음', E.doc.querySelector('[data-act="finalize"]') === null);
  clickAct(O, 'tab', '[data-tab="pay"]'); await until(() => O.doc.querySelector('[data-act="payFilter"]'));
  clickAct(O, 'payFilter', '[data-f="approved"]'); await until(() => O.doc.querySelector('[data-act="finalize"]'), 4000);
  clickAct(O, 'finalize'); await modalOk(O, { tx: receipt(ctx, 'WLD', '0x3333333333333333333333333333333333333333', w1.amount) });
  await until(() => /해당 지급이 없습니다/.test(toastOf(O)), 3000);
  check('지급', '엉뚱한 주소로 보낸 송금 해시는 확정 거부', true, toastOf(O));
  clickAct(O, 'finalize'); await modalOk(O, { tx: receipt(ctx, 'WLD', w1.payoutAddress, w1.amount) });
  await until(() => ctx.db.dump('cl/payouts/' + w1.id).status === 'paid', 3000);
  check('지급', '정확한 주소·금액 송금 해시 → 지급 확정', true);
  clickAct(O, 'payFilter', '[data-f="paid"]'); await sleep(300);
  snap(O, '지급 탭 — 지급 완료', '오너', { hideToast: true });
  await A.win.CLUser.sync(); A.win.switchTop('my');
  check('고객', '고객 마이페이지에 지급 완료 표시', /지급 완료/.test(txt(A, 'svAccount')));
  snap(A, '마이페이지 — 지급 완료', '고객A');

  /* ── 6. 감사 로그 · 현황 ── */
  console.log('6. 감사·현황');
  clickAct(O, 'tab', '[data-tab="log"]'); await until(() => /감사 로그/.test(txt(O, 'view')) && /지급 확정/.test(txt(O, 'view')));
  clickAct(O, 'auditCheck'); await until(() => /무결성 정상/.test(toastOf(O)), 3000);
  check('감사', '모든 관리자 행동이 감사 로그에 남고 위변조 검사 정상', (await verifyAuditChain(ctx)).ok === true);
  snap(O, '감사 로그 — 무결성 정상', '오너');
  clickAct(O, 'tab', '[data-tab="ops"]'); await until(() => /최근 정산 제1253회/.test(txt(O, 'view')));
  snap(O, '운영 현황 — 지급 확정 후', '오너', { hideToast: true });

  const errs = [A, B, O, E, S].reduce((a, p) => a.concat(p.errors), []);
  check('전체', '화면 실행 오류 0건', errs.length === 0, errs.slice(0, 3).join(' | '));
  check('전체', '서버 내부 오류 0건', world.lastServerError === undefined, world.lastServerError ? String(world.lastServerError.message) : '');
  [A, B, O, E, S].forEach(p => p.close());
}

main().then(() => {
  const checks = results.filter(r => r.area), fail = checks.filter(r => !r.ok);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ at: new Date().toISOString(), pass: checks.length - fail.length, fail: fail.length, results }, null, 2));
  console.log('\n확인 ' + checks.length + '건 중 통과 ' + (checks.length - fail.length) + ' · 실패 ' + fail.length + ' · 화면 ' + shotNo + '장 → ' + OUT);
  T.closeAll(); process.exit(fail.length ? 1 : 0);
}, (e) => {
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ at: new Date().toISOString(), error: String(e && e.stack || e), results }, null, 2));
  console.error('\n중단: ' + (e && e.stack || e)); T.closeAll(); process.exit(2);
});
