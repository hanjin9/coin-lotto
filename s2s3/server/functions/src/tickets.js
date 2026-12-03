'use strict';
/**
 * 번호 제출 — 한 번 제출하면 변경 불가.
 * 편입 회차는 서버 시각으로 결정한다: 토요일 12:00 KST 마감 이후 제출분은 다음 회차로 넘어간다.
 * 따라서 추첨 결과를 본 뒤 번호를 고르는 일은 구조적으로 불가능하다.
 */
const E = require('./engine');
const R = require('./rounds');
const { safeKey } = require('./util');
const { bad, precond, notFound } = require('./errors');
const { requireUser } = require('./perm');

async function submitNumbers(ctx, uid, input) {
  requireUser(uid);
  const entryId = safeKey(input && input.entryId);
  let nums; try { nums = E.validateTicketNums(input.nums); } catch (e) { throw bad(e.message); }
  const now = ctx.now(), round = R.saleRound(now);
  const res = await ctx.db.ref('cl/entries/' + entryId).transaction(cur => {
    if (!cur || cur.uid !== uid || cur.nums) return undefined;
    return Object.assign({}, cur, { nums, round, status: 'entered', enteredAt: now });
  });
  if (!res.committed) {
    const cur = res.snapshot.val();
    if (!cur || cur.uid !== uid) throw notFound('응모권을 찾을 수 없습니다');
    throw precond('이미 번호가 확정된 응모권입니다 (변경 불가)');
  }
  const e = res.snapshot.val();
  await ctx.db.ref('cl/public/roundStats/' + round + '/' + e.coin).transaction(c => (c || 0) + 1);
  return { entryId, round, nums, coin: e.coin, serial: e.serial, drawTimeMs: R.drawTimeMs(round) };
}

async function submitNumbersBatch(ctx, uid, items) {
  requireUser(uid);
  if (!Array.isArray(items) || !items.length) throw bad('제출할 응모권이 없습니다');
  if (items.length > ctx.cfg.maxNumbersBatch) throw bad('한 번에 ' + ctx.cfg.maxNumbersBatch + '장까지 제출할 수 있습니다');
  const out = [];
  for (const it of items) {
    try { out.push(Object.assign({ ok: true }, await submitNumbers(ctx, uid, it))); }
    catch (e) { out.push({ ok: false, entryId: it && it.entryId, error: e.message }); }
  }
  return out;
}

/* ───────────── 번호 예약 (먼저 고르고 나중에 입금) ─────────────
 * 화면 흐름은 '번호 선택 → 입금'이다. 고른 번호는 계정·코인별 대기열에 쌓였다가
 * 입금이 확인되어 응모권이 발급되는 순간, 오래된 것부터 자동으로 붙는다.
 * 회차는 번호가 실제로 붙는 시각(서버 시계)으로 정해지므로 추첨 뒤에 끼워넣을 방법은 없다. */
const MAX_QUEUE = 300;

async function reserveNumbers(ctx, uid, input) {
  requireUser(uid);
  const coin = input && input.coin, list = input && input.list;
  if (!ctx.cfg.tokens[coin]) throw bad('코인 종류가 올바르지 않습니다');
  if (!Array.isArray(list) || !list.length) throw bad('번호를 한 장 이상 선택하세요');
  if (list.length > ctx.cfg.maxNumbersBatch) throw bad('한 번에 ' + ctx.cfg.maxNumbersBatch + '장까지 가능합니다');
  const sets = list.map(n => { try { return E.validateTicketNums(n); } catch (e) { throw bad(e.message); } });
  const db = ctx.db, now = ctx.now();
  const mine = (await db.ref('cl/entries').orderByChild('uid').equalTo(uid).get()).val() || {};
  const open = Object.keys(mine).sort().filter(id => mine[id].coin === coin && !mine[id].nums);
  const qref = db.ref('cl/queue/' + uid + '/' + coin);
  const queued = Object.keys((await qref.get()).val() || {}).length;
  const out = [];
  for (const nums of sets) {
    let done = null;
    while (open.length && !done) {                      // 이미 입금된 빈 응모권이 있으면 거기에 바로 확정
      const entryId = open.shift();
      try { done = await submitNumbers(ctx, uid, { entryId, nums }); } catch (e) { if (e.code !== 'failed-precondition') throw e; }
    }
    if (done) { out.push({ state: 'entered', entryId: done.entryId, serial: done.serial, round: done.round, nums }); continue; }
    if (queued + out.filter(o => o.state === 'queued').length >= MAX_QUEUE) throw precond('입금 대기 중인 번호가 너무 많습니다 (' + MAX_QUEUE + '장) — 입금 후 다시 시도하세요');
    const ref = qref.push();
    await ref.set({ nums, at: now });
    out.push({ state: 'queued', queueId: ref.key, nums });
  }
  return { coin, items: out };
}

/** 중단으로 '사용 중' 표시만 남은 예약을 정리한다: 이미 그 번호로 확정됐으면 삭제, 아니면 대기열로 되돌린다. */
async function sweepQueue(ctx, uid, coin) {
  const qref = ctx.db.ref('cl/queue/' + uid + '/' + coin), q = (await qref.get()).val() || {};
  let fixed = 0;
  for (const k of Object.keys(q)) {
    if (!q[k].usedBy) continue;
    const e = (await ctx.db.ref('cl/entries/' + q[k].usedBy).get()).val();
    if (e && !e.nums) continue;                                       // 아직 적용 전 — applyQueued가 이어서 처리한다
    const same = e && e.nums && e.nums.join(',') === (q[k].nums || []).join(',');
    await qref.child(k).transaction(cur => !cur ? undefined : (same ? null : Object.assign({}, cur, { usedBy: null })));
    fixed++;
  }
  return fixed;
}

/** 새로 발급된 응모권에 대기열의 가장 오래된 번호를 붙인다. 중간에 끊겨도 번호가 두 장에 붙지 않는다. */
async function applyQueued(ctx, uid, coin, entryId) {
  const db = ctx.db, qref = db.ref('cl/queue/' + uid + '/' + coin);
  const q = (await qref.get()).val() || {};
  const keys = Object.keys(q).sort((a, b) => (q[a].at - q[b].at) || (a < b ? -1 : 1));
  for (const k of keys) {
    const res = await qref.child(k).transaction(cur => (cur && (!cur.usedBy || cur.usedBy === entryId)) ? Object.assign({}, cur, { usedBy: entryId }) : undefined);
    if (!res.committed) continue;
    const item = res.snapshot.val();
    try { await submitNumbers(ctx, uid, { entryId, nums: item.nums }); }
    catch (e) { if (e.code !== 'failed-precondition') { throw e; } }      // 이미 번호가 있으면 그대로 둔다
    await qref.child(k).remove();
    return true;
  }
  return false;
}

async function cancelQueued(ctx, uid, input) {
  requireUser(uid);
  const coin = input && input.coin, id = safeKey(input && input.queueId);
  if (!ctx.cfg.tokens[coin]) throw bad('코인 종류가 올바르지 않습니다');
  const res = await ctx.db.ref('cl/queue/' + uid + '/' + coin + '/' + id).transaction(cur => (cur && !cur.usedBy) ? null : undefined);
  if (!res.committed) throw notFound('취소할 수 있는 예약 번호가 없습니다');
  return { cancelled: id };
}

async function myQueue(ctx, uid) {
  requireUser(uid);
  for (const c of Object.keys((await ctx.db.ref('cl/queue/' + uid).get()).val() || {})) await sweepQueue(ctx, uid, c);
  const all = (await ctx.db.ref('cl/queue/' + uid).get()).val() || {}, out = [];
  Object.keys(all).forEach(coin => Object.keys(all[coin]).forEach(k => out.push({ queueId: k, coin, nums: all[coin][k].nums, at: all[coin][k].at })));
  return out.sort((a, b) => a.at - b.at);
}

async function myEntries(ctx, uid) {
  requireUser(uid);
  const all = (await ctx.db.ref('cl/entries').orderByChild('uid').equalTo(uid).get()).val() || {};
  return Object.keys(all).sort().map(id => {
    const e = all[id];
    return { entryId: id, coin: e.coin, serial: e.serial, status: e.status, nums: e.nums || null, round: e.round || null, issuedAt: e.issuedAt, enteredAt: e.enteredAt || null };
  });
}
module.exports = { submitNumbers, submitNumbersBatch, myEntries, reserveNumbers, applyQueued, sweepQueue, cancelQueued, myQueue, MAX_QUEUE };
