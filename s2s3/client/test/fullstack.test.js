'use strict';
/**
 * 전체 흐름 — 고객 화면(index.html)과 관리자 콘솔(admin.html)을 실제로 조작해
 * 가입 → 지갑 등록 → 번호 선택 → 입금 → 자동 확정 → 2인 번호 제출 → 정산 → 당첨 조회 → 청구 → 승인 → 지급 확정까지 간다.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./harness');
const { H, routes, sleep, until } = T;
const V = require(T.SRV + '/src/vault'), DR = require(T.SRV + '/src/draw');
const { verifyAuditChain } = require(T.SRV + '/src/audit');
const { toAtomic } = require(T.SRV + '/src/util');
const { TRANSFER_TOPIC, pad32 } = require(T.SRV + '/src/chain');
const { Interface } = require(T.SRV + '/node_modules/ethers');
const WIN = [3, 15, 22, 31, 38, 44], BONUS = 7, CUT = H.kst(2026, 12, 5, 12, 0), DRAW = H.kst(2026, 12, 5, 20, 45);
let DIR; test.before(() => { DIR = T.build('server'); });
test.afterEach(() => T.closeAll());

const $ = (p, id) => p.doc.getElementById(id);
const txt = (p, id) => { const e = $(p, id); return e ? e.textContent : ''; };
const clickAct = (p, act, extra) => { const el = p.doc.querySelector('[data-act="' + act + '"]' + (extra || '')); assert.ok(el, '버튼 없음: ' + act + (extra || '')); el.click(); return el; };
async function modalOk(p, values) { await until(() => $(p, 'modal').style.display === 'flex', 3000, '모달 열림'); for (const k of Object.keys(values || {})) { const el = $(p, 'mf_' + k); assert.ok(el, '모달 입력 없음: ' + k); el.value = values[k]; } $(p, 'mOk').click(); await until(() => $(p, 'modal').style.display === 'none'); }
const toastOf = (p) => txt(p, 'toast');
async function pickTickets(p, sets) {                       // 기존 화면의 번호 선택 흐름을 그대로 탄다
  p.win.setStampCount(sets.length); p.win.goToNums();
  for (const s of sets) { s.forEach(n => p.win.toggleNum(n)); p.win.submitTicket(); }
}
async function customer(world, email, wallet) {
  const p = await T.loadPage(DIR, 'index.html', { world, wallet });
  await until(() => p.win.CLUser && p.win.CLUser.pub, 4000, '공개 설정 수신');
  $(p, 'svSignupLink').click();
  $(p, 'loginEmailInput').value = email; $(p, 'loginPwInput').value = 'pass1234';
  p.win.doUserLogin();
  await until(() => p.win.currentUser && p.win.CLUser.state, 4000, '가입·동기화');
  return p;
}
async function adminPage(world, email, wallet) {
  const p = await T.loadPage(DIR, 'admin.html', { world, wallet });
  await until(() => $(p, 'lgEmail'), 4000, '관리자 로그인 화면');
  $(p, 'lgEmail').value = email; $(p, 'lgPw').value = 'adminpass1';
  clickAct(p, world.accounts[email] ? 'login' : 'signup');
  await until(() => p.win.CL.user, 3000, '관리자 로그인');
  return p;
}
/* 실제 체인처럼 새 입금은 항상 '더 뒤' 블록·레저에 들어온다 */
function tick(ctx) { ctx.chain.latest += 500; ctx.chain.ledger += 500; }
function evmDeposit(ctx, o) { tick(ctx); return H.evmLog(ctx, o); }
function xrpDeposit(ctx, o) { tick(ctx); return H.xrpEntry(ctx, o); }
function receipt(ctx, coin, to, units, from) {
  const tok = ctx.cfg.tokens[coin], h = H.hash64(0x77000 + Object.keys(ctx.chain.receipts).length);
  ctx.chain.receipts[h] = { status: '0x1', blockNumber: '0x' + (ctx.chain.latest - 100).toString(16), logs: [{ address: tok.address, logIndex: '0x0',
    data: '0x' + BigInt(toAtomic(units, tok.decimals)).toString(16), topics: [TRANSFER_TOPIC, pad32(from || ctx.cfg.treasuryEvm), pad32(to)] }] };
  return h;
}

test('전체 흐름 — 고객·임원·오너가 화면만으로 한 회차를 끝까지 운영한다', async () => {
  const world = T.makeWorld(), ctx = world.ctx;
  const walletA = T.fakeWallet();

  /* ── 고객 A: 가입 → 화면 구성 확인 ── */
  const A = await customer(world, 'alice@test.com', walletA);
  assert.equal($(A, 'clDemoBadge'), null, '서버 모드에는 데모 표시가 없다');
  assert.equal($(A, 'loginTabPhone').parentNode.style.display, 'none', '문자 인증 탭은 숨긴다');
  assert.equal(txt(A, 'walletAddr').trim(), ctx.cfg.treasuryEvm, '송금 주소는 서버가 알려준 값');
  assert.ok(A.doc.querySelector('#depositQr svg'));
  assert.match(txt(A, 'loginBtn'), /alice@test/);
  assert.equal(A.win.localStorage.getItem('coinlotto_user_v1'), null, '기기 단독 세션은 남기지 않는다');
  const uidA = A.win.currentUser.id;

  /* ── 잘못된 비밀번호·중복 가입은 한국어로 안내 ── */
  const X = await T.loadPage(DIR, 'index.html', { world });
  await until(() => X.win.CLUser.pub);
  $(X, 'loginEmailInput').value = 'alice@test.com'; $(X, 'loginPwInput').value = 'wrong-pass'; X.win.doUserLogin();
  await until(() => /올바르지 않습니다/.test(txt(X, 'loginMsg')));
  $(X, 'svSignupLink').click(); $(X, 'loginPwInput').value = 'pass1234'; X.win.doUserLogin();
  await until(() => /이미 가입된/.test(txt(X, 'loginMsg')));
  assert.equal(X.win.currentUser, null); X.close();

  /* ── 지갑 등록(서명) ── */
  A.win.selectBuyCoin('WLD');
  assert.match(txt(A, 'svBuyPanel'), /보내는 지갑을 먼저 등록/);
  await A.win.CLUser.registerWallet();
  assert.deepEqual(A.win.CLUser.state.wallets, [walletA.wallet.address.toLowerCase()]);
  assert.match(txt(A, 'svBuyPanel'), /보내는 지갑 등록됨/);

  /* ── 번호 먼저 선택 (기존 화면 흐름) → 입금 대기 ── */
  A.win.doTransfer();
  await pickTickets(A, [WIN, [1, 2, 4, 5, 6, 8]]);
  await until(() => Object.keys(ctx.db.dump('cl/queue/' + uidA + '/WLD') || {}).length === 2, 5000, '번호 2장 예약');
  await until(() => /입금 확인 후 자동 확정/.test(txt(A, 'certTicketsList')));
  assert.ok($(A, 'certOverlay').classList.contains('show'));
  let cache = JSON.parse(A.win.localStorage.getItem('wld_serials_v1'));
  assert.equal(cache.length, 2); assert.ok(cache.every(e => !e.depositConfirmed && e.serial === '' && e.owner === uidA));
  A.win.openCert();                                         // 증서를 다시 열어도 서버에 또 보내지 않는다
  await sleep(120);
  assert.equal(Object.keys(ctx.db.dump('cl/queue/' + uidA + '/WLD')).length, 2);

  /* ── 실제 입금 43개 → 서버가 확인 → 예약한 2장 자동 확정 + 41장 번호 미선택 ── */
  evmDeposit(ctx, { coin: 'WLD', from: walletA.wallet.address, units: 43 });
  await routes.runScans(ctx);
  await A.win.CLUser.sync();
  assert.ok(A.win.__toasts.some(t => /응모권 2장이 확정/.test(t)), A.win.__toasts.join(' | '));
  cache = JSON.parse(A.win.localStorage.getItem('wld_serials_v1'));
  assert.equal(cache.length, 2); assert.ok(cache.every(e => e.depositConfirmed && /^W-[0-9A-Z]{4}-/.test(e.serial) && e.round === 1253));
  A.win.switchTop('my');
  assert.match(txt(A, 'svAccount'), /번호를 아직 고르지 않은 응모권/); assert.match(txt(A, 'svAccount'), /WLD\s*41장/);
  assert.match(txt(A, 'svAccount'), new RegExp(uidA));
  /* 번호 고르기 → 대기 없이 즉시 확정되고 증서에 시리얼이 바로 찍힌다 */
  A.win.CLUser.pickNumbers('WLD');
  await pickTickets(A, [[3, 15, 22, 31, 38, 45]]);
  await until(() => A.win.CLUser.lastCert && A.win.CLUser.lastCert.items[0].state === 'entered', 5000, '즉시 확정');
  assert.match(txt(A, 'certTicketsList'), /W-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/);
  await until(() => /WLD\s*40장/.test(txt(A, 'svAccount')), 4000, '남은 40장 표시');
  /* 나머지 40장은 낙첨 번호로 한꺼번에 접수 (같은 서버 경로) */
  await routes.dispatch('user', ctx, { uid: uidA, token: { email: 'alice@test.com' } }, { action: 'reserveNumbers', data: { coin: 'WLD', list: Array.from({ length: 40 }, () => [1, 2, 4, 5, 6, 8]) } });
  await A.win.CLUser.sync();
  assert.ok(A.win.CLUser.state.entries.length === 43 && A.win.CLUser.state.entries.every(e => e.status === 'entered'));
  assert.doesNotMatch(txt(A, 'svAccount'), /번호를 아직 고르지 않은/);

  /* ── 고객 B: XRP — 태그로 귀속 ── */
  const B = await customer(world, 'bob@test.com');
  B.win.selectBuyCoin('XRP');
  await until(() => $(B, 'svXrpTag'), 3000, 'XRP 태그 표시');
  const tag = Number(txt(B, 'svXrpTag'));
  assert.equal(txt(B, 'walletAddr').trim(), ctx.cfg.treasuryXrp);
  B.win.CLUser.copyTag(); assert.equal(B.win.__clip, String(tag));
  xrpDeposit(ctx, { from: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe', xrp: 4, tag });
  await routes.runScans(ctx); await B.win.CLUser.sync();
  assert.ok(B.win.__toasts.some(t => /응모권 4장 발급/.test(t)));
  B.win.CLUser.pickNumbers('XRP');
  await pickTickets(B, [WIN, [1, 2, 4, 5, 6, 8], [1, 2, 4, 5, 6, 9], [1, 2, 4, 5, 6, 10]]);
  await until(() => B.win.CLUser.state.entries.filter(e => e.status === 'entered').length === 4, 6000, 'XRP 4장 확정');
  // WLD 화면으로 바꾸면 지갑이 없는 휴대폰 브라우저용 안내가 나온다
  B.win.selectBuyCoin('WLD'); assert.match($(B, 'svBuyPanel').innerHTML, /metamask\.app\.link\/dapp\/coinlotto\.test/);

  /* ── 관리자: 최초 오너 설정 ── */
  const O = await adminPage(world, 'owner@coinlotto.test');
  await until(() => /관리자 권한이 없습니다/.test(txt(O, 'view')));
  clickAct(O, 'bootstrap'); await until(() => /이메일 인증/.test(toastOf(O)), 3000, '미인증 계정은 오너가 될 수 없다');
  world.accounts['owner@coinlotto.test'].emailVerified = true;
  clickAct(O, 'bootstrap'); await until(() => $(O, 'tabs').style.display === 'flex', 4000, '오너 화면');
  assert.match(txt(O, 'roleBadge'), /오너/);
  assert.equal($(O, 'tabs').children.length, 7, '오너는 7개 탭 전부');
  await until(() => /제 1253 회/.test(txt(O, 'view')));
  assert.match(txt(O, 'view'), /번호 미선택\s*0/);

  /* ── 임원 계정 만들고 권한 부여 ── */
  const E = await adminPage(world, 'exec@coinlotto.test');
  await until(() => /관리자 권한이 없습니다/.test(txt(E, 'view')));
  clickAct(E, 'bootstrap'); await until(() => /지정된 계정이 아닙니다|이미 설정/.test(toastOf(E)), 3000, '다른 계정은 오너가 될 수 없다');
  clickAct(O, 'tab', '[data-tab="sys"]'); await until(() => /관리자 추가/.test(txt(O, 'view')));
  clickAct(O, 'role', '[data-email=""]'); await modalOk(O, { email: 'exec@coinlotto.test', role: 'exec' });
  await until(() => /exec@coinlotto\.test/.test(txt(O, 'view')), 3000, '명부에 임원 추가');
  clickAct(E, 'recheck'); await until(() => $(E, 'tabs').style.display === 'flex');
  assert.match(txt(E, 'roleBadge'), /임원/);
  assert.deepEqual(Array.from($(E, 'tabs').children).map(t => t.dataset.tab), ['ops', 'dep', 'draw', 'pay', 'vault', 'log'], '임원에게는 설정 탭이 없다');

  /* ── 미매칭 입금: 거래소에서 온 USDT → 임원이 근거 메모와 함께 귀속 ── */
  evmDeposit(ctx, { coin: 'USDT', from: '0x5555555555555555555555555555555555555555', units: 2 });
  clickAct(E, 'tab', '[data-tab="dep"]'); await until(() => /미매칭 입금 0건/.test(txt(E, 'view')));
  clickAct(E, 'scan'); await until(() => /미매칭 입금 1건/.test(txt(E, 'view')), 4000, '스캔 후 미매칭 1건');
  clickAct(E, 'assign'); await modalOk(E, { uid: uidA, memo: 'ok' });
  await until(() => /메모를 5자 이상/.test(toastOf(E)), 3000, '메모가 부실하면 거부');
  clickAct(E, 'assign'); await modalOk(E, { uid: uidA, memo: '바이낸스 출금 캡쳐로 TX 대조 완료' });
  await until(() => /미매칭 입금 0건/.test(txt(E, 'view')), 4000, '귀속 완료');
  await A.win.CLUser.sync();
  A.win.CLUser.pickNumbers('USDT');
  await pickTickets(A, [[3, 15, 22, 31, 9, 10], [1, 2, 4, 5, 6, 8]]);                    // USDT 4등 1장
  await until(() => A.win.CLUser.state.entries.length === 45 && A.win.CLUser.state.entries.every(e => e.status === 'entered'), 6000);

  /* ── 토요일: 마감 → 응모 확정 → 추첨 → 2인 번호 제출 ── */
  ctx.setTime(CUT + DR.COMMIT_GRACE_MS + 1000);
  clickAct(O, 'tab', '[data-tab="draw"]');
  await until(() => /제1253회 당첨번호 입력/.test(txt(O, 'view')));
  assert.match(txt(O, 'view'), /응모 확정:\s*미완료/);
  assert.equal(O.doc.querySelector('[data-act="submitDraw"]').disabled, true, '추첨 방송 전에는 제출할 수 없다');
  clickAct(O, 'commit'); await until(() => /응모 확정:\s*완료 · 49장/.test(txt(O, 'view')), 4000, '응모 49장 확정');
  ctx.setTime(DRAW);
  const fillDraw = async (p, nums, bonus) => {
    clickAct(p, 'tab', '[data-tab="draw"]'); await until(() => { const b = p.doc.querySelector('[data-act="submitDraw"]'); return b && !b.disabled; }, 4000, '제출 버튼 활성');
    nums.forEach((n, i) => { $(p, 'dn' + i).value = n; }); $(p, 'dnb').value = bonus;
    clickAct(p, 'submitDraw'); await modalOk(p, {});
  };
  await fillDraw(E, [44, 38, 31, 22, 15, 3], BONUS);
  await until(() => /관리자 1명의 일치 제출을 기다립니다/.test(toastOf(E)), 4000, '1명 제출 — 대기');
  assert.equal(ctx.db.dump('cl/payouts'), null, '한 명만으로는 정산되지 않는다');
  await until(() => /제출함 \(번호는 확정 후 공개\)|내 제출/.test(txt(E, 'view')));
  clickAct(O, 'tab', '[data-tab="draw"]'); await until(() => /exec@coinlotto\.test/.test(txt(O, 'view')));
  assert.doesNotMatch(O.doc.getElementById('view').innerHTML.split('회차 이력')[0], /class="ball">44</, '다른 관리자가 낸 번호는 확정 전까지 보이지 않는다');
  await fillDraw(O, WIN, BONUS);
  await until(() => /정산 완료 — 당첨 4건/.test(toastOf(O)), 5000, '2인 일치 → 자동 정산');
  await until(() => /제1253회는 정산이 끝났습니다/.test(txt(O, 'view')));
  const pays = Object.values(ctx.db.dump('cl/payouts'));
  assert.deepEqual(pays.map(p => p.coin + p.rank).sort(), ['USDT4', 'WLD1', 'WLD3', 'XRP1'], '당첨 4건: WLD 1등·3등, XRP 1등, USDT 4등');

  /* ── 고객: 당첨 조회(통지 없음) → 청구 ── */
  const first = pays.find(p => p.coin === 'WLD' && p.rank === 1);
  $(A, 'winCheckInput').value = first.serial.toLowerCase(); A.win.checkMyWin();
  await until(() => /1등 당첨/.test(txt(A, 'winCheckResult')), 3000, '당첨 조회');
  assert.equal(first.amount, '15.05', '43장 → 재원 21.5 → 1등 15.05개 (소수점 지급)'); assert.match(txt(A, 'winCheckResult'), /WLD 15\.05개/);
  assert.match(txt(A, 'winCheckResult'), /청구 가능 — 남은 90일/); assert.match(txt(A, 'winCheckResult'), /청구하지 않으면 지급되지 않습니다/);
  $(A, 'winCheckInput').value = 'W-ZZZZ-ZZZZ-ZZZZ'; A.win.checkMyWin();
  await until(() => /일치하는 응모 기록이 없습니다/.test(txt(A, 'winCheckResult')));
  await A.win.CLUser.sync();
  assert.match(txt(A, 'svAccount'), /제1253회 1등/); assert.match(txt(A, 'svAccount'), /청구 기한 90일 남음/);
  const claimP = A.win.CLUser.claim(first.id);
  await until(() => $(A, 'svSheet'));
  assert.equal($(A, 'svf_address').value, walletA.wallet.address.toLowerCase(), '서명으로 등록한 지갑이 기본 지급 주소');
  $(A, 'svSheetOk').click(); await claimP;
  await until(() => ctx.db.dump('cl/payouts/' + first.id).status === 'claimed', 3000, '청구 접수');
  assert.match(txt(A, 'svAccount'), /청구접수 · 처리 중/);

  /* ── 임원 승인 → 임원은 확정 불가 → 오너가 송금 해시로 확정 ── */
  clickAct(E, 'tab', '[data-tab="pay"]'); await until(() => E.doc.querySelector('[data-act="approve"]'), 4000, '승인 버튼');
  clickAct(E, 'approve'); await modalOk(E, {});
  await until(() => ctx.db.dump('cl/payouts/' + first.id).status === 'approved', 3000, '승인');
  clickAct(E, 'payFilter', '[data-f="approved"]'); await until(() => /오너의 지급 확정 대기/.test(txt(E, 'view')));
  assert.equal(E.doc.querySelector('[data-act="finalize"]'), null, '임원 화면에는 지급 확정 버튼이 없다');
  clickAct(O, 'tab', '[data-tab="pay"]'); await until(() => O.doc.querySelector('[data-act="payFilter"]'));
  clickAct(O, 'payFilter', '[data-f="approved"]'); await until(() => O.doc.querySelector('[data-act="finalize"]'), 4000, '확정 버튼');
  clickAct(O, 'batchCopy', '[data-coin="WLD"]'); await until(() => O.win.__clip);
  assert.match(O.win.__clip, new RegExp('^' + first.payoutAddress + ',' + first.amount.replace('.', '\\.') + ',' + first.id + '$'));
  clickAct(O, 'finalize'); await modalOk(O, { tx: receipt(ctx, 'WLD', '0x3333333333333333333333333333333333333333', first.amount) });
  await until(() => /해당 지급이 없습니다/.test(toastOf(O)), 3000, '엉뚱한 주소로 보낸 송금은 인정되지 않는다');
  clickAct(O, 'finalize'); await modalOk(O, { tx: receipt(ctx, 'WLD', first.payoutAddress, first.amount) });
  await until(() => ctx.db.dump('cl/payouts/' + first.id).status === 'paid', 3000, '지급 확정');
  await A.win.CLUser.sync();
  assert.match(txt(A, 'svAccount'), /지급 완료/);
  $(A, 'winCheckInput').value = first.serial; A.win.checkMyWin(); await until(() => /지급 완료/.test(txt(A, 'winCheckResult')));

  /* ── 감사로그 · 내보내기 ── */
  clickAct(O, 'tab', '[data-tab="log"]'); await until(() => /감사 로그/.test(txt(O, 'view')) && /지급 확정/.test(txt(O, 'view')));
  clickAct(O, 'auditCheck'); await until(() => /무결성 정상/.test(toastOf(O)), 3000);
  clickAct(O, 'csv', '[data-kind="payouts"]'); await until(() => /COINLOTTO_payouts_.*\.csv/.test(toastOf(O)), 3000);
  assert.equal((await verifyAuditChain(ctx)).ok, true);
  clickAct(O, 'tab', '[data-tab="ops"]'); await until(() => /최근 정산 제1253회/.test(txt(O, 'view')));
  const stillWon = Object.values(ctx.db.dump('cl/payouts')).filter(p => p.status === 'won').length;
  assert.match(txt(O, 'view'), new RegExp('당첨확정·미청구\\s*' + stillWon));

  /* ── 로그아웃하면 기기에 남는 것이 없다 ── */
  A.win.userLogout(); await until(() => A.win.currentUser === null);
  assert.equal(A.win.localStorage.getItem('wld_serials_v1'), '[]'); assert.equal(txt(A, 'svAccount'), '');
  for (const p of [A, B, O, E]) { assert.deepEqual(p.errors, [], '런타임 오류 없음'); p.close(); }
  assert.equal(world.lastServerError, undefined, '서버 내부 오류 없음');
});

test('금고 경로 — 관리자·고객 화면이 보내는 트랜잭션이 컨트랙트 규격과 정확히 일치한다', async () => {
  const VAULT = '0x9999999999999999999999999999999999999999';
  const world = T.makeWorld({ vaultAddress: VAULT, drawQuorum: 1 }), ctx = world.ctx;
  const chainState = { commit: null, finalized: 0, free: '0', root: '0x' + '0'.repeat(64) };
  ctx.vaultReader = {
    commitOf: async () => chainState.commit || { root: '0x' + '0'.repeat(64), count: 0, at: 0 },
    drawOf: async () => ({ nums: chainState.finalized ? WIN : [0, 0, 0, 0, 0, 0], bonus: chainState.finalized ? BONUS : 0, finalizedAt: chainState.finalized }),
    payoutOf: async () => ({ root: chainState.root, total: '0', claimed: '0', activeAt: 0, deadline: 0, released: false }),
    unreservedOf: async () => chainState.free
  };
  const walletA = T.fakeWallet(), signer = T.fakeWallet();
  const A = await customer(world, 'alice@test.com', walletA);
  await A.win.CLUser.registerWallet();
  A.win.selectBuyCoin('WLD'); A.win.doTransfer(); await pickTickets(A, [WIN]);
  await until(() => A.win.CLUser.lastCert);
  evmDeposit(ctx, { coin: 'WLD', from: walletA.wallet.address, units: 41 }); await routes.runScans(ctx); await A.win.CLUser.sync();
  const uidA = A.win.currentUser.id, losing = Array.from({ length: 40 }, () => [1, 2, 4, 5, 6, 8]);
  await routes.dispatch('user', ctx, { uid: uidA, token: { email: 'alice@test.com' } }, { action: 'reserveNumbers', data: { coin: 'WLD', list: losing } });
  await A.win.CLUser.sync();
  assert.equal(A.win.CLUser.state.entries.filter(e => e.status === 'entered').length, 41);

  world.accounts['owner@coinlotto.test'] = { uid: 'uid-owner', email: 'owner@coinlotto.test', password: 'adminpass1', emailVerified: true }; ctx.addUser('uid-owner', 'owner@coinlotto.test');
  await require(T.SRV + '/src/admin').bootstrapOwner(ctx, { uid: 'uid-owner', email: 'owner@coinlotto.test', emailVerified: true });
  const O = await adminPage(world, 'owner@coinlotto.test', signer);
  await until(() => $(O, 'tabs').style.display === 'flex');

  ctx.setTime(CUT + DR.COMMIT_GRACE_MS + 1000);
  clickAct(O, 'tab', '[data-tab="vault"]'); await until(() => /온체인 금고/.test(txt(O, 'view')) && /① 응모 확정/.test(txt(O, 'view')));
  await routes.dispatch('admin', ctx, { uid: 'uid-owner', token: { role: 'owner' } }, { action: 'commitNow', data: { round: 1253 } });
  $(O, 'vRound').value = 1253; clickAct(O, 'vaultRound'); await until(() => O.doc.querySelector('[data-act="vCommit"]'), 4000, '응모 확정 전송 버튼');
  const commit = ctx.db.dump('cl/draws/1253/commit');
  clickAct(O, 'vCommit'); await until(() => signer.sent.length === 1);
  assert.equal(signer.sent[0].to, VAULT); assert.equal(signer.sent[0].from, signer.wallet.address.toLowerCase());
  assert.equal(signer.sent[0].data, V.IFACE.encodeFunctionData('commitEntries', [1253, commit.root, commit.count]));
  chainState.commit = { root: commit.root, count: commit.count, at: 1 };

  ctx.setTime(DRAW);
  await routes.dispatch('admin', ctx, { uid: 'uid-owner', token: { role: 'owner' } }, { action: 'submitDrawNumbers', data: { round: 1253, nums: WIN, bonus: BONUS } });
  clickAct(O, 'vaultRound'); await until(() => O.doc.querySelector('[data-act="vDraw"]'), 4000, '번호 승인 버튼');
  assert.match(txt(O, 'view'), /온체인 기록 일치 · 41장/);
  clickAct(O, 'vDraw'); await until(() => signer.sent.length === 2);
  assert.equal(signer.sent[1].data, V.IFACE.encodeFunctionData('finalizeDraw', [1253, WIN, BONUS]));
  chainState.finalized = 1;

  clickAct(O, 'vaultRound'); await until(() => O.doc.querySelector('[data-act="vPrepare"][data-coin="WLD"]'));
  clickAct(O, 'vPrepare', '[data-coin="WLD"]'); await until(() => O.doc.querySelector('[data-act="vFund"][data-coin="WLD"]'), 4000, '루트 준비 → 송금 버튼');
  const prep = ctx.db.dump('cl/vault/1253/WLD');
  assert.equal(prep.count, 1); assert.equal(prep.total, (1435n * 10n ** 16n).toString(), '41장 → 재원 20.5 → 1등 14.35 (소수점 지급)');
  assert.equal(O.doc.querySelector('[data-act="vPublish"][data-coin="WLD"]').disabled, true, '금고 잔액이 부족하면 루트 승인 버튼이 잠긴다');
  clickAct(O, 'vFund', '[data-coin="WLD"]'); await modalOk(O, {}); await until(() => signer.sent.length === 3);
  const erc = new Interface(['function transfer(address,uint256)']);
  assert.equal(signer.sent[2].to, ctx.cfg.tokens.WLD.address); assert.equal(signer.sent[2].data, erc.encodeFunctionData('transfer', [VAULT, prep.total]));
  chainState.free = prep.total;
  clickAct(O, 'vaultRound'); await until(() => { const b = O.doc.querySelector('[data-act="vPublish"][data-coin="WLD"]'); return b && !b.disabled; }, 4000, '루트 승인 버튼 활성');
  clickAct(O, 'vPublish', '[data-coin="WLD"]'); await until(() => signer.sent.length === 4);
  assert.equal(signer.sent[3].data, V.IFACE.encodeFunctionData('publishRoot', [1253, prep.token, prep.root, prep.total, prep.deadlineSec]));

  /* 고객: 금고 건은 수동 청구 대신 '금고에서 수령' — 서버가 준 증명으로 claim 호출 */
  await A.win.CLUser.sync();
  assert.match(txt(A, 'svAccount'), /금고에서 수령/); assert.equal(A.doc.querySelector('#svAccount button[onclick*="CLUser.claim("]'), null, '금고 건에는 수동 청구 버튼이 없다');
  const pay = Object.values(ctx.db.dump('cl/payouts'))[0];
  await A.win.CLUser.vaultClaim(pay.id);
  assert.equal(walletA.sent.length, 1); assert.equal(walletA.sent[0].to, VAULT);
  assert.equal(walletA.sent[0].data, V.IFACE.encodeFunctionData('claim', [1253, prep.token, 0, walletA.wallet.address, prep.total, pay.vault.proof || []]));
  for (const p of [A, O]) { assert.deepEqual(p.errors, []); p.close(); }
});

test('소액 회차 — 3장만 있어도 1등 1.05개 지급·청구 가능 / 지급액 0 건은 당첨 축하로 표시하지 않는다', async () => {
  const world = T.makeWorld({ drawQuorum: 1 }), ctx = world.ctx, wallet = T.fakeWallet();
  const A = await customer(world, 'small@test.com', wallet);
  await A.win.CLUser.registerWallet();
  A.win.selectBuyCoin('WLD'); A.win.doTransfer(); await pickTickets(A, [WIN, [1, 2, 4, 5, 6, 8], [1, 2, 4, 5, 6, 9]]);
  await until(() => A.win.CLUser.lastCert);
  evmDeposit(ctx, { coin: 'WLD', from: wallet.wallet.address, units: 3 }); await routes.runScans(ctx); await A.win.CLUser.sync();
  ctx.db._set(['cl', 'admins', 'adm-1'], { role: 'owner', email: 'o@test.com' });
  const adm = { uid: 'adm-1', token: { role: 'owner' } };
  ctx.setTime(CUT + DR.COMMIT_GRACE_MS + 1000); await routes.dispatch('admin', ctx, adm, { action: 'commitNow', data: { round: 1253 } });
  ctx.setTime(DRAW); await routes.dispatch('admin', ctx, adm, { action: 'submitDrawNumbers', data: { round: 1253, nums: WIN, bonus: BONUS } });
  const pay = Object.values(ctx.db.dump('cl/payouts'))[0];
  assert.equal(pay.rank, 1); assert.equal(pay.amount, '1.05', '3장 → 재원 1.5 → 1등 70% = 1.05 (예전 1개 단위 규칙이면 0)');
  assert.equal(pay.status, 'won');
  $(A, 'winCheckInput').value = pay.serial; A.win.checkMyWin();
  await until(() => /1\.05개/.test(txt(A, 'winCheckResult')), 3000, '1.05개 당첨 표시');
  assert.doesNotMatch(txt(A, 'winCheckResult'), /지급액이 없습니다/);
  await A.win.CLUser.sync();
  assert.ok(A.doc.querySelector('#svAccount button[onclick*="CLUser.claim("]'), '소액 당첨도 청구 버튼이 있다');
  // 방어 경로: 지급 최소단위 미만으로 0이 된 건(소수점 지급 이후 사실상 발생하지 않음)을 강제로 만들어 화면 처리를 확인
  ctx.db._set(['cl', 'payouts', pay.id, 'amount'], '0'); ctx.db._set(['cl', 'payouts', pay.id, 'amountUnits'], 0); ctx.db._set(['cl', 'payouts', pay.id, 'status'], 'zero');
  ctx.db._set(['cl', 'payoutPublic', pay.serial, 'amount'], '0'); ctx.db._set(['cl', 'payoutPublic', pay.serial, 'status'], 'zero');
  $(A, 'winCheckInput').value = pay.serial; A.win.checkMyWin();
  await until(() => /지급액이 없습니다/.test(txt(A, 'winCheckResult')), 3000, '지급액 0 안내');
  assert.doesNotMatch(txt(A, 'winCheckResult'), /🎉|청구 가능|처리 중/);
  await A.win.CLUser.sync();
  assert.match(txt(A, 'svAccount'), /지급액 없음/); assert.equal(A.doc.querySelector('#svAccount button[onclick*="CLUser.claim("]'), null, '청구 버튼이 없다');
  assert.deepEqual(A.errors, []);
});

test('World Chain 안내 — 서버가 World Chain 도 받으면 WLD 구입 화면에 표시, 꺼지면 Optimism 만 (USDT 는 늘 Optimism)', async () => {
  const on = T.makeWorld();
  const A = await T.loadPage(DIR, 'index.html', { world: on, wallet: T.fakeWallet() });
  await until(() => A.win.CLUser && A.win.CLUser.pub, 4000, '공개 설정 수신');
  assert.deepEqual(A.win.CLUser.pub.config.networks.WLD, ['worldchain', 'optimism']);
  assert.match(txt(A, 'coinInfo-WLD'), /World Chain · Optimism/);
  assert.match(txt(A, 'svWcNote'), /World App/);
  assert.match(txt(A, 'coinInfo-USDT'), /Optimism Mainnet/); assert.doesNotMatch(txt(A, 'coinInfo-USDT'), /World Chain/);
  A.close();
  const off = T.makeWorld({ worldChain: false });
  const B = await T.loadPage(DIR, 'index.html', { world: off, wallet: T.fakeWallet() });
  await until(() => B.win.CLUser && B.win.CLUser.pub, 4000, '공개 설정 수신');
  assert.deepEqual(B.win.CLUser.pub.config.networks.WLD, ['optimism']);
  assert.doesNotMatch(txt(B, 'coinInfo-WLD'), /World Chain/); assert.equal($(B, 'svWcNote'), null);
});

test('World Chain 안내 — 다른 언어에서도 번역되어 보인다 (영어·일본어)', async () => {
  for (const [lang, re] of [['en', /accepted on both World Chain and Optimism/], ['ja', /World ChainとOptimismの両方/]]) {
    const p = await T.loadPage(DIR, 'index.html', { world: T.makeWorld(), wallet: T.fakeWallet(), lang });
    await until(() => p.win.CLUser && p.win.CLUser.pub && p.win.CLI18N && p.win.CLI18N.lang() === lang, 4000, lang + ' 적용');
    await until(() => re.test(txt(p, 'svWcNote')), 3000, lang + ' 안내 번역');
    assert.doesNotMatch(txt(p, 'svWcNote'), /[가-힣]/);
    p.close();
  }
});
