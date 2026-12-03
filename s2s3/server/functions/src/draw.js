'use strict';
/**
 * 응모 확정(커밋) → 당첨번호 제출(정족수) → 자동 정산
 * ------------------------------------------------------------------
 * 공정성의 세 기둥
 *  1) 마감 후 응모 집합이 동결된다 (tickets.js가 마감 이후 제출분을 다음 회차로 보낸다)
 *  2) 추첨 전에 응모 전체의 머클루트를 확정·공개한다 → 추첨 후 당첨 응모권을 끼워넣을 수 없다
 *  3) 당첨번호는 서로 다른 관리자 drawQuorum명이 같은 번호를 내야 확정되고,
 *     닿을 수 있으면 동행복권 공식 API와 대조한다
 * 정산은 엔진의 순수 함수로 계산하고, 보존 법칙을 통과해야만 기록한다.
 */
const { StandardMerkleTree } = require('@openzeppelin/merkle-tree');
const { keccak256, toUtf8Bytes } = require('ethers');
const E = require('./engine');
const R = require('./rounds');
const { bad, precond, notFound } = require('./errors');
const { requirePerm, hasPerm } = require('./perm');
const { audit } = require('./audit');

const COMMIT_GRACE_MS = 2 * 60 * 1000;   // 마감 직전 제출 요청이 모두 끝나기를 기다리는 여유
const CHUNK = 400;
const SYSTEM = { uid: 'system', role: 'system', email: '' };

function entriesRoot(round, list) {
  if (!list.length) return keccak256(toUtf8Bytes('COINLOTTO:EMPTY:' + round));
  return StandardMerkleTree.of(list.map(e => [e.id, e.coin, e.nums]), ['string', 'string', 'uint8[6]']).root;
}
async function loadRoundEntries(ctx, round) {
  const all = (await ctx.db.ref('cl/entries').orderByChild('round').equalTo(round).get()).val() || {};
  return Object.keys(all).sort().filter(id => Array.isArray(all[id].nums) && all[id].nums.length === 6)
    .map(id => ({ id, uid: all[id].uid, coin: all[id].coin, nums: all[id].nums, serial: all[id].serial, depositId: all[id].depositId }));
}
function intRound(v) { const r = Number(v); if (!Number.isInteger(r) || r < R.BASE_ROUND || r > R.BASE_ROUND + 5000) throw bad('회차가 올바르지 않습니다'); return r; }

/** 응모 확정 — 마감 후 1회. 이미 있으면 그대로 돌려준다. */
async function commitRound(ctx, roundIn) {
  const round = intRound(roundIn), now = ctx.now(), db = ctx.db;
  if (now < R.cutoffMs(round) + COMMIT_GRACE_MS) throw precond('아직 판매 마감 전입니다 — 마감 2분 후부터 확정할 수 있습니다');
  const have = (await db.ref('cl/draws/' + round + '/commit').get()).val();
  if (have) return Object.assign({ already: true }, have);
  const list = await loadRoundEntries(ctx, round);
  const byCoin = { WLD: 0, XRP: 0, USDT: 0 };
  list.forEach(e => { byCoin[e.coin] = (byCoin[e.coin] || 0) + 1; });
  // 누구나 루트를 재계산할 수 있도록 응모 목록을 공개한다 (계정·시리얼 없이 ID·코인·번호만)
  let up = {}, n = 0;
  for (const e of list) {
    up['cl/public/roundEntries/' + round + '/' + e.id] = { c: e.coin, n: e.nums };
    if (++n >= CHUNK) { await db.ref().update(up); up = {}; n = 0; }
  }
  if (n) await db.ref().update(up);
  const commit = { root: entriesRoot(round, list), count: list.length, byCoin, at: now, late: now >= R.drawInputOpenMs(round) };
  const res = await db.ref('cl/draws/' + round).transaction(cur => (cur && cur.commit) ? undefined : Object.assign({}, cur || {}, { round, commit, state: 'committed' }));
  if (!res.committed) return Object.assign({ already: true }, res.snapshot.val().commit);
  await audit(ctx, SYSTEM, '응모 확정', { round, count: commit.count, byCoin, root: commit.root, late: commit.late });
  return commit;
}

function subKey(s) { return s.nums.join(',') + '+' + s.bonus; }

/** 당첨번호 제출. 정족수가 차면 즉시 정산까지 진행한다. */
async function submitDrawNumbers(ctx, actor, input) {
  requirePerm(actor, 'draw');
  const round = intRound(input && input.round);
  let d; try { d = E.validateDraw(input.nums, input.bonus); } catch (e) { throw bad(e.message); }
  const now = ctx.now(), db = ctx.db;
  if (now < R.drawInputOpenMs(round)) throw precond('제' + round + '회는 아직 추첨 전입니다 — 추첨 방송 이후에 입력하세요');
  let draw = (await db.ref('cl/draws/' + round).get()).val();
  if (!draw || !draw.commit) { await commitRound(ctx, round); draw = (await db.ref('cl/draws/' + round).get()).val(); }
  if (draw.state !== 'committed') throw precond('제' + round + '회는 이미 확정되었습니다');
  await db.ref('cl/drawSubmissions/' + round + '/' + actor.uid).set({ nums: d.nums, bonus: d.bonus, at: now, role: actor.role, email: actor.email || '' });
  await audit(ctx, actor, '당첨번호 제출', { round, nums: d.nums, bonus: d.bonus });
  return evaluateDraw(ctx, round, actor);
}

async function evaluateDraw(ctx, round, actor) {
  const db = ctx.db, quorum = Math.max(1, ctx.cfg.drawQuorum);
  const all = (await db.ref('cl/drawSubmissions/' + round).get()).val() || {};
  // 현재 명부에 있고 번호 제출 권한이 있는 관리자의 제출만 센다 (해임된 관리자의 표는 무효)
  const roster = (await db.ref('cl/admins').get()).val() || {};
  const subs = {};
  Object.keys(all).forEach(uid => { if (roster[uid] && hasPerm({ uid, role: roster[uid].role }, 'draw')) subs[uid] = all[uid]; });
  const groups = {};
  Object.keys(subs).forEach(uid => { const k = subKey(subs[uid]); (groups[k] = groups[k] || { nums: subs[uid].nums, bonus: subs[uid].bonus, uids: [] }).uids.push(uid); });
  const ranked = Object.values(groups).sort((a, b) => b.uids.length - a.uids.length);
  const best = ranked[0], second = ranked[1], conflict = ranked.length > 1;
  // 확정 조건: 최다 득표가 정족수 이상이고, 경쟁 값이 정족수에 못 미치며 동률이 아닐 것
  const decided = !!best && best.uids.length >= quorum && (!second || (second.uids.length < quorum && second.uids.length < best.uids.length));
  if (!decided) {
    if (conflict) {
      await db.ref('cl/draws/' + round + '/conflict').set(true);
      await audit(ctx, actor, '당첨번호 불일치', { round, submissions: ranked.map(g => ({ nums: g.nums, bonus: g.bonus, by: g.uids.length })) });
    }
    return { finalized: false, round, submitted: Object.keys(subs).length, needed: Math.max(0, quorum - (best ? best.uids.length : 0)), conflict };
  }
  // 동행복권 공식 발표와 대조 (닿을 때만)
  let official = { checked: false };
  if (ctx.cfg.officialCheck !== 'off') {
    let r; try { r = await ctx.official(round); } catch (e) { r = { ok: false, reason: 'error' }; }
    if (r && r.ok) {
      const match = r.bonus === best.bonus && r.nums.slice().sort((a, b) => a - b).join(',') === best.nums.join(',');
      official = { checked: true, match };
      if (!match) {
        await audit(ctx, actor, '공식 발표와 불일치', { round, submitted: { nums: best.nums, bonus: best.bonus }, official: { nums: r.nums, bonus: r.bonus } });
        if (ctx.cfg.officialCheck === 'enforce-if-reachable') {
          await db.ref('cl/draws/' + round + '/officialMismatch').set(true);
          throw precond('동행복권 공식 발표와 번호가 다릅니다 — 다시 확인 후 제출하세요', { official: { nums: r.nums, bonus: r.bonus } });
        }
      }
    } else official = { checked: false, reason: (r && r.reason) || 'unreachable' };
  }
  return settle(ctx, round, best.nums, best.bonus, { signers: best.uids, official }, actor);
}

/** 이월 잔액 — 코인별 최소단위 정수(E.DEC). 장부(cl/carryLedger) 값도 전부 최소단위 정수다. */
async function carryBalances(ctx) {
  const led = (await ctx.db.ref('cl/carryLedger').get()).val() || {};
  const out = {};
  E.COINS.forEach(c => { out[c] = Object.values(led[c] || {}).reduce((s, v) => s + (Number(v) || 0), 0); if (out[c] < 0) throw new Error('이월 잔액이 음수입니다: ' + c); });
  return out;
}

async function settle(ctx, round, nums, bonus, meta, actor) {
  const now = ctx.now();
  const carryIn = await carryBalances(ctx);
  const res = await ctx.db.ref('cl/draws/' + round).transaction(cur => {
    if (!cur || !cur.commit || cur.state !== 'committed') return undefined;
    return Object.assign({}, cur, { state: 'settling', nums, bonus, carryIn, settlingAt: now, signers: meta.signers, official: meta.official, conflict: null, officialMismatch: null });
  });
  if (!res.committed) throw precond('이미 정산 중이거나 확정된 회차입니다');
  return finishSettle(ctx, round, actor);
}

/** 정산 본체 — 'settling' 상태에서만 동작하며 몇 번을 다시 실행해도 결과가 같다. */
async function finishSettle(ctx, round, actor) {
  const db = ctx.db;
  const draw = (await db.ref('cl/draws/' + round).get()).val();
  if (!draw || draw.state !== 'settling') throw precond('정산 진행 상태가 아닙니다');
  const list = await loadRoundEntries(ctx, round);
  const root = entriesRoot(round, list);
  if (root !== draw.commit.root || list.length !== draw.commit.count) {
    await db.ref('cl/draws/' + round + '/state').set('error');
    await audit(ctx, SYSTEM, '정산 중단 — 응모 집합이 확정 시점과 다름', { round, committed: draw.commit.root, now: root, countCommitted: draw.commit.count, countNow: list.length });
    throw precond('응모 집합이 확정 시점과 다릅니다 — 정산을 중단했습니다. 감사 로그를 확인하세요');
  }
  const result = E.settleRound({ round, nums: draw.nums, bonus: draw.bonus, tickets: list.map(e => ({ id: e.id, coin: e.coin, nums: e.nums })), carryIn: draw.carryIn || {} });
  E.COINS.forEach(c => E.assertConservation(result.byCoin[c]));

  const byId = {}; list.forEach(e => { byId[e.id] = e; });
  const have = (await db.ref('cl/payouts').orderByChild('round').equalTo(round).get()).val() || {};
  const addrCache = {};
  const base = draw.settlingAt, deadline = base + ctx.cfg.claimDays * 86400000;
  let up = {}, n = 0;
  for (const w of result.winners) {
    const e = byId[w.id], id = round + '_' + w.id;
    if (have[id]) continue;                                   // 재실행: 이미 진행된 지급 건은 건드리지 않는다
    if (!(e.uid in addrCache)) addrCache[e.uid] = (await db.ref('cl/users/' + e.uid + '/payout').get()).val() || {};
    const a = addrCache[e.uid][w.coin];
    const rec = { id, round, coin: w.coin, rank: w.rank, amount: w.amount, amountUnits: w.amountUnits, entryId: w.id, uid: e.uid, serial: e.serial,
                  status: w.amountUnits > 0 ? 'won' : 'zero', wonAt: base, deadline, channel: 'manual' };
    if (a && a.address) { rec.payoutAddress = a.address; if (a.tag != null) rec.payoutTag = a.tag; }
    up['cl/payouts/' + id] = rec;
    up['cl/payoutPublic/' + e.serial] = { round, coin: w.coin, rank: w.rank, amount: w.amount, status: rec.status, deadline };
    up['cl/userPayouts/' + e.uid + '/' + id] = true;
    if (++n >= CHUNK) { await db.ref().update(up); up = {}; n = 0; }
  }
  const stats = {};
  E.COINS.forEach(c => {
    const r = result.byCoin[c];
    const f = v => E.fmtUnits(v, c);   // 화면·CSV용 코인 문자열. 원래 정수는 units 에 보존
    stats[c] = { entries: r.entries, fund0: f(r.fund0), carryIn: f(r.carryIn), pool: f(r.pool), rankCount: r.rankCount,
                 payPer: { 1: f(r.payPer[1]), 2: f(r.payPer[2]), 3: f(r.payPer[3]), 4: f(r.payPer[4]) },
                 paidTotal: f(r.paidTotal), subsidy: f(r.subsidy), operatingNet: f(r.operatingNet), carryOut: f(r.carryOut), rank4Reduced: r.rank4Reduced,
                 dec: E.DEC[c], units: { unit: r.unit, entries: r.units, fund0: r.fund0, carryIn: r.carryIn, pool: r.pool, paidTotal: r.paidTotal,
                   subsidy: r.subsidy, operatingNet: r.operatingNet, carryOut: r.carryOut } };
    up['cl/carryLedger/' + c + '/settle_' + round] = r.carryOut - r.carryIn;
  });
  up['cl/draws/' + round + '/state'] = 'settled';
  up['cl/draws/' + round + '/settledAt'] = ctx.now();
  up['cl/draws/' + round + '/byCoin'] = stats;
  up['cl/draws/' + round + '/winnerCount'] = result.winners.length;
  up['cl/draws/' + round + '/totalEntries'] = result.totalEntries;
  up['cl/draws/' + round + '/claimDeadline'] = deadline;
  up['cl/public/lastDraw'] = { round, nums: draw.nums, bonus: draw.bonus, at: base, winnerCount: result.winners.length };
  await db.ref().update(up);
  await audit(ctx, actor || SYSTEM, '정산 확정', { round, nums: draw.nums, bonus: draw.bonus, entries: result.totalEntries, winners: result.winners.length,
    paid: { WLD: stats.WLD.paidTotal, XRP: stats.XRP.paidTotal, USDT: stats.USDT.paidTotal }, signers: draw.signers, official: draw.official });
  return { finalized: true, round, nums: draw.nums, bonus: draw.bonus, totalEntries: result.totalEntries, winnerCount: result.winners.length, byCoin: stats, claimDeadline: deadline, official: draw.official };
}

async function resumeSettlement(ctx, actor, input) {
  requirePerm(actor, 'settle');
  const round = intRound(input && input.round);
  await audit(ctx, actor, '정산 재개', { round });
  return finishSettle(ctx, round, actor);
}
async function getDraw(ctx, roundIn) {
  const d = (await ctx.db.ref('cl/draws/' + intRound(roundIn)).get()).val();
  if (!d) throw notFound('해당 회차 기록이 없습니다');
  return d;
}
async function listDraws(ctx, actor, input) {
  requirePerm(actor, 'view');
  const all = (await ctx.db.ref('cl/draws').get()).val() || {};
  const subs = (await ctx.db.ref('cl/drawSubmissions').get()).val() || {};
  const n = Math.min(100, Math.max(1, Number((input && input.limit) || 30)));
  return Object.keys(all).map(Number).sort((a, b) => b - a).slice(0, n).map(r => {
    const d = all[r], s = subs[r] || {};
    return { round: d.round, state: d.state, nums: d.nums || null, bonus: d.bonus || null, commit: d.commit || null, totalEntries: d.totalEntries == null ? (d.commit ? d.commit.count : 0) : d.totalEntries,
      winnerCount: d.winnerCount == null ? null : d.winnerCount, byCoin: d.byCoin || null, claimDeadline: d.claimDeadline || null, official: d.official || null,
      conflict: !!d.conflict, officialMismatch: !!d.officialMismatch, drawTimeMs: R.drawTimeMs(d.round),
      submissions: Object.keys(s).map(uid => ({ email: s[uid].email || uid, role: s[uid].role, at: s[uid].at, mine: uid === actor.uid, nums: uid === actor.uid || d.state === 'settled' ? s[uid].nums : null, bonus: uid === actor.uid || d.state === 'settled' ? s[uid].bonus : null })) };
  });
}
module.exports = { listDraws, commitRound, submitDrawNumbers, evaluateDraw, settle, finishSettle, resumeSettlement, getDraw, carryBalances, entriesRoot, loadRoundEntries, COMMIT_GRACE_MS, SYSTEM };
