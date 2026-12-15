'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('ethers');
const D = require('../src/deposits');
const { verifyAuditChain } = require('../src/audit');
const { makeCtx, evmLog, xrpEntry, registerSigned, ADMINS } = require('./helpers');
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const entriesOf = (ctx, uid) => Object.entries(ctx.db.dump('cl/entries') || {}).filter(([, e]) => e.uid === uid);

test('지갑 등록 — 서명으로 소유를 증명해야 한다', async () => {
  const ctx = makeCtx(), w = Wallet.createRandom(), other = Wallet.createRandom();
  const badSig = await other.signMessage(D.walletMessage('u1', w.address));
  await rejects(D.registerWallet(ctx, 'u1', { address: w.address, signature: badSig }), /일치하지 않습니다/);
  const sigForU1 = await w.signMessage(D.walletMessage('u1', w.address));
  await rejects(D.registerWallet(ctx, 'attacker', { address: w.address, signature: sigForU1 }), /일치하지 않습니다/, 'uid가 메시지에 묶여 있어 서명 재사용 불가');
  await rejects(D.registerWallet(ctx, 'u1', { address: w.address, signature: 'garbage' }), /서명 형식/);
  await D.registerWallet(ctx, 'u1', { address: w.address, signature: sigForU1 });
  await D.registerWallet(ctx, 'u1', { address: w.address, signature: sigForU1 });   // 같은 계정 재등록은 무해
  assert.equal(ctx.db.dump('cl/wallets/evm/' + w.address.toLowerCase()).uid, 'u1');
  assert.equal(ctx.db.dump('cl/users/u1/payout/WLD').address, w.address.toLowerCase(), '지급 주소 기본값');
  await rejects(D.registerWallet(ctx, null, { address: w.address, signature: sigForU1 }), /로그인/);
});

test('EVM 입금 → 자동 발급, 재스캔해도 중복 없음', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1');
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 3 });
  evmLog(ctx, { coin: 'USDT', from: w.address, units: 2 });
  const r1 = await D.scanEvm(ctx);
  assert.equal(r1.found, 2); assert.equal(r1.credited, 2);
  const mine = entriesOf(ctx, 'u1');
  assert.equal(mine.length, 5);
  assert.equal(mine.filter(([, e]) => e.coin === 'WLD').length, 3);
  const serials = mine.map(([, e]) => e.serial);
  assert.equal(new Set(serials).size, 5, '시리얼 유일');
  serials.forEach(s => assert.match(s, /^[WU]-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/));
  ctx.db.ref('cl/state/evm/lastBlock').set(ctx.chain.latest - 5000);      // 강제로 같은 구간 재스캔
  const r2 = await D.scanEvm(ctx);
  assert.equal(r2.found, 0, '같은 로그는 다시 계상되지 않는다');
  assert.equal(entriesOf(ctx, 'u1').length, 5);
});

test('EVM — 가짜 토큰·다른 수신처·미확정 블록은 인정하지 않는다', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1');
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 100, tokenAddress: '0x9999999999999999999999999999999999999999' });
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 100, to: '0x2222222222222222222222222222222222222222' });
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 4, block: ctx.chain.latest - 3 });   // 확인 수 부족
  let r = await D.scanEvm(ctx);
  assert.equal(r.found, 0); assert.equal(entriesOf(ctx, 'u1').length, 0);
  ctx.chain.latest += 100;
  r = await D.scanEvm(ctx);
  assert.equal(r.credited, 1); assert.equal(entriesOf(ctx, 'u1').length, 4, '확인 수가 차면 그때 발급');
});

test('EVM — 소수 금액: 2.5개는 2장, 0.5개는 먼지 처리', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1');
  const a = evmLog(ctx, { coin: 'WLD', from: w.address, atomic: '2500000000000000000' });
  const b = evmLog(ctx, { coin: 'USDT', from: w.address, atomic: '500000' });
  await D.scanEvm(ctx);
  assert.equal(entriesOf(ctx, 'u1').length, 2);
  const da = ctx.db.dump('cl/deposits/evm_' + a.transactionHash + '_0'), dbb = ctx.db.dump('cl/deposits/evm_' + b.transactionHash + '_0');
  assert.equal(da.remainderAtomic, '500000000000000000'); assert.equal(dbb.status, 'dust');
});

test('미등록 지갑 입금 → 미매칭 → 나중에 등록하면 소급 발급', async () => {
  const ctx = makeCtx(), w = Wallet.createRandom();
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 7 });
  const r = await D.scanEvm(ctx);
  assert.equal(r.unmatched, 1);
  assert.equal(Object.keys(ctx.db.dump('cl/unmatched')).length, 1);
  await registerSigned(ctx, D, 'late', w);
  assert.equal(entriesOf(ctx, 'late').length, 7);
  assert.equal(ctx.db.dump('cl/unmatched'), null, '대기열에서 빠진다');
});

test('XRP — 태그 귀속, 부분결제 공격·IOU·실패·미검증 거부', async () => {
  const ctx = makeCtx();
  const { tag } = await D.getXrpTag(ctx, 'u1');
  assert.equal((await D.getXrpTag(ctx, 'u1')).tag, tag, '태그는 계정당 하나로 고정');
  const sender = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
  xrpEntry(ctx, { from: sender, xrp: 5, tag });                                             // 정상 5장
  xrpEntry(ctx, { from: sender, tag, amountField: '1000000000', delivered: '1000000' });    // Amount 1000 XRP, 실제 전달 1 XRP
  xrpEntry(ctx, { from: sender, tag, delivered: { currency: 'USD', issuer: sender, value: '1000' } });  // 발행토큰
  xrpEntry(ctx, { from: sender, xrp: 50, tag, result: 'tecPATH_DRY' });                     // 실패 거래
  xrpEntry(ctx, { from: sender, xrp: 50, tag, validated: false });                          // 미검증
  xrpEntry(ctx, { from: sender, xrp: 50, tag, type: 'OfferCreate' });
  xrpEntry(ctx, { from: sender, xrp: 9 });                                                  // 태그 없음 → 미매칭
  xrpEntry(ctx, { from: sender, xrp: 9, tag: 123 });                                        // 모르는 태그 → 미매칭
  const r = await D.scanXrp(ctx);
  assert.equal(entriesOf(ctx, 'u1').length, 6, '5장 + 부분결제는 실제 전달된 1 XRP만 인정');
  assert.equal(r.unmatched, 2);
  const r2 = await D.scanXrp(ctx); assert.equal(r2.found, 0);
});

test('XRP — 페이지가 여러 장이어도 빠짐없이 읽는다', async () => {
  const ctx = makeCtx(); ctx.chain.pageSize = 3;
  const { tag } = await D.getXrpTag(ctx, 'u1');
  for (let i = 0; i < 10; i++) xrpEntry(ctx, { from: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe', xrp: 1, tag, ledger: ctx.chain.ledger - 20 + i });
  await D.scanXrp(ctx);
  assert.equal(entriesOf(ctx, 'u1').length, 10);
  assert.equal(ctx.db.dump('cl/state/xrp/lastLedger'), ctx.chain.ledger);
});

test('수동 귀속 — 임원 이상, 메모 필수, 본인 귀속 금지, 감사 기록', async () => {
  const ctx = makeCtx(); ctx.addUser('u9'); ctx.addUser(ADMINS.exec.uid);
  const log = evmLog(ctx, { coin: 'USDT', from: Wallet.createRandom().address, units: 4 });
  await D.scanEvm(ctx);
  const id = 'evm_' + log.transactionHash + '_0';
  assert.equal((await D.listUnmatched(ctx, ADMINS.staff)).length, 1, '직원은 조회 가능');
  await rejects(D.assignDeposit(ctx, ADMINS.staff, { depositId: id, uid: 'u9', memo: '거래소 출금 확인' }), /권한이 없습니다/);
  await rejects(D.assignDeposit(ctx, ADMINS.exec, { depositId: id, uid: 'u9', memo: 'ok' }), /메모/);
  await rejects(D.assignDeposit(ctx, ADMINS.exec, { depositId: id, uid: ADMINS.exec.uid, memo: '내 계정으로 귀속' }), /본인 계정/);
  await rejects(D.assignDeposit(ctx, ADMINS.exec, { depositId: id, uid: 'ghost', memo: '없는 계정으로 귀속' }), /계정이 없습니다/);
  await D.assignDeposit(ctx, ADMINS.exec, { depositId: id, uid: 'u9', memo: '바이낸스 출금 내역 캡쳐 확인' });
  assert.equal(entriesOf(ctx, 'u9').length, 4);
  await rejects(D.assignDeposit(ctx, ADMINS.owner, { depositId: id, uid: 'u9', memo: '다시 귀속 시도' }), /미매칭 상태/);
  const a = Object.values(ctx.db.dump('cl/audit'));
  assert.equal(a.length, 1); assert.equal(a[0].action, '입금 수동 귀속'); assert.match(a[0].detail, /바이낸스/);
  assert.equal((await verifyAuditChain(ctx)).ok, true);
});

test('발급 도중 중단 → 재개해도 중복·덮어쓰기 없음', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1');
  const log = evmLog(ctx, { coin: 'WLD', from: w.address, units: 3 });
  await D.scanEvm(ctx);
  const id = 'evm_' + log.transactionHash + '_0';
  // 사용자가 첫 응모권에 번호를 고른 뒤, 발급이 중간에 끊긴 상태로 되돌린다
  await ctx.db.ref('cl/entries/' + id + '-0').update({ nums: [1, 2, 3, 4, 5, 6], round: 1253, status: 'entered' });
  await ctx.db.ref('cl/entries/' + id + '-2').remove();
  await ctx.db.ref('cl/deposits/' + id + '/status').set('crediting');
  const rep = await D.repairDeposits(ctx);
  assert.equal(rep.resumed, 1);
  assert.equal(entriesOf(ctx, 'u1').length, 3, '빠진 1장만 복구');
  assert.deepEqual(ctx.db.dump('cl/entries/' + id + '-0').nums, [1, 2, 3, 4, 5, 6], '이미 고른 번호는 보존');
  assert.equal(ctx.db.dump('cl/deposits/' + id).status, 'credited');
});

test('같은 입금을 두 계정에 귀속시킬 수 없다', async () => {
  const ctx = makeCtx();
  const log = evmLog(ctx, { coin: 'WLD', from: Wallet.createRandom().address, units: 2 });
  await D.scanEvm(ctx);
  const id = 'evm_' + log.transactionHash + '_0';
  await D.issueTickets(ctx, id, 'A', 'manual:x');
  const again = await D.issueTickets(ctx, id, 'B', 'manual:y');
  assert.equal(again.duplicate, true); assert.equal(again.uid, 'A');
  assert.equal(entriesOf(ctx, 'B').length, 0); assert.equal(entriesOf(ctx, 'A').length, 2);
});

test('과대 입금은 자동 발급하지 않고 관리자 확인 대기', async () => {
  const ctx = makeCtx({ maxTicketsPerDeposit: 10 }); const w = await registerSigned(ctx, D, 'u1');
  evmLog(ctx, { coin: 'USDT', from: w.address, units: 11 });
  const r = await D.scanEvm(ctx);
  assert.equal(r.unmatched, 1); assert.equal(entriesOf(ctx, 'u1').length, 0);
  assert.equal(Object.values(ctx.db.dump('cl/unmatched'))[0].status, 'oversize');
  await D.repairDeposits(ctx);
  assert.equal(entriesOf(ctx, 'u1').length, 0, '보정 작업도 과대 입금은 건드리지 않는다');
});

test('지급 주소 — 체크섬 오타·운영지갑 주소 거부', async () => {
  const ctx = makeCtx();
  await rejects(D.setPayoutAddress(ctx, 'u1', { coin: 'XRP', address: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTi' }), /XRP 주소/);
  await rejects(D.setPayoutAddress(ctx, 'u1', { coin: 'XRP', address: ctx.cfg.treasuryXrp }), /운영 지갑/);
  await rejects(D.setPayoutAddress(ctx, 'u1', { coin: 'WLD', address: ctx.cfg.treasuryEvm }), /운영 지갑/);
  await rejects(D.setPayoutAddress(ctx, 'u1', { coin: 'XRP', address: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe', tag: -1 }), /태그/);
  const r = await D.setPayoutAddress(ctx, 'u1', { coin: 'XRP', address: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe', tag: 4242 });
  assert.equal(r.tag, 4242);
});
