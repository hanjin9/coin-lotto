'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('ethers');
const D = require('../src/deposits'), T = require('../src/tickets'), DR = require('../src/draw'), P = require('../src/payouts');
const E = require('../src/engine');
const { verifyAuditChain } = require('../src/audit');
const { TRANSFER_TOPIC, pad32 } = require('../src/chain');
const { makeCtx, evmLog, xrpEntry, registerSigned, ADMINS, kst, R, hash64 } = require('./helpers');
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re, '실제 메시지: ' + e.message); return true; });

const WIN = [3, 15, 22, 31, 38, 44], BONUS = 7, LOSE = [1, 2, 4, 5, 6, 8];
const CUT = kst(2026, 12, 5, 12, 0), DRAW = kst(2026, 12, 5, 20, 45);

/** u1: WLD 응모(1·2·3·4등 + 낙첨 다수), u2: XRP 1등, u3: USDT 4등 */
async function seed(ctx, opts) {
  opts = opts || {};
  const w1 = await registerSigned(ctx, D, 'u1'), w3 = await registerSigned(ctx, D, 'u3');
  const { tag } = await D.getXrpTag(ctx, 'u2');
  evmLog(ctx, { coin: 'WLD', from: w1.address, units: opts.wld || 44 });
  evmLog(ctx, { coin: 'USDT', from: w3.address, units: 6 });
  xrpEntry(ctx, { from: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe', xrp: 10, tag });
  await D.scanEvm(ctx); await D.scanXrp(ctx);
  const e1 = await T.myEntries(ctx, 'u1'), e2 = await T.myEntries(ctx, 'u2'), e3 = await T.myEntries(ctx, 'u3');
  const picks = [WIN, [3, 15, 22, 31, 38, 7], [3, 15, 22, 31, 38, 45], [3, 15, 22, 31, 1, 2]];
  for (let i = 0; i < e1.length; i++) await T.submitNumbers(ctx, 'u1', { entryId: e1[i].entryId, nums: picks[i] || LOSE });
  await T.submitNumbers(ctx, 'u2', { entryId: e2[0].entryId, nums: WIN });
  for (let i = 1; i < e2.length; i++) await T.submitNumbers(ctx, 'u2', { entryId: e2[i].entryId, nums: LOSE });
  await T.submitNumbers(ctx, 'u3', { entryId: e3[0].entryId, nums: [3, 15, 22, 31, 9, 10] });
  for (let i = 1; i < e3.length; i++) await T.submitNumbers(ctx, 'u3', { entryId: e3[i].entryId, nums: LOSE });
  return { w1, w3, e1, e2, e3 };
}
async function settleAll(ctx) {
  ctx.setTime(DRAW);
  await DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: WIN, bonus: BONUS });
  return DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN.slice().reverse(), bonus: BONUS });
}
const payoutsOf = (ctx) => Object.values(ctx.db.dump('cl/payouts') || {});
function evmReceipt(ctx, o) {
  const tok = ctx.cfg.tokens[o.coin], h = hash64(0xbeef00 + Math.floor(Math.random() * 1e9));
  ctx.chain.receipts[h] = { status: o.failed ? '0x0' : '0x1', blockNumber: '0x' + (o.block || ctx.chain.latest - 100).toString(16), logs: (o.transfers || [o]).map((t, i) => ({
    address: t.tokenAddress || tok.address, logIndex: '0x' + i.toString(16), data: '0x' + (BigInt(Math.round(t.units * 1e6)) * 10n ** BigInt(tok.decimals - 6)).toString(16),
    topics: [TRANSFER_TOPIC, pad32(t.from || ctx.cfg.treasuryEvm), pad32(t.to)] })) };
  return h;
}

test('번호 제출 — 변경 불가, 타인 응모권 불가, 마감 후는 다음 회차', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1');
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 3 }); await D.scanEvm(ctx);
  const [a, b, c] = await T.myEntries(ctx, 'u1');
  const r = await T.submitNumbers(ctx, 'u1', { entryId: a.entryId, nums: [6, 5, 4, 3, 2, 1] });
  assert.equal(r.round, 1253); assert.deepEqual(r.nums, [1, 2, 3, 4, 5, 6]);
  await rejects(T.submitNumbers(ctx, 'u1', { entryId: a.entryId, nums: WIN }), /변경 불가/);
  await rejects(T.submitNumbers(ctx, 'intruder', { entryId: b.entryId, nums: WIN }), /찾을 수 없습니다/);
  await rejects(T.submitNumbers(ctx, 'u1', { entryId: b.entryId, nums: [1, 1, 2, 3, 4, 5] }), /두 번/);
  await rejects(T.submitNumbers(ctx, 'u1', { entryId: b.entryId, nums: [1, 2, 3, 4, 5, 46] }), /1~45/);
  ctx.setTime(CUT - 1);
  assert.equal((await T.submitNumbers(ctx, 'u1', { entryId: b.entryId, nums: WIN })).round, 1253, '마감 1ms 전');
  ctx.setTime(CUT);
  assert.equal((await T.submitNumbers(ctx, 'u1', { entryId: c.entryId, nums: WIN })).round, 1254, '마감 정각 → 다음 회차');
  assert.equal(ctx.db.dump('cl/public/roundStats/1253/WLD'), 2);
});

test('전체 흐름 — 입금 → 응모 → 확정 → 2인 번호 제출 → 자동 정산', async () => {
  const ctx = makeCtx(); await seed(ctx);
  await rejects(DR.commitRound(ctx, 1253), /마감 전/);
  ctx.setTime(CUT + DR.COMMIT_GRACE_MS);
  const commit = await DR.commitRound(ctx, 1253);
  assert.equal(commit.count, 60); assert.deepEqual(commit.byCoin, { WLD: 44, XRP: 10, USDT: 6 }); assert.equal(commit.late, false);
  assert.equal((await DR.commitRound(ctx, 1253)).already, true);
  assert.equal(Object.keys(ctx.db.dump('cl/public/roundEntries/1253')).length, 60, '검증용 응모 목록 공개');

  await rejects(DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: WIN, bonus: BONUS }), /아직 추첨 전/);
  ctx.setTime(kst(2026, 12, 5, 20, 36));
  await rejects(DR.submitDrawNumbers(ctx, ADMINS.staff, { round: 1253, nums: WIN, bonus: BONUS }), /권한이 없습니다/);
  await rejects(DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: [3, 3, 22, 31, 38, 44], bonus: BONUS }), /중복/);
  const s1 = await DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: WIN, bonus: BONUS });
  assert.equal(s1.finalized, false); assert.equal(s1.needed, 1);
  assert.equal(payoutsOf(ctx).length, 0, '한 명만으로는 정산되지 않는다');
  const s2 = await DR.submitDrawNumbers(ctx, ADMINS.exec2, { round: 1253, nums: [3, 15, 22, 31, 38, 45], bonus: BONUS });
  assert.equal(s2.finalized, false); assert.equal(s2.conflict, true, '서로 다른 번호 → 불일치 표시');
  const s3 = await DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS });
  assert.equal(s3.finalized, true); assert.equal(s3.winnerCount, 6);

  // 소수점 지급(결정 ②, WLD·XRP 소수 4자리 · USDT 2자리) — 손계산 값
  // WLD 44장: 재원 22 → 1등 15.4, 2등 4.4, 3등 1.54, 준비금 0.66 + 운영분 보전 1.34 → 4등 2
  const w = s3.byCoin.WLD;
  assert.deepEqual(w.rankCount, { 1: 1, 2: 1, 3: 1, 4: 1 });
  assert.deepEqual(w.payPer, { 1: '15.4', 2: '4.4', 3: '1.54', 4: '2' });
  assert.equal(w.paidTotal, '23.34'); assert.equal(w.subsidy, '1.34'); assert.equal(w.carryOut, '0');
  // XRP 10장: 재원 5 → 1등 3.5, 2등·3등·준비금 1.5 이월
  assert.equal(s3.byCoin.XRP.payPer[1], '3.5'); assert.equal(s3.byCoin.XRP.carryOut, '1.5');
  // USDT 6장: 재원 3 → 4등 2개(준비금 0.09 + 운영분 보전 1.91), 1~3등 몫 2.91 이월
  assert.equal(s3.byCoin.USDT.payPer[4], '2'); assert.equal(s3.byCoin.USDT.subsidy, '1.91'); assert.equal(s3.byCoin.USDT.carryOut, '2.91');
  for (const c of E.COINS) { const u = s3.byCoin[c].units; assert.equal(u.entries + u.carryIn, u.paidTotal + u.carryOut + u.operatingNet, c + ' 보존(최소단위)'); }

  const ps = payoutsOf(ctx);
  assert.equal(ps.length, 6); assert.ok(ps.every(p => p.status === 'won' && p.deadline === s3.claimDeadline));
  assert.equal(s3.claimDeadline, kst(2026, 12, 5, 20, 36) + 90 * 86400000);
  assert.deepEqual(await DR.carryBalances(ctx), { WLD: 0, XRP: 15000, USDT: 291 }, '이월 장부는 최소단위 (XRP 1.5 · USDT 2.91)');
  await rejects(DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: LOSE, bonus: 9 }), /이미 확정/);
  assert.equal((await verifyAuditChain(ctx)).ok, true);
});

test('추첨 후 당첨 응모권 끼워넣기 → 정산이 스스로 멈춘다', async () => {
  const ctx = makeCtx(); await seed(ctx);
  ctx.setTime(CUT + DR.COMMIT_GRACE_MS); await DR.commitRound(ctx, 1253);
  // 내부자가 DB에 직접 1등 응모권을 심는다 (서버 권한 탈취 가정)
  await ctx.db.ref('cl/entries/forged-1').set({ uid: 'insider', coin: 'WLD', serial: 'W-AAAA-BBBB-CCCC', depositId: 'none', nums: WIN, round: 1253, status: 'entered' });
  ctx.setTime(DRAW);
  await DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: WIN, bonus: BONUS });
  await rejects(DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS }), /확정 시점과 다릅니다/);
  assert.equal(payoutsOf(ctx).length, 0, '지급 건이 하나도 만들어지지 않는다');
  assert.equal(ctx.db.dump('cl/draws/1253/state'), 'error');
  assert.ok(Object.values(ctx.db.dump('cl/audit')).some(a => /정산 중단/.test(a.action)));
});

test('이미 확정된 응모권의 번호를 고쳐도 걸린다', async () => {
  const ctx = makeCtx(); const s = await seed(ctx);
  ctx.setTime(CUT + DR.COMMIT_GRACE_MS); await DR.commitRound(ctx, 1253);
  await ctx.db.ref('cl/entries/' + s.e1[10].entryId + '/nums').set(WIN);        // 낙첨 → 1등으로 변조
  ctx.setTime(DRAW);
  await DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: WIN, bonus: BONUS });
  await rejects(DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS }), /확정 시점과 다릅니다/);
});

test('공식 발표 대조 — 다르면 차단(강제), 참고 모드는 기록만', async () => {
  const ctx = makeCtx(); await seed(ctx);
  ctx.official = async () => ({ ok: true, nums: [1, 2, 3, 4, 5, 6], bonus: 7 });
  ctx.setTime(DRAW);
  await DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: WIN, bonus: BONUS });
  await rejects(DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS }), /공식 발표와 번호가 다릅니다/);
  assert.equal(payoutsOf(ctx).length, 0);
  ctx.official = async () => ({ ok: true, nums: [44, 38, 31, 22, 15, 3], bonus: BONUS });   // 공식 값이 맞게 들어오면 통과
  const ok = await DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS });
  assert.equal(ok.finalized, true); assert.deepEqual(ok.official, { checked: true, match: true });

  const c2 = makeCtx({ officialCheck: 'advisory' }); await seed(c2);
  c2.official = async () => ({ ok: true, nums: [1, 2, 3, 4, 5, 6], bonus: 7 });
  const adv = await settleAll(c2);
  assert.equal(adv.finalized, true); assert.equal(adv.official.match, false);
});

test('정족수 1 설정(파일럿) — 한 명 입력으로 즉시 정산', async () => {
  const ctx = makeCtx({ drawQuorum: 1 }); await seed(ctx);
  ctx.setTime(DRAW);
  const r = await DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS });
  assert.equal(r.finalized, true);
  assert.equal(ctx.db.dump('cl/draws/1253/commit').late, true, '추첨 후에야 확정된 사실이 기록에 남는다');
});

test('지급 — 청구 → 승인 → 온체인 검증 후 확정', async () => {
  const ctx = makeCtx(); const s = await seed(ctx); await settleAll(ctx);
  const first = payoutsOf(ctx).find(p => p.coin === 'WLD' && p.rank === 1);
  assert.equal(first.payoutAddress, s.w1.address.toLowerCase(), '서명 등록 지갑이 지급 주소 기본값');
  // 청구
  await rejects(P.claimPayout(ctx, 'u2', { serial: first.serial }), /당첨 내역이 없습니다/, '남의 당첨 건은 존재도 알 수 없다');
  await rejects(P.approvePayout(ctx, ADMINS.exec, { payoutId: first.id }), /당첨확정/, '청구 전에는 승인 불가');
  const c = await P.claimPayout(ctx, 'u1', { serial: first.serial });
  assert.equal(c.status, 'claimed');
  await rejects(P.claimPayout(ctx, 'u1', { serial: first.serial }), /청구접수/);
  // 승인
  await rejects(P.approvePayout(ctx, ADMINS.staff, { payoutId: first.id }), /권한이 없습니다/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: hash64(1) }), /승인된 건만/);
  await P.approvePayout(ctx, ADMINS.exec, { payoutId: first.id });
  // 확정 — 권한
  await rejects(P.finalizePayout(ctx, ADMINS.exec, { payoutId: first.id, txHash: hash64(1) }), /권한이 없습니다/, '임원은 확정 불가');
  // 확정 — 체인 검증
  const to = first.payoutAddress;
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: 'abc' }), /해시 형식/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: hash64(0xdead) }), /찾을 수 없습니다/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: evmReceipt(ctx, { coin: 'WLD', to, units: 15.4, failed: true }) }), /실패한 트랜잭션/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: evmReceipt(ctx, { coin: 'WLD', to, units: 15.4, block: ctx.chain.latest - 2 }) }), /확인 수/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: evmReceipt(ctx, { coin: 'WLD', to, units: 15.3999 }) }), /해당 지급이 없습니다/, '수량 부족');
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: evmReceipt(ctx, { coin: 'WLD', to: '0x3333333333333333333333333333333333333333', units: 15.4 }) }), /해당 지급이 없습니다/, '다른 수신자');
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: evmReceipt(ctx, { coin: 'USDT', to, units: 15.4 }) }), /해당 지급이 없습니다/, '다른 토큰');
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: evmReceipt(ctx, { coin: 'WLD', to, units: 15.4, from: '0x4444444444444444444444444444444444444444' }) }), /해당 지급이 없습니다/, '운영지갑이 아닌 발신');
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: evmReceipt(ctx, { coin: 'WLD', to, units: 15.4, tokenAddress: '0x9999999999999999999999999999999999999999' }) }), /해당 지급이 없습니다/, '가짜 토큰');
  const good = evmReceipt(ctx, { coin: 'WLD', to, units: 15.4 });
  const paid = await P.finalizePayout(ctx, ADMINS.owner, { payoutId: first.id, txHash: good });
  assert.equal(paid.status, 'paid'); assert.equal(paid.txHash, good);
  assert.equal(ctx.db.dump('cl/payoutPublic/' + first.serial).status, 'paid');
  // 같은 송금을 다른 지급에 재사용할 수 없다
  const second = payoutsOf(ctx).find(p => p.coin === 'WLD' && p.rank === 4);
  await P.claimPayout(ctx, 'u1', { serial: second.serial });
  await P.approvePayout(ctx, ADMINS.exec, { payoutId: second.id });
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: second.id, txHash: good }), /이미 다른 지급 건의 증빙/);
  assert.equal((await verifyAuditChain(ctx)).ok, true);
});

test('지급 — 한 트랜잭션으로 여러 명에게 보낸 경우 로그별로 따로 인정', async () => {
  const ctx = makeCtx(); await seed(ctx); await settleAll(ctx);
  const two = payoutsOf(ctx).filter(p => p.coin === 'WLD' && (p.rank === 2 || p.rank === 3));
  const batch = evmReceipt(ctx, { coin: 'WLD', transfers: two.map(p => ({ to: p.payoutAddress, units: p.amount })) });
  for (const p of two) { await P.claimPayout(ctx, 'u1', { serial: p.serial }); await P.approvePayout(ctx, ADMINS.exec, { payoutId: p.id }); }
  // 두 건 모두 같은 주소(u1), 금액은 4.4와 1.54. 작은 지급을 먼저 확정해도 금액이 맞는 로그를 골라 쓰므로 둘 다 같은 트랜잭션으로 확정된다
  const small = two.find(p => p.amount === '1.54'), big = two.find(p => p.amount === '4.4');
  await P.finalizePayout(ctx, ADMINS.owner, { payoutId: small.id, txHash: batch });
  await P.finalizePayout(ctx, ADMINS.owner, { payoutId: big.id, txHash: batch });
  assert.notEqual(ctx.db.dump('cl/payouts/' + small.id).txKey, ctx.db.dump('cl/payouts/' + big.id).txKey, '서로 다른 로그를 증빙으로 사용');
  assert.ok(payoutsOf(ctx).filter(p => two.some(t => t.id === p.id)).every(p => p.status === 'paid'));
});

test('지급 — 2인 규칙: 승인자는 확정할 수 없다 / 대리 접수자는 승인할 수 없다', async () => {
  const ctx = makeCtx(); await seed(ctx); await settleAll(ctx);
  const p = payoutsOf(ctx).find(x => x.coin === 'WLD' && x.rank === 2);
  await P.claimPayout(ctx, 'u1', { serial: p.serial });
  await P.approvePayout(ctx, ADMINS.owner, { payoutId: p.id });
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: evmReceipt(ctx, { coin: 'WLD', to: p.payoutAddress, units: 4.4 }) }), /2인 규칙/);
  // 반려 → 당첨확정으로 복귀 → 대리 접수
  await rejects(P.rejectClaim(ctx, ADMINS.exec, { payoutId: p.id, reason: 'x' }), /사유/);
  await P.rejectClaim(ctx, ADMINS.exec, { payoutId: p.id, reason: '주소 오기재 확인' });
  assert.equal(ctx.db.dump('cl/payouts/' + p.id).status, 'won');
  await rejects(P.registerClaim(ctx, ADMINS.exec, { payoutId: p.id, address: p.payoutAddress, memo: 'ok' }), /메모/);
  await P.registerClaim(ctx, ADMINS.exec, { payoutId: p.id, address: p.payoutAddress, memo: '전화로 시리얼·지갑 확인' });
  await rejects(P.approvePayout(ctx, ADMINS.exec, { payoutId: p.id }), /본인이 접수한 청구/);
  await P.approvePayout(ctx, ADMINS.exec2, { payoutId: p.id });
  const done = await P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: evmReceipt(ctx, { coin: 'WLD', to: p.payoutAddress, units: 4.4 }) });
  assert.equal(done.status, 'paid');
});

test('지급 — XRP: 주소 필수, 태그·전달액·발신 지갑 검증', async () => {
  const ctx = makeCtx(); await seed(ctx); await settleAll(ctx);
  const p = payoutsOf(ctx).find(x => x.coin === 'XRP');
  await rejects(P.claimPayout(ctx, 'u2', { serial: p.serial }), /지갑 주소를 입력/);
  await rejects(P.claimPayout(ctx, 'u2', { serial: p.serial, address: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYf' }), /XRP 주소/);
  await rejects(P.claimPayout(ctx, 'u2', { serial: p.serial, address: ctx.cfg.treasuryXrp }), /운영 지갑/);
  const dest = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
  await P.claimPayout(ctx, 'u2', { serial: p.serial, address: dest, tag: 777 });
  await P.approvePayout(ctx, ADMINS.exec, { payoutId: p.id });
  const mk = (o) => xrpEntry(ctx, Object.assign({ from: ctx.cfg.treasuryXrp, to: dest, xrp: 3.5, tag: 777 }, o)).tx.hash;
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: '00'.repeat(32) }), /찾을 수 없습니다/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: mk({ from: 'rN7n7otQDd6FczFgLdSqtcsAUxDkw6fzRH' }) }), /운영 지갑에서 보낸/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: mk({ tag: 778 }) }), /태그/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: mk({ amountField: '3500000', delivered: '3499999' }) }), /전달된 XRP/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: mk({ validated: false }) }), /검증되지 않은/);
  await rejects(P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: mk({ result: 'tecUNFUNDED_PAYMENT' }) }), /성공한 결제/);
  const ok = await P.finalizePayout(ctx, ADMINS.owner, { payoutId: p.id, txHash: mk({}).toLowerCase() });
  assert.equal(ok.status, 'paid');
});

test('지갑 서명 청구 — 구매 지갑만 가능', async () => {
  const ctx = makeCtx(); const s = await seed(ctx); await settleAll(ctx);
  const p = payoutsOf(ctx).find(x => x.coin === 'USDT');
  const dest = Wallet.createRandom().address;
  const forged = await Wallet.createRandom().signMessage(P.claimMessage(p.serial, dest));
  await rejects(P.claimBySignature(ctx, { serial: p.serial, address: dest, signature: forged }), /구매한 지갑의 서명이 아닙니다/);
  const wrongDest = await s.w3.signMessage(P.claimMessage(p.serial, Wallet.createRandom().address));
  await rejects(P.claimBySignature(ctx, { serial: p.serial, address: dest, signature: wrongDest }), /구매한 지갑의 서명이 아닙니다/, '서명은 지급 주소에 묶여 있다');
  const r = await P.claimBySignature(ctx, { serial: p.serial, address: dest, signature: await s.w3.signMessage(P.claimMessage(p.serial, dest)) });
  assert.equal(r.status, 'claimed'); assert.equal(r.payoutAddress, dest.toLowerCase());
});

test('기한 만료 → 이월 → 다음 회차 재원에 합산', async () => {
  const ctx = makeCtx(); await seed(ctx); const st = await settleAll(ctx);
  const wldFirst = payoutsOf(ctx).find(p => p.coin === 'WLD' && p.rank === 1);
  await P.claimPayout(ctx, 'u1', { serial: wldFirst.serial });                  // 1등은 청구함 → 만료 대상 아님
  ctx.setTime(st.claimDeadline + 1);
  const ex = await P.expireClaims(ctx);
  assert.equal(ex.expired, 5);
  assert.equal(ctx.db.dump('cl/payouts/' + wldFirst.id).status, 'claimed', '기한 내 청구한 건은 만료되지 않는다');
  const second = payoutsOf(ctx).find(p => p.coin === 'WLD' && p.rank === 2);
  await rejects(P.claimPayout(ctx, 'u1', { serial: second.serial }), /기한만료/);
  assert.deepEqual(await DR.carryBalances(ctx), { WLD: 44000 + 15400 + 20000, XRP: 15000 + 35000, USDT: 291 + 200 }, '만료분이 이월 장부에 더해진다(최소단위: WLD 7.94 · XRP 5 · USDT 4.91)');
  assert.equal((await P.expireClaims(ctx)).expired, 0, '두 번 돌려도 이중 이월 없음');
  const chk = await P.checkWin(ctx, { serial: second.serial });
  assert.equal(chk.status, 'expired'); assert.equal(chk.daysLeft, 0);
});

test('정산 도중 중단 → 재개해도 결과 동일, 진행된 지급 건 보존', async () => {
  const ctx = makeCtx(); await seed(ctx);
  ctx.setTime(DRAW);
  await DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: WIN, bonus: BONUS });
  await DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS });
  const before = ctx.db.dump('cl/payouts');
  const one = Object.values(before).find(p => p.coin === 'WLD' && p.rank === 1);
  await P.claimPayout(ctx, 'u1', { serial: one.serial });
  // 일부 지급 건이 기록되지 않은 채 함수가 죽었다고 가정
  const lost = Object.values(before).find(p => p.coin === 'XRP');
  await ctx.db.ref('cl/payouts/' + lost.id).remove();
  await ctx.db.ref('cl/draws/1253/state').set('settling');
  await rejects(DR.resumeSettlement(ctx, ADMINS.staff, { round: 1253 }), /권한이 없습니다/);
  ctx.setTime(DRAW + 3600e3);
  const again = await DR.resumeSettlement(ctx, ADMINS.exec, { round: 1253 });
  assert.equal(again.winnerCount, 6);
  const after = ctx.db.dump('cl/payouts');
  assert.equal(after[one.id].status, 'claimed', '이미 청구된 건은 되돌아가지 않는다');
  assert.deepEqual(after[lost.id], before[lost.id], '유실 건은 같은 내용·같은 기한으로 복구');
  assert.deepEqual(await DR.carryBalances(ctx), { WLD: 0, XRP: 15000, USDT: 291 }, '이월이 두 번 더해지지 않는다');
});

test('당첨 조회 — 통지가 없으므로 시리얼만으로 확인', async () => {
  const ctx = makeCtx(); const s = await seed(ctx);
  const win = (await T.myEntries(ctx, 'u1'))[0], lose = (await T.myEntries(ctx, 'u1'))[9];
  let c = await P.checkWin(ctx, { serial: win.serial });
  assert.equal(c.entered, true); assert.equal(c.drawn, false); assert.equal(c.won, false, '추첨 전');
  await settleAll(ctx);
  c = await P.checkWin(ctx, { serial: win.serial.toLowerCase() });
  assert.equal(c.won, true); assert.equal(c.rank, 1); assert.equal(c.amount, '15.4'); assert.equal(c.daysLeft, 90);
  c = await P.checkWin(ctx, { serial: lose.serial });
  assert.equal(c.drawn, true); assert.equal(c.won, false);
  assert.deepEqual(await P.checkWin(ctx, { serial: 'W-ZZZZ-ZZZZ-ZZZZ' }), { found: false });
  await rejects(P.checkWin(ctx, { serial: "'; drop--" }), /시리얼 형식/);
  assert.equal((await P.myPayouts(ctx, 'u1')).length, 4);
});

test('감사 로그 — 변조·삭제가 드러난다', async () => {
  const ctx = makeCtx(); await seed(ctx); await settleAll(ctx);
  assert.equal((await verifyAuditChain(ctx)).ok, true);
  const keys = Object.keys(ctx.db.dump('cl/audit')).sort();
  const snap = ctx.db.dump('cl/audit');
  await ctx.db.ref('cl/audit/' + keys[1] + '/detail').set('{"round":1253,"nums":[1,2,3,4,5,6],"bonus":7}');
  let v = await verifyAuditChain(ctx); assert.equal(v.ok, false); assert.match(v.reason, /변조/);
  await ctx.db.ref('cl/audit').set(snap); await ctx.db.ref('cl/audit/' + keys[1]).remove();
  v = await verifyAuditChain(ctx); assert.equal(v.ok, false); assert.match(v.reason, /삭제/);
  await ctx.db.ref('cl/audit').set(snap); await ctx.db.ref('cl/audit/' + keys[keys.length - 1]).remove();
  v = await verifyAuditChain(ctx); assert.equal(v.ok, false); assert.match(v.reason, /삭제/);
});

test('정족수 — 2:2 동률은 확정되지 않고, 해임된 관리자·명부 밖 계정의 표는 무효', async () => {
  const exec3 = { uid: 'adm-exec3', role: 'exec', email: 'exec3@example.com' }, OTHER = [3, 15, 22, 31, 38, 45];
  const ctx = makeCtx(); await seed(ctx);
  await ctx.db.ref('cl/admins/' + exec3.uid).set({ role: 'exec', email: exec3.email });
  ctx.setTime(DRAW);
  await DR.submitDrawNumbers(ctx, ADMINS.exec, { round: 1253, nums: WIN, bonus: BONUS });
  // 두 임원이 다른 번호를 낸 상태를 만든다 (어느 쪽도 먼저 2표가 되지 않도록 기록으로 직접 구성)
  await ctx.db.ref('cl/drawSubmissions/1253/' + ADMINS.exec2.uid).set({ nums: OTHER, bonus: BONUS, at: 2 });
  await ctx.db.ref('cl/drawSubmissions/1253/' + exec3.uid).set({ nums: OTHER, bonus: BONUS, at: 3 });
  const tie = await DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS });
  assert.equal(tie.finalized, false); assert.equal(tie.conflict, true); assert.equal(tie.needed, 0);
  assert.equal(payoutsOf(ctx).length, 0, '2:2 동률에서는 어느 쪽도 확정되지 않는다');
  assert.equal(ctx.db.dump('cl/draws/1253/state'), 'committed');
  // exec3 해임 → 그의 표가 빠져 2:1 → 다음 제출에서 WIN 확정
  await ctx.db.ref('cl/admins/' + exec3.uid).remove();
  const after = await DR.submitDrawNumbers(ctx, ADMINS.owner, { round: 1253, nums: WIN, bonus: BONUS });
  assert.equal(after.finalized, true); assert.deepEqual(after.nums, WIN);

  // 명부에 없는 계정이 권한 있는 척 제출해도 표로 세지 않는다
  const c2 = makeCtx(); await seed(c2); c2.setTime(DRAW);
  await DR.submitDrawNumbers(c2, { uid: 'ghost-1', role: 'exec', email: 'g1@x' }, { round: 1253, nums: WIN, bonus: BONUS });
  const g = await DR.submitDrawNumbers(c2, { uid: 'ghost-2', role: 'owner', email: 'g2@x' }, { round: 1253, nums: WIN, bonus: BONUS });
  assert.equal(g.finalized, false); assert.equal(g.submitted, 0); assert.equal(payoutsOf(c2).length, 0);
});

test('번호 예약 — 먼저 고르고 나중에 입금하면 자동 확정, 남는 응모권은 번호 미선택', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1');
  const A1 = [1, 2, 3, 4, 5, 6], A2 = [7, 8, 9, 10, 11, 12], A3 = [13, 14, 15, 16, 17, 18];
  await rejects(T.reserveNumbers(ctx, 'u1', { coin: 'DOGE', list: [A1] }), /코인 종류/);
  await rejects(T.reserveNumbers(ctx, 'u1', { coin: 'WLD', list: [[1, 1, 2, 3, 4, 5]] }), /두 번/);
  const r = await T.reserveNumbers(ctx, 'u1', { coin: 'WLD', list: [A2.slice().reverse(), A1] });
  assert.deepEqual(r.items.map(x => x.state), ['queued', 'queued']);
  assert.equal((await T.myQueue(ctx, 'u1')).length, 2);
  assert.equal((await T.myEntries(ctx, 'u1')).length, 0, '입금 전에는 응모권이 없다');
  // 다른 코인 입금은 WLD 예약에 영향을 주지 않는다
  evmLog(ctx, { coin: 'USDT', from: w.address, units: 1 }); await D.scanEvm(ctx);
  assert.equal((await T.myQueue(ctx, 'u1')).length, 2);
  // WLD 3개 입금 → 예약 2장 자동 확정(고른 순서대로) + 1장은 번호 미선택
  ctx.clock.t += 1000; ctx.chain.latest += 50;
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 3, block: ctx.chain.latest - 40 }); await D.scanEvm(ctx);
  const mine = (await T.myEntries(ctx, 'u1')).filter(e => e.coin === 'WLD');
  assert.deepEqual(mine.map(e => e.status), ['entered', 'entered', 'issued']);
  assert.deepEqual(mine[0].nums, A2); assert.deepEqual(mine[1].nums, A1); assert.equal(mine[0].round, 1253);
  assert.equal((await T.myQueue(ctx, 'u1')).length, 0);
  assert.equal(ctx.db.dump('cl/public/roundStats/1253/WLD'), 2);
  // 빈 응모권이 있는 상태에서 예약하면 대기 없이 바로 확정
  const r2 = await T.reserveNumbers(ctx, 'u1', { coin: 'WLD', list: [A3, A1] });
  assert.equal(r2.items[0].state, 'entered'); assert.match(r2.items[0].serial, /^W-/); assert.equal(r2.items[1].state, 'queued');
  await T.cancelQueued(ctx, 'u1', { coin: 'WLD', queueId: r2.items[1].queueId });
  await rejects(T.cancelQueued(ctx, 'u1', { coin: 'WLD', queueId: r2.items[1].queueId }), /취소할 수 있는/);
  await rejects(T.cancelQueued(ctx, 'u2', { coin: 'WLD', queueId: 'x' }), /취소할 수 있는/);
});

test('번호 예약 — 마감 후 입금되면 다음 회차로, 발급 재시도에도 번호가 두 번 붙지 않는다', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1');
  await T.reserveNumbers(ctx, 'u1', { coin: 'WLD', list: [WIN, LOSE] });
  ctx.setTime(CUT + 5000);                                         // 토요일 마감 이후에야 입금
  const log = evmLog(ctx, { coin: 'WLD', from: w.address, units: 2 }); await D.scanEvm(ctx);
  const mine = await T.myEntries(ctx, 'u1');
  assert.deepEqual(mine.map(e => e.round), [1254, 1254], '추첨 직전에 입금해도 이번 회차에 끼어들 수 없다');
  // 발급이 끊겼다 재개되는 상황: 응모권 하나의 번호가 이미 붙어 있고 대기열 항목이 '사용 중'으로 남아 있다
  const id = 'evm_' + log.transactionHash + '_0';
  await ctx.db.ref('cl/queue/u1/WLD/stale').set({ nums: [20, 21, 22, 23, 24, 25], at: 1, usedBy: id + '-0' });
  await ctx.db.ref('cl/deposits/' + id + '/status').set('crediting');
  await D.repairDeposits(ctx);
  const again = await T.myEntries(ctx, 'u1');
  assert.deepEqual(again[0].nums, WIN, '이미 확정된 번호는 바뀌지 않는다');
  assert.equal(ctx.db.dump('cl/public/roundStats/1254/WLD'), 2, '집계도 두 번 올라가지 않는다');
  // '사용 중' 표시만 남았던 예약: 그 응모권은 다른 번호로 확정됐으므로 대기열로 되돌아와 다시 쓸 수 있다
  const q = await T.myQueue(ctx, 'u1');
  assert.equal(q.length, 1); assert.deepEqual(q[0].nums, [20, 21, 22, 23, 24, 25]);
  assert.equal(ctx.db.dump('cl/queue/u1/WLD/stale').usedBy, undefined);
  // 같은 번호로 이미 확정된 경우에는 예약이 소진된 것으로 보고 지운다
  await ctx.db.ref('cl/queue/u1/WLD/dup').set({ nums: WIN, at: 2, usedBy: id + '-0' });
  assert.equal((await T.myQueue(ctx, 'u1')).length, 1);
  assert.equal(ctx.db.dump('cl/queue/u1/WLD/dup'), null);
});
