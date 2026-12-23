'use strict';
/**
 * 입금 감지 · 귀속 · 응모권 발급
 * ------------------------------------------------------------------
 * 귀속 규칙
 *   EVM(WLD·USDT) : 보낸 주소가 서명으로 소유 증명된 등록 지갑이면 그 계정에 자동 발급
 *   XRP           : 계정별 고유 데스티네이션 태그로 자동 발급
 *   그 외         : 미매칭 대기열 → 임원 이상이 근거 메모와 함께 수동 귀속(감사 기록)
 * 멱등성
 *   입금 ID = 체인_트랜잭션해시(_로그인덱스), 응모권 ID = 입금ID-순번, 시리얼 = HMAC(응모권ID)
 *   같은 입금을 몇 번 처리해도 결과가 같다. 웹훅 중복·스캔 재시도·함수 재시작에 안전하다.
 */
const crypto = require('crypto');
const { verifyMessage, hashMessage, AbiCoder } = require('ethers');
const { normEvm, normXrp, splitUnits, serialFor, safeKey } = require('./util');
const { parseEvmTransfer, parseXrpPayment, TRANSFER_TOPIC, pad32 } = require('./chain');
const { bad, precond, notFound, exists, denied } = require('./errors');
const { requirePerm, requireUser } = require('./perm');
const { audit } = require('./audit');

const MAX_WALLETS_PER_USER = 5;
const ISSUE_CHUNK = 400;

function walletMessage(uid, address) {
  return 'COIN LOTTO wallet registration\n' +
         'This signature only proves wallet ownership. It is not a transaction and costs no gas.\n' +
         'uid: ' + uid + '\naddress: ' + address.toLowerCase();
}

/* ───────────── 지갑 · 태그 등록 (사용자) ───────────── */
/** EIP-1271: 계약 지갑에 '이 서명이 당신 것인가' 를 묻는다. 맞으면 0x1626ba7e 를 돌려준다. 읽기 전용 호출 */
const EIP1271_MAGIC = '0x1626ba7e';
async function isValid1271(ctx, addr, digest, sig) {
  const data = EIP1271_MAGIC + AbiCoder.defaultAbiCoder().encode(['bytes32', 'bytes'], [digest, sig]).slice(2);
  const calls = [];
  if (ctx.cfg.worldChain && typeof ctx.chain.wcCall === 'function') calls.push(() => ctx.chain.wcCall(addr, data));
  if (typeof ctx.chain.evmCall === 'function') calls.push(() => ctx.chain.evmCall(addr, data));
  for (const c of calls) {
    try { const r = String(await c() || ''); if (r.toLowerCase().slice(0, 10) === EIP1271_MAGIC) return true; } catch (e) { /* 계약이 아니거나 그 체인에 없음 → 다음 체인 */ }
  }
  return false;
}

async function registerWallet(ctx, uid, input) {
  requireUser(uid);
  const addr = normEvm(input && input.address);
  const msg = walletMessage(uid, addr), sig = String(input && input.signature || '');
  let signer = null;
  try { signer = verifyMessage(msg, sig).toLowerCase(); } catch (e) { signer = null; }
  if (signer !== addr) {
    /* 스마트 지갑(World App·Safe 등)은 개인키 서명이 아니라 EIP-1271(isValidSignature)로 확인한다 — World Chain → Optimism 순 */
    if (!/^0x[0-9a-fA-F]+$/.test(sig) || sig.length < 132) throw bad('서명 형식이 올바르지 않습니다');
    if (!(await isValid1271(ctx, addr, hashMessage(msg), sig))) throw denied('서명이 이 지갑 주소와 일치하지 않습니다');
  }
  const now = ctx.now(), db = ctx.db;
  const mine = (await db.ref('cl/users/' + uid + '/wallets/evm').get()).val() || {};
  if (!mine[addr] && Object.keys(mine).length >= MAX_WALLETS_PER_USER) throw precond('계정당 지갑은 ' + MAX_WALLETS_PER_USER + '개까지 등록할 수 있습니다');
  const res = await db.ref('cl/wallets/evm/' + addr).transaction(cur => cur ? (cur.uid === uid ? cur : undefined) : { uid, at: now });
  if (!res.committed) throw exists('이미 다른 계정에 등록된 지갑입니다');
  await db.ref('cl/users/' + uid + '/wallets/evm/' + addr).set(now);
  for (const coin of ['WLD', 'USDT']) {                       // 지급 주소 기본값 = 소유가 증명된 이 지갑
    await db.ref('cl/users/' + uid + '/payout/' + coin).transaction(cur => cur ? undefined : { address: addr, at: now, source: 'wallet' });
  }
  const credited = await rematchFrom(ctx, 'evm', addr);
  return { address: addr, credited };
}

async function getXrpTag(ctx, uid) {
  requireUser(uid);
  const db = ctx.db, now = ctx.now();
  const cur = (await db.ref('cl/users/' + uid + '/xrpTag').get()).val();
  if (cur) return { tag: cur, address: ctx.cfg.treasuryXrp };
  for (let i = 0; i < 10; i++) {
    const tag = crypto.randomInt(100000000, 4294967296);     // uint32 범위의 9~10자리
    const r = await db.ref('cl/xrpTags/' + tag).transaction(c => c ? undefined : { uid, at: now });
    if (!r.committed) continue;
    const u = await db.ref('cl/users/' + uid + '/xrpTag').transaction(c => c ? undefined : tag);
    if (!u.committed) { await db.ref('cl/xrpTags/' + tag).remove(); return { tag: u.snapshot.val(), address: ctx.cfg.treasuryXrp }; }
    return { tag, address: ctx.cfg.treasuryXrp };
  }
  throw new Error('태그 발급 실패 — 다시 시도하세요');
}

async function setPayoutAddress(ctx, uid, input) {
  requireUser(uid);
  const coin = input && input.coin;
  if (!ctx.cfg.tokens[coin]) throw bad('코인 종류가 올바르지 않습니다');
  const rec = { at: ctx.now(), source: 'user' };
  if (coin === 'XRP') {
    rec.address = normXrp(input.address);
    if (input.tag != null && input.tag !== '') {
      const t = Number(input.tag);
      if (!Number.isInteger(t) || t < 0 || t > 4294967295) throw bad('데스티네이션 태그는 0~4294967295 정수입니다');
      rec.tag = t;
    }
    if (rec.address === ctx.cfg.treasuryXrp) throw bad('운영 지갑 주소는 지급 주소로 쓸 수 없습니다');
  } else {
    rec.address = normEvm(input.address);
    if (ctx.cfg.treasuryEvm && rec.address === ctx.cfg.treasuryEvm.toLowerCase()) throw bad('운영 지갑 주소는 지급 주소로 쓸 수 없습니다');
  }
  await ctx.db.ref('cl/users/' + uid + '/payout/' + coin).set(rec);
  return rec;
}

/* ───────────── 입금 기록 · 귀속 ───────────── */
async function recordDeposit(ctx, dep) {
  const tok = ctx.cfg.tokens[dep.coin];
  if (!tok) return { id: dep.id, status: 'ignored' };
  const u = splitUnits(dep.amountAtomic, tok.decimals);
  const base = {
    id: dep.id, chain: dep.chain, coin: dep.coin, from: dep.from, amountAtomic: dep.amountAtomic,
    txHash: dep.txHash, block: dep.block || 0, tickets: u.tickets, remainderAtomic: u.remainderAtomic,
    seenAt: ctx.now(), status: 'received'
  };
  if (dep.tag != null) base.tag = dep.tag;
  if (dep.logIndex != null) base.logIndex = dep.logIndex;
  if (dep.network) base.network = dep.network;
  const res = await ctx.db.ref('cl/deposits/' + dep.id).transaction(cur => cur ? undefined : base);
  if (!res.committed) { const c = res.snapshot.val(); return { id: dep.id, status: c ? c.status : 'unknown', duplicate: true }; }
  return routeDeposit(ctx, base);
}

async function lookupOwner(ctx, rec) {
  if (rec.chain === 'evm') { const w = (await ctx.db.ref('cl/wallets/evm/' + rec.from).get()).val(); return w ? w.uid : null; }
  if (rec.chain === 'xrpl' && rec.tag != null) { const t = (await ctx.db.ref('cl/xrpTags/' + rec.tag).get()).val(); return t ? t.uid : null; }
  return null;
}

async function markUnmatched(ctx, rec, status) {
  const up = {};
  up['cl/deposits/' + rec.id + '/status'] = status;
  up['cl/unmatched/' + rec.id] = { coin: rec.coin, tickets: rec.tickets, from: rec.from, at: rec.seenAt, status };
  if (rec.tag != null) up['cl/unmatched/' + rec.id].tag = rec.tag;
  up['cl/unmatchedByFrom/' + rec.chain + '/' + rec.from + '/' + rec.id] = true;
  await ctx.db.ref().update(up);
  return { id: rec.id, status, tickets: rec.tickets };
}

async function routeDeposit(ctx, rec) {
  if (rec.tickets < 1) { await ctx.db.ref('cl/deposits/' + rec.id + '/status').set('dust'); return { id: rec.id, status: 'dust', tickets: 0 }; }
  if (rec.tickets > ctx.cfg.maxTicketsPerDeposit) return markUnmatched(ctx, rec, 'oversize');
  const uid = await lookupOwner(ctx, rec);
  if (!uid) return markUnmatched(ctx, rec, 'unmatched');
  return issueTickets(ctx, rec.id, uid, 'auto');
}

/** 입금 1건을 한 계정에 귀속시키고 응모권을 발급한다. 귀속 대상은 트랜잭션으로 단 한 번만 결정된다. */
async function issueTickets(ctx, depositId, uid, via) {
  const now = ctx.now();
  const res = await ctx.db.ref('cl/deposits/' + depositId).transaction(cur => {
    if (!cur) return undefined;
    if (cur.status === 'crediting') return cur.uid === uid ? cur : undefined;
    if (['received', 'unmatched', 'oversize'].indexOf(cur.status) < 0) return undefined;
    return Object.assign({}, cur, { status: 'crediting', uid, via, creditingAt: now });
  });
  const cur = res.snapshot.val();
  if (!res.committed) {
    if (cur && cur.status === 'credited') return { id: depositId, status: 'credited', duplicate: true, uid: cur.uid, tickets: cur.tickets };
    if (!cur) throw notFound('입금 기록이 없습니다');
    throw precond('이 입금은 이미 다른 계정으로 처리 중이거나 발급할 수 없는 상태입니다 (' + cur.status + ')');
  }
  return finishIssue(ctx, cur);
}

async function finishIssue(ctx, rec) {
  const db = ctx.db, now = ctx.now();
  // 재시도 경로: 이미 만들어진 응모권은 건드리지 않는다(사용자가 그새 번호를 골랐을 수 있다)
  const have = (await db.ref('cl/entries').orderByChild('depositId').equalTo(rec.id).get()).val() || {};
  let up = {}, n = 0;
  for (let i = 0; i < rec.tickets; i++) {
    const entryId = rec.id + '-' + i;
    if (!have[entryId]) {
      const serial = serialFor(ctx.secrets.serialSalt, entryId, rec.coin);
      up['cl/entries/' + entryId] = { uid: rec.uid, coin: rec.coin, serial, depositId: rec.id, issuedAt: now, status: 'issued' };
      up['cl/serials/' + serial] = entryId;
      if (++n >= ISSUE_CHUNK) { await db.ref().update(up); up = {}; n = 0; }
    }
  }
  if (n) { await db.ref().update(up); up = {}; }
  // 먼저 골라 둔 번호가 있으면 발급된 응모권에 순서대로 붙인다 (없으면 '번호 미선택'으로 남는다)
  const T = require('./tickets');
  await T.sweepQueue(ctx, rec.uid, rec.coin);
  let autoEntered = 0;
  for (let i = 0; i < rec.tickets; i++) {
    const entryId = rec.id + '-' + i;
    const e = have[entryId];
    if (e && e.nums) continue;
    if (!(await T.applyQueued(ctx, rec.uid, rec.coin, entryId))) break;      // 대기열이 비면 중단
    autoEntered++;
  }
  up['cl/deposits/' + rec.id + '/status'] = 'credited';
  up['cl/deposits/' + rec.id + '/creditedAt'] = now;
  up['cl/unmatched/' + rec.id] = null;
  up['cl/unmatchedByFrom/' + rec.chain + '/' + rec.from + '/' + rec.id] = null;
  await db.ref().update(up);
  return { id: rec.id, status: 'credited', uid: rec.uid, tickets: rec.tickets, coin: rec.coin, autoEntered };
}

async function rematchFrom(ctx, chain, from) {
  const ids = Object.keys((await ctx.db.ref('cl/unmatchedByFrom/' + chain + '/' + from).get()).val() || {});
  let credited = 0;
  for (const id of ids) {
    const rec = (await ctx.db.ref('cl/deposits/' + id).get()).val();
    if (!rec || rec.status !== 'unmatched') continue;
    const uid = await lookupOwner(ctx, rec);
    if (uid) { const r = await issueTickets(ctx, id, uid, 'late-registration'); credited += r.tickets || 0; }
  }
  return credited;
}

/** 주기 보정: 중단된 발급 재개, 등록과 입금이 엇갈려 남은 미매칭 재시도 */
async function repairDeposits(ctx) {
  const db = ctx.db, now = ctx.now(); const out = { resumed: 0, rerouted: 0, rematched: 0 };
  const stuck = (await db.ref('cl/deposits').orderByChild('status').equalTo('crediting').get()).val() || {};
  for (const id of Object.keys(stuck)) { await finishIssue(ctx, stuck[id]); out.resumed++; }
  const recv = (await db.ref('cl/deposits').orderByChild('status').equalTo('received').get()).val() || {};
  for (const id of Object.keys(recv)) if (now - recv[id].seenAt > 120000) { await routeDeposit(ctx, recv[id]); out.rerouted++; }
  const um = (await db.ref('cl/unmatched').get()).val() || {};
  for (const id of Object.keys(um)) {
    if (um[id].status !== 'unmatched') continue;
    const rec = (await db.ref('cl/deposits/' + id).get()).val();
    if (!rec || rec.status !== 'unmatched') continue;
    const uid = await lookupOwner(ctx, rec);
    if (uid) { await issueTickets(ctx, id, uid, 'late-registration'); out.rematched++; }
  }
  return out;
}

/* ───────────── 체인 스캔 ───────────── */
async function scanEvm(ctx) {
  const { db, cfg, chain } = ctx;
  if (!cfg.treasuryEvm) return { skipped: 'treasuryEvm 미설정' };
  const latest = await chain.evmBlockNumber();
  const safe = latest - cfg.evmConfirmations;
  const last = (await db.ref('cl/state/evm/lastBlock').get()).val();
  let from = last ? last + 1 : Math.max(1, safe - cfg.evmInitialLookback);
  const out = { from, to: from - 1, found: 0, credited: 0, unmatched: 0 };
  for (let chunk = 0; chunk < 25 && from <= safe; chunk++) {
    const to = Math.min(safe, from + cfg.evmChunk - 1);
    const logs = await chain.evmGetLogs({
      address: [cfg.tokens.WLD.address, cfg.tokens.USDT.address],
      topics: [TRANSFER_TOPIC, null, pad32(cfg.treasuryEvm)], fromBlock: from, toBlock: to
    });
    for (const log of logs || []) {
      const dep = parseEvmTransfer(log, cfg);
      if (!dep || dep.block > safe) continue;
      const r = await recordDeposit(ctx, dep);
      if (!r.duplicate) { out.found++; if (r.status === 'credited') out.credited++; if (r.status === 'unmatched' || r.status === 'oversize') out.unmatched++; }
    }
    await db.ref('cl/state/evm/lastBlock').set(to);
    out.to = to; from = to + 1;
  }
  return out;
}

/** World Chain WLD 입금 스캔 — scanEvm 과 같은 규칙(확인 수·조각 크기·중복 방지), 상태는 cl/state/wc 에 따로 */
async function scanWc(ctx) {
  const { db, cfg, chain } = ctx;
  if (!cfg.worldChain || !cfg.tokens.WLD.wcAddress) return { skipped: 'World Chain 꺼짐' };
  if (!cfg.treasuryEvm) return { skipped: 'treasuryEvm 미설정' };
  if (typeof chain.wcBlockNumber !== 'function') return { skipped: 'World Chain 접속 주소 없음' };
  const latest = await chain.wcBlockNumber();
  const safe = latest - (cfg.wcConfirmations || cfg.evmConfirmations);
  const last = (await db.ref('cl/state/wc/lastBlock').get()).val();
  let from = last ? last + 1 : Math.max(1, safe - cfg.evmInitialLookback);
  const out = { from, to: from - 1, found: 0, credited: 0, unmatched: 0 };
  for (let chunk = 0; chunk < 25 && from <= safe; chunk++) {
    const to = Math.min(safe, from + cfg.evmChunk - 1);
    const logs = await chain.wcGetLogs({ address: [cfg.tokens.WLD.wcAddress], topics: [TRANSFER_TOPIC, null, pad32(cfg.treasuryEvm)], fromBlock: from, toBlock: to });
    for (const log of logs || []) {
      const dep = parseEvmTransfer(log, cfg, 'wc');
      if (!dep || dep.block > safe) continue;
      const r = await recordDeposit(ctx, dep);
      if (!r.duplicate) { out.found++; if (r.status === 'credited') out.credited++; if (r.status === 'unmatched' || r.status === 'oversize') out.unmatched++; }
    }
    await db.ref('cl/state/wc/lastBlock').set(to);
    out.to = to; from = to + 1;
  }
  return out;
}

async function scanXrp(ctx) {
  const { db, cfg, chain } = ctx;
  if (!cfg.treasuryXrp) return { skipped: 'treasuryXrp 미설정' };
  const validated = await chain.xrpValidatedLedger();
  const last = (await db.ref('cl/state/xrp/lastLedger').get()).val();
  const min = last ? last + 1 : Math.max(1, validated - 900);
  const out = { from: min, to: validated, found: 0, credited: 0, unmatched: 0 };
  if (min > validated) return out;
  let marker, pages = 0, complete = false;
  do {
    const res = await chain.xrpAccountTx({ account: cfg.treasuryXrp, min, max: validated, marker });
    for (const e of res.transactions || []) {
      const dep = parseXrpPayment(e, cfg.treasuryXrp);
      if (!dep) continue;
      const r = await recordDeposit(ctx, dep);
      if (!r.duplicate) { out.found++; if (r.status === 'credited') out.credited++; if (r.status === 'unmatched' || r.status === 'oversize') out.unmatched++; }
    }
    marker = res.marker; if (!marker) complete = true;
  } while (marker && ++pages < 30);
  if (complete) await db.ref('cl/state/xrp/lastLedger').set(validated);   // 끝까지 읽은 경우에만 전진
  else out.partial = true;
  return out;
}

/* ───────────── 관리자: 미매칭 수동 귀속 ───────────── */
async function listUnmatched(ctx, actor) {
  requirePerm(actor, 'deposit');
  const um = (await ctx.db.ref('cl/unmatched').get()).val() || {};
  return Object.keys(um).sort().map(id => Object.assign({ id }, um[id]));
}
async function assignDeposit(ctx, actor, input) {
  requirePerm(actor, 'deposit_assign');
  const id = safeKey(input && input.depositId), uid = safeKey(input && input.uid);
  const memo = String((input && input.memo) || '').trim();
  if (memo.length < 5) throw bad('귀속 근거 메모를 5자 이상 남겨야 합니다 (예: 거래소 출금 내역 확인)');
  if (uid === actor.uid) throw denied('본인 계정으로는 수동 귀속할 수 없습니다');
  if (ctx.auth) { try { await ctx.auth.getUser(uid); } catch (e) { throw notFound('해당 회원번호(uid)의 계정이 없습니다'); } }
  const rec = (await ctx.db.ref('cl/deposits/' + id).get()).val();
  if (!rec) throw notFound('입금 기록이 없습니다');
  if (rec.status !== 'unmatched' && rec.status !== 'oversize') throw precond('미매칭 상태의 입금만 수동 귀속할 수 있습니다 (' + rec.status + ')');
  const r = await issueTickets(ctx, id, uid, 'manual:' + actor.uid);
  await audit(ctx, actor, '입금 수동 귀속', { depositId: id, uid, coin: rec.coin, tickets: rec.tickets, from: rec.from, memo });
  return r;
}

module.exports = {
  walletMessage, registerWallet, getXrpTag, setPayoutAddress,
  recordDeposit, routeDeposit, issueTickets, finishIssue, repairDeposits, rematchFrom,
  scanEvm, scanWc, scanXrp, listUnmatched, assignDeposit, MAX_WALLETS_PER_USER
};
