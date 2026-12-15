'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/admin'), D = require('../src/deposits'), T = require('../src/tickets'), DR = require('../src/draw');
const { withLease } = require('../src/lease');
const { merge } = require('../src/config');
const { makeCtx, evmLog, registerSigned, ADMINS, kst } = require('./helpers');
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re, '실제 메시지: ' + e.message); return true; });

test('오너 설정 — 지정 이메일만, 단 한 번', async () => {
  const ctx = makeCtx({ ownerEmail: 'Boss@Example.com' });
  ctx.addUser('u-boss', 'boss@example.com'); ctx.addUser('u-x', 'x@example.com');
  await rejects(A.bootstrapOwner(ctx, { uid: 'u-x', email: 'x@example.com', emailVerified: true }), /지정된 계정이 아닙니다/);
  await rejects(A.bootstrapOwner(ctx, { uid: 'u-boss', email: 'boss@example.com', emailVerified: false }), /이메일 인증/);
  await A.bootstrapOwner(ctx, { uid: 'u-boss', email: 'boss@example.com', emailVerified: true });
  assert.deepEqual(ctx.auth.claims['u-boss'], { role: 'owner' });
  await rejects(A.bootstrapOwner(ctx, { uid: 'u-boss', email: 'boss@example.com', emailVerified: true }), /이미 설정/);
  await rejects(A.bootstrapOwner(makeCtx(), { uid: 'u', email: 'a@b.c', emailVerified: true }), /OWNER_EMAIL/);
});

test('권한 부여 — 오너만, 마지막 오너 보호, 세션 무효화', async () => {
  const ctx = makeCtx({ ownerEmail: 'owner@example.com' }); await ctx.db.ref('cl/admins').remove();
  ctx.addUser(ADMINS.owner.uid, 'owner@example.com'); ctx.addUser('u-e', 'exec@example.com'); ctx.addUser('u-s', 'staff@example.com');
  await A.bootstrapOwner(ctx, { uid: ADMINS.owner.uid, email: 'owner@example.com', emailVerified: true });
  await rejects(A.setAdminRole(ctx, ADMINS.exec, { email: 'staff@example.com', role: 'owner' }), /권한이 없습니다/, '임원은 권한을 줄 수 없다');
  await rejects(A.setAdminRole(ctx, ADMINS.owner, { email: 'nobody@example.com', role: 'exec' }), /가입한 계정이 없습니다/);
  await rejects(A.setAdminRole(ctx, ADMINS.owner, { email: 'exec@example.com', role: 'god' }), /역할은/);
  await A.setAdminRole(ctx, ADMINS.owner, { email: 'Exec@Example.com', role: 'exec' });
  await A.setAdminRole(ctx, ADMINS.owner, { email: 'staff@example.com', role: 'staff' });
  assert.deepEqual(ctx.auth.claims['u-e'], { role: 'exec' }); assert.ok(ctx.auth.revoked.includes('u-e'));
  assert.equal((await A.listAdmins(ctx, ADMINS.staff)).length, 3);
  await rejects(A.setAdminRole(ctx, ADMINS.owner, { email: 'owner@example.com', role: 'exec' }), /마지막 오너/);
  await A.setAdminRole(ctx, ADMINS.owner, { email: 'staff@example.com', role: 'none' });
  assert.deepEqual(ctx.auth.claims['u-s'], {}); assert.equal(ctx.db.dump('cl/admins/u-s'), null);
});

test('설정 변경 — 오너만, 허용된 키만, 값 검증, 다음 호출부터 반영', async () => {
  const ctx = makeCtx();
  await rejects(A.setConfig(ctx, ADMINS.exec, { claimDays: 30 }), /권한이 없습니다/);
  await rejects(A.setConfig(ctx, ADMINS.owner, { drawQuorum: 1 }), /변경할 수 없는 설정/, '정족수는 배포 설정으로만');
  await rejects(A.setConfig(ctx, ADMINS.owner, { treasuryEvm: '0x' + '9'.repeat(40) }), /변경할 수 없는 설정/, '운영지갑 주소는 화면에서 못 바꾼다');
  await rejects(A.setConfig(ctx, ADMINS.owner, { claimDays: 3 }), /7~365/);
  await rejects(A.setConfig(ctx, ADMINS.owner, { vaultAddress: '0x123' }), /EVM 주소/);
  await A.setConfig(ctx, ADMINS.owner, { claimDays: 60, officialCheck: 'advisory' });
  const cfg = await A.loadConfig(ctx.db, merge({ treasuryEvm: 'x' }));
  assert.equal(cfg.claimDays, 60); assert.equal(cfg.officialCheck, 'advisory'); assert.equal(cfg.drawQuorum, 2);
  assert.match(Object.values(ctx.db.dump('cl/audit')).pop().detail, /기본값/);
});

test('운영 현황·CSV — 수치와 수식 주입 방어', async () => {
  const ctx = makeCtx(); const w = await registerSigned(ctx, D, 'u1');
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 5 });
  evmLog(ctx, { coin: 'USDT', from: '0x5555555555555555555555555555555555555555', units: 2 });
  await D.scanEvm(ctx);
  const mine = await T.myEntries(ctx, 'u1');
  await T.submitNumbers(ctx, 'u1', { entryId: mine[0].entryId, nums: [1, 2, 3, 4, 5, 6] });
  const o = await A.overview(ctx, ADMINS.staff);
  assert.equal(o.queue.unmatched, 1); assert.equal(o.queue.noNumbers, 4); assert.equal(o.round.saleRound, 1253);
  assert.deepEqual(o.saleRoundEntries, { WLD: 1 }); assert.equal(o.roleName, '직원');
  await rejects(A.exportCsv(ctx, ADMINS.staff, { kind: 'entries' }), /권한이 없습니다/);
  await rejects(A.exportCsv(ctx, ADMINS.exec, { kind: 'secrets' }), /종류/);
  const csv = await A.exportCsv(ctx, ADMINS.exec, { kind: 'entries' });
  assert.equal(csv.rows, 5); assert.ok(csv.csv.startsWith('﻿"응모권ID"')); assert.match(csv.filename, /^COINLOTTO_entries_2026-12-03\.csv$/);
  for (const k of ['deposits', 'payouts', 'audit', 'draws']) assert.ok((await A.exportCsv(ctx, ADMINS.owner, { kind: k })).csv.length > 10);
  const { csvCell } = require('../src/util');
  assert.equal(csvCell('=HYPERLINK("http://evil")'), '"\'=HYPERLINK(""http://evil"")"', '엑셀 수식으로 실행되지 않게 무력화');
  const pub = await A.publishPublicConfig(ctx);
  assert.equal(pub.round.nextDrawRound, 1253); assert.equal(pub.policy.rank4Fixed, 2);
  assert.equal((await A.auditCheck(ctx, ADMINS.staff)).ok, true);
  assert.ok((await A.listAudit(ctx, ADMINS.staff, { limit: 2 })).items.length <= 2);
});

test('임대 잠금 — 겹쳐 실행되지 않고, 죽어도 ttl 뒤에 풀린다', async () => {
  const ctx = makeCtx(); let ran = 0;
  const r = await withLease(ctx, 'scan', 50000, async () => { ran++; const inner = await withLease(ctx, 'scan', 50000, async () => { ran++; }); assert.deepEqual(inner, { skipped: 'busy' }); return 'done'; });
  assert.equal(r, 'done'); assert.equal(ran, 1);
  assert.equal(await withLease(ctx, 'scan', 50000, async () => 'again'), 'again', '정상 종료 후 즉시 재사용');
  await ctx.db.ref('cl/state/locks/scan').set({ owner: 'dead', until: ctx.now() + 30000 });      // 죽은 인스턴스가 남긴 잠금
  assert.deepEqual(await withLease(ctx, 'scan', 50000, async () => 1), { skipped: 'busy' });
  ctx.setTime(ctx.now() + 30001);
  assert.equal(await withLease(ctx, 'scan', 50000, async () => 2), 2);
  await assert.rejects(withLease(ctx, 'scan', 50000, async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await withLease(ctx, 'scan', 50000, async () => 3), 3, '예외가 나도 잠금은 풀린다');
});
