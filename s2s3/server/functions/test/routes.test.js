'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const routes = require('../src/routes'), D = require('../src/deposits'), DR = require('../src/draw');
const { makeCtx, evmLog, xrpEntry, registerSigned, ADMINS, kst } = require('./helpers');
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re, '실제 메시지: ' + e.message); return true; });
const authOf = (a) => ({ uid: a.uid, token: { role: a.role, email: a.email } });

test('관리자 API — 토큰 역할을 명부와 대조, 회수 즉시 차단', async () => {
  const ctx = makeCtx(); await ctx.db.ref('cl/admins').remove();
  await rejects(routes.dispatch('admin', ctx, null, { action: 'overview' }), /로그인/);
  await rejects(routes.dispatch('admin', ctx, authOf(ADMINS.exec), { action: 'overview' }), /권한이 없거나/, '명부에 없는 토큰');
  await ctx.db.ref('cl/admins/' + ADMINS.exec.uid).set({ role: 'exec', email: ADMINS.exec.email });
  assert.equal((await routes.dispatch('admin', ctx, authOf(ADMINS.exec), { action: 'overview' })).roleName, '임원');
  await rejects(routes.dispatch('admin', ctx, { uid: ADMINS.exec.uid, token: { role: 'owner' } }, { action: 'overview' }), /권한이 없거나/, '토큰을 위조해 역할을 올려도 명부와 다르면 거부');
  await ctx.db.ref('cl/admins/' + ADMINS.exec.uid).remove();
  await rejects(routes.dispatch('admin', ctx, authOf(ADMINS.exec), { action: 'overview' }), /권한이 없거나/, '회수 후에는 남은 토큰으로도 불가');
  await rejects(routes.dispatch('user', ctx, { uid: 'u1', token: {} }, { action: 'overview' }), /알 수 없는 요청/, '일반 사용자 경로로 관리자 기능 호출 불가');
});

test('요청 검증 — 모르는 액션, 프로토타입 키, 과대 요청', async () => {
  const ctx = makeCtx(), u = { uid: 'u1', token: {} };
  for (const a of ['nope', '__proto__', 'constructor', 'toString', '', null, 5])
    await rejects(routes.dispatch('user', ctx, u, { action: a }), /알 수 없는 요청/);
  await rejects(routes.dispatch('user', ctx, u, { action: 'myEntries', data: [1, 2] }), /요청 형식/);
  await rejects(routes.dispatch('user', ctx, u, { action: 'myEntries', data: { x: 'a'.repeat(200001) } }), /요청 형식/);
  await rejects(routes.dispatch('user', ctx, null, { action: 'myEntries' }), /로그인/);
  assert.deepEqual(await routes.dispatch('user', ctx, u, { action: 'myEntries' }), []);
  const me = await routes.dispatch('user', ctx, u, { action: 'me' });
  assert.equal(me.uid, 'u1'); assert.equal(me.treasuryEvm, ctx.cfg.treasuryEvm);
});

test('공개 API — IP당 분당 호출 제한', async () => {
  const ctx = makeCtx();
  for (let i = 0; i < 40; i++) await routes.dispatch('public', ctx, null, { action: 'state' }, { ip: '1.2.3.4' });
  await rejects(routes.dispatch('public', ctx, null, { action: 'state' }, { ip: '1.2.3.4' }), /요청이 너무 많습니다/);
  assert.ok(await routes.dispatch('public', ctx, null, { action: 'state' }, { ip: '5.6.7.8' }), '다른 IP는 영향 없음');
  ctx.setTime(ctx.now() + 60000);
  assert.ok(await routes.dispatch('public', ctx, null, { action: 'state' }, { ip: '1.2.3.4' }), '다음 분에는 다시 허용');
});

test('주기 작업 — 스캔 묶음, 토요일 자동 확정, 일일 정리', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1'); const { tag } = await D.getXrpTag(ctx, 'u2');
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 2 }); xrpEntry(ctx, { from: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe', xrp: 3, tag });
  const s = await routes.runScans(ctx);
  assert.equal(s.evm.credited, 1); assert.equal(s.xrp.credited, 1); assert.ok(s.vault.skipped);
  ctx.chain.evmBlockNumber = async () => { throw new Error('RPC down'); };
  const s2 = await routes.runScans(ctx);
  assert.match(s2.evm.error, /RPC down/); assert.equal(s2.xrp.found, 0, '한쪽 체인이 죽어도 다른 쪽은 계속 돈다');
  assert.equal((await routes.weeklyCommit(ctx)).skipped, '마감 전');
  ctx.setTime(kst(2026, 12, 5, 12, 3));
  const c = await routes.weeklyCommit(ctx);
  assert.equal(c.round, 1253); assert.equal(c.commit.count, 0); assert.ok(c.onchain.skipped);
  assert.equal((await routes.weeklyCommit(ctx)).commit.already, true, '재시도는 무해');
  await routes.dispatch('public', ctx, null, { action: 'state' }, { ip: '9.9.9.9' });
  await routes.dispatch('user', ctx, { uid: 'u1', token: {} }, { action: 'myEntries' });
  ctx.setTime(ctx.now() + 10 * 60000);
  const d = await routes.dailyMaintenance(ctx);
  assert.equal(d.config, true); assert.equal(ctx.db.dump('cl/state/rate'), null, '지난 호출 기록 정리');
  assert.equal((await routes.dispatch('public', ctx, null, { action: 'state' }, { ip: '9.9.9.9' })).round.saleRound, 1254);
});

test('사용자 API — 계정당 분당 호출 제한', async () => {
  const ctx = makeCtx(), u = { uid: 'spammer', token: {} };
  for (let i = 0; i < 120; i++) await routes.dispatch('user', ctx, u, { action: 'myEntries' });
  await rejects(routes.dispatch('user', ctx, u, { action: 'myEntries' }), /요청이 너무 많습니다/);
  assert.deepEqual(await routes.dispatch('user', ctx, { uid: 'normal', token: {} }, { action: 'myEntries' }), [], '다른 계정은 영향 없음');
});

test('myState — 화면 동기화에 필요한 것을 한 번에', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1'); const u = { uid: 'u1', token: {} };
  await routes.dispatch('user', ctx, u, { action: 'reserveNumbers', data: { coin: 'WLD', list: [[1, 2, 3, 4, 5, 6]] } });
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 2 }); await routes.runScans(ctx);
  const s = await routes.dispatch('user', ctx, u, { action: 'myState' });
  assert.equal(s.entries.length, 2); assert.equal(s.entries.filter(e => e.status === 'entered').length, 1);
  assert.equal(s.queue.length, 0); assert.deepEqual(s.wallets, [w.address.toLowerCase()]); assert.equal(s.round.saleRound, 1253);
  assert.equal(s.payout.WLD.address, w.address.toLowerCase());
  await ctx.db.ref('cl/admins/' + ADMINS.staff.uid).set({ role: 'staff', email: ADMINS.staff.email });
  const draws = await routes.dispatch('admin', ctx, { uid: ADMINS.staff.uid, token: { role: 'staff' } }, { action: 'listDraws' });
  assert.deepEqual(draws, []);
});
