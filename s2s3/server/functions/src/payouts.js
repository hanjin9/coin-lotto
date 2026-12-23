'use strict';
/**
 * 배당 지급 — 청구주의 + 3단계 통제 + 온체인 검증
 * ------------------------------------------------------------------
 *   당첨확정(won) → 청구접수(claimed) → 승인(approved) → 지급완료(paid)
 *                                        └ 반려 시 won으로 복귀
 *   기한 내 미청구 → 기한만료(expired) → 정책에 따라 다음 회차 이월
 * 통제
 *   · 청구를 대리 접수한 관리자는 그 건을 승인할 수 없다
 *   · 승인자는 그 건을 확정할 수 없다 (requireDistinctApprover)
 *   · 지급 확정은 체인에서 '운영지갑 → 청구 주소, 해당 토큰, 해당 수량 이상' 전송이
 *     실제로 확인되어야만 기록된다. 한 번 쓴 전송은 다른 지급에 다시 쓸 수 없다.
 */
const E = require('./engine');
const { verifyMessage } = require('ethers');
const { normEvm, normXrp, normSerial, toAtomic, safeKey } = require('./util');
const { TRANSFER_TOPIC, topicToAddr } = require('./chain');
const { bad, precond, notFound, denied } = require('./errors');
const { requirePerm, requireUser } = require('./perm');
const { audit } = require('./audit');

const FLOW = Object.freeze({ won: '당첨확정', claimed: '청구접수', approved: '승인', paid: '지급완료', expired: '기한만료', zero: '지급액 없음' });

function claimMessage(serial, address) {
  return 'COIN LOTTO prize claim\nThis signature proves you own the wallet that bought this ticket. It is not a transaction.\n' +
         'serial: ' + serial + '\npayout: ' + address.toLowerCase();
}
function normPayoutAddress(ctx, coin, address, tag) {
  const out = {};
  if (coin === 'XRP') {
    out.address = normXrp(address);
    if (out.address === ctx.cfg.treasuryXrp) throw bad('운영 지갑 주소로는 지급할 수 없습니다');
    if (tag != null && tag !== '') { const t = Number(tag); if (!Number.isInteger(t) || t < 0 || t > 4294967295) throw bad('데스티네이션 태그가 올바르지 않습니다'); out.tag = t; }
  } else {
    out.address = normEvm(address);
    const banned = [ctx.cfg.treasuryEvm, ctx.cfg.vaultAddress].filter(Boolean).map(s => s.toLowerCase());
    if (banned.indexOf(out.address) >= 0) throw bad('운영 지갑 주소로는 지급할 수 없습니다');
  }
  return out;
}
async function payoutIdBySerial(ctx, serialIn) {
  const serial = normSerial(serialIn);
  const entryId = (await ctx.db.ref('cl/serials/' + serial).get()).val();
  if (!entryId) return null;
  const e = (await ctx.db.ref('cl/entries/' + entryId).get()).val();
  if (!e || !e.round) return null;
  return { serial, entryId, entry: e, payoutId: e.round + '_' + entryId };
}
async function setPublic(ctx, p, status) { await ctx.db.ref('cl/payoutPublic/' + p.serial + '/status').set(status); }

/** 지급 건의 최소단위 정수 (amountUnits 가 없는 옛 기록은 amount 에서 환산) */
function payoutUnits(p) { return p.amountUnits != null ? p.amountUnits : E.parseUnits(p.amount, p.coin); }

/** 상태 전이 — 기대 상태일 때만 바꾼다. 실패하면 사유를 돌려준다. */
async function transition(ctx, id, from, patchFn) {
  let why = null;
  const res = await ctx.db.ref('cl/payouts/' + id).transaction(cur => {
    if (!cur) { why = 'missing'; return undefined; }
    if (cur.status !== from) { why = 'status:' + cur.status; return undefined; }
    const patch = patchFn(cur);
    if (typeof patch === 'string') { why = patch; return undefined; }
    return Object.assign({}, cur, patch);
  });
  return { ok: res.committed, why, payout: res.snapshot.val() };
}
function explain(t, action) {
  if (t.why === 'missing') return notFound('당첨 내역이 없습니다');
  if (t.why === 'expired') return precond('청구 기한이 지났습니다');
  if (t.why === 'vault') return precond('이 당첨금은 온체인 금고에서 직접 수령합니다');
  if (t.why && t.why.indexOf('status:') === 0) return precond(action + '할 수 없는 상태입니다 (' + (FLOW[t.why.slice(7)] || t.why.slice(7)) + ')');
  return precond(t.why || '처리할 수 없습니다');
}
function claimPatch(ctx, addr, via, extra) {
  const now = ctx.now();
  return (cur) => {
    if (cur.channel !== 'manual') return 'vault';
    if (now > cur.deadline) return 'expired';
    return Object.assign({ status: 'claimed', claimedAt: now, claimedVia: via, payoutAddress: addr.address, payoutTag: addr.tag == null ? null : addr.tag }, extra || {});
  };
}

/* ───────────── 당첨자 본인 청구 ───────────── */
async function claimPayout(ctx, uid, input) {
  requireUser(uid);
  const found = await payoutIdBySerial(ctx, input && input.serial);
  const p = found ? (await ctx.db.ref('cl/payouts/' + found.payoutId).get()).val() : null;
  if (!p || p.uid !== uid) throw notFound('당첨 내역이 없습니다');           // 남의 시리얼은 존재 여부도 알려주지 않는다
  let addr;
  if (input.address) addr = normPayoutAddress(ctx, p.coin, input.address, input.tag);
  else if (p.payoutAddress) addr = { address: p.payoutAddress, tag: p.payoutTag };
  else throw bad('당첨금을 받을 지갑 주소를 입력하세요');
  const t = await transition(ctx, p.id, 'won', claimPatch(ctx, addr, 'user'));
  if (!t.ok) throw explain(t, '청구');
  await setPublic(ctx, p, 'claimed');
  await audit(ctx, { uid, role: 'user' }, '당첨금 청구', { payoutId: p.id, coin: p.coin, amount: p.amount, to: addr.address });
  return publicView(t.payout);
}

/** 로그인 계정을 잃어버린 경우: 응모권을 산 지갑의 서명으로 소유를 증명한다 (EVM 전용). */
async function claimBySignature(ctx, input) {
  const found = await payoutIdBySerial(ctx, input && input.serial);
  const p = found ? (await ctx.db.ref('cl/payouts/' + found.payoutId).get()).val() : null;
  if (!p) throw notFound('당첨 내역이 없습니다');
  if (p.coin === 'XRP') throw precond('XRP 당첨금은 서명 청구를 지원하지 않습니다 — 운영자에게 문의하세요');
  const dep = (await ctx.db.ref('cl/deposits/' + found.entry.depositId).get()).val();
  if (!dep || dep.chain !== 'evm' || String(dep.via || '').indexOf('manual') === 0) throw precond('이 응모권은 서명으로 소유를 증명할 수 없습니다 — 운영자에게 문의하세요');
  const addr = normPayoutAddress(ctx, p.coin, input.address);
  let signer; try { signer = verifyMessage(claimMessage(found.serial, addr.address), String(input.signature)).toLowerCase(); } catch (e) { throw bad('서명 형식이 올바르지 않습니다'); }
  if (signer !== dep.from) throw denied('응모권을 구매한 지갑의 서명이 아닙니다');
  const t = await transition(ctx, p.id, 'won', claimPatch(ctx, addr, 'signature'));
  if (!t.ok) throw explain(t, '청구');
  await setPublic(ctx, p, 'claimed');
  await audit(ctx, { uid: 'wallet:' + signer, role: 'user' }, '당첨금 청구(지갑 서명)', { payoutId: p.id, coin: p.coin, amount: p.amount, to: addr.address });
  return publicView(t.payout);
}

/* ───────────── 관리자 ───────────── */
async function registerClaim(ctx, actor, input) {
  requirePerm(actor, 'claim_intake');
  const id = safeKey(input && input.payoutId);
  const memo = String((input && input.memo) || '').trim();
  if (memo.length < 5) throw bad('본인 확인 근거를 5자 이상 메모로 남겨야 합니다');
  const p = (await ctx.db.ref('cl/payouts/' + id).get()).val();
  if (!p) throw notFound('당첨 내역이 없습니다');
  if (p.uid === actor.uid) throw denied('본인의 당첨 건은 직접 접수할 수 없습니다');
  const addr = normPayoutAddress(ctx, p.coin, input.address, input.tag);
  const t = await transition(ctx, id, 'won', claimPatch(ctx, addr, 'admin', { claimRegisteredBy: actor.uid, claimMemo: memo.slice(0, 300) }));
  if (!t.ok) throw explain(t, '청구 접수');
  await setPublic(ctx, p, 'claimed');
  await audit(ctx, actor, '청구 대리 접수', { payoutId: id, coin: p.coin, amount: p.amount, to: addr.address, memo });
  return t.payout;
}

async function approvePayout(ctx, actor, input) {
  requirePerm(actor, 'payout_approve');
  const id = safeKey(input && input.payoutId);
  const t = await transition(ctx, id, 'claimed', (cur) => {
    if (cur.channel !== 'manual') return 'vault';
    if (cur.claimRegisteredBy === actor.uid) return '본인이 접수한 청구는 승인할 수 없습니다 — 다른 관리자가 승인해야 합니다';
    if (cur.uid === actor.uid) return '본인의 당첨 건은 승인할 수 없습니다';
    return { status: 'approved', approvedBy: actor.uid, approvedByEmail: actor.email || '', approvedAt: ctx.now() };
  });
  if (!t.ok) throw (t.why && t.why.indexOf('본인') === 0) ? denied(t.why) : explain(t, '승인');
  await setPublic(ctx, t.payout, 'approved');
  await audit(ctx, actor, '지급 승인', { payoutId: id, coin: t.payout.coin, amount: t.payout.amount, to: t.payout.payoutAddress });
  return t.payout;
}

async function rejectClaim(ctx, actor, input) {
  requirePerm(actor, 'payout_approve');
  const id = safeKey(input && input.payoutId);
  const reason = String((input && input.reason) || '').trim();
  if (reason.length < 5) throw bad('반려 사유를 5자 이상 남겨야 합니다');
  const cur = (await ctx.db.ref('cl/payouts/' + id).get()).val();
  if (!cur) throw notFound('당첨 내역이 없습니다');
  if (cur.status !== 'claimed' && cur.status !== 'approved') throw precond('반려할 수 없는 상태입니다 (' + (FLOW[cur.status] || cur.status) + ')');
  const t = await transition(ctx, id, cur.status, () => ({ status: 'won', claimedAt: null, claimedVia: null, claimRegisteredBy: null, claimMemo: null,
    approvedBy: null, approvedByEmail: null, approvedAt: null, lastRejectReason: reason.slice(0, 300) }));
  if (!t.ok) throw explain(t, '반려');
  await setPublic(ctx, t.payout, 'won');
  await audit(ctx, actor, '청구 반려', { payoutId: id, from: cur.status, reason });
  return t.payout;
}

/** 체인에서 실제 송금을 찾아 사용 표시한다. 성공 시 {key}, 실패 시 AppError. */
async function verifyTransfer(ctx, p, txHashIn) {
  const db = ctx.db, cfg = ctx.cfg, tok = cfg.tokens[p.coin];
  const want = BigInt(toAtomic(p.amount, tok.decimals));
  const reserve = async (key) => (await db.ref('cl/payoutTx/' + key).transaction(c => c ? undefined : { payoutId: p.id, at: ctx.now() })).committed;
  if (tok.chain === 'evm') {
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(txHashIn))) throw bad('트랜잭션 해시 형식이 올바르지 않습니다 (0x + 64자)');
    const h = txHashIn.toLowerCase();
    /* Optimism 먼저, 없으면 World Chain(WLD 만) — 지급을 어느 체인으로 보냈든 확인한다 */
    const nets = [{ net: 'op', get: ctx.chain.evmGetReceipt, block: ctx.chain.evmBlockNumber, conf: cfg.evmConfirmations, token: tok.address, prefix: 'evm_', sources: [cfg.treasuryEvm, cfg.vaultAddress] }];
    if (p.coin === 'WLD' && cfg.worldChain && tok.wcAddress && typeof ctx.chain.wcGetReceipt === 'function')
      nets.push({ net: 'wc', get: ctx.chain.wcGetReceipt, block: ctx.chain.wcBlockNumber, conf: cfg.wcConfirmations || cfg.evmConfirmations, token: tok.wcAddress, prefix: 'wc_', sources: [cfg.treasuryEvm] });
    let rc = null, N = null;
    for (const n of nets) { const r = await n.get(h); if (r) { rc = r; N = n; break; } }
    if (!rc) throw precond('체인에서 트랜잭션을 찾을 수 없습니다 — 아직 처리 전일 수 있습니다');
    if (rc.status !== '0x1') throw precond('실패한 트랜잭션입니다');
    const latest = await N.block();
    if (latest - parseInt(rc.blockNumber, 16) < N.conf) throw precond('확인 수가 부족합니다 — 1~2분 뒤 다시 시도하세요');
    const sources = N.sources.filter(Boolean).map(s => s.toLowerCase());
    const hits = (rc.logs || []).filter(l => String(l.address).toLowerCase() === N.token && l.topics && l.topics.length === 3 &&
      String(l.topics[0]).toLowerCase() === TRANSFER_TOPIC && sources.indexOf(topicToAddr(l.topics[1])) >= 0 &&
      topicToAddr(l.topics[2]) === p.payoutAddress && BigInt(l.data) >= want);
    if (!hits.length) throw precond('이 트랜잭션에는 해당 지급이 없습니다 — 운영지갑에서 ' + p.payoutAddress + ' 로 ' + p.coin + ' ' + p.amount + '개 이상 전송이어야 합니다');
    // 정확히 같은 금액의 전송을 먼저, 그다음 초과분이 가장 작은 전송을 쓴다 (일괄 송금에서 큰 전송이 작은 지급에 소진되지 않게)
    hits.sort((a, b) => { const x = BigInt(a.data), y = BigInt(b.data); return x < y ? -1 : x > y ? 1 : 0; });
    for (const l of hits) { const key = N.prefix + h + '_' + parseInt(l.logIndex, 16); if (await reserve(key)) return { key, txHash: h, network: N.net }; }
    throw precond('이 트랜잭션은 이미 다른 지급 건의 증빙으로 사용되었습니다');
  }
  if (!/^[0-9a-fA-F]{64}$/.test(String(txHashIn))) throw bad('XRP 트랜잭션 해시 형식이 올바르지 않습니다 (64자)');
  const h = String(txHashIn).toUpperCase();
  let t; try { t = await ctx.chain.xrpTx(h); } catch (e) { throw precond('XRP 원장에서 트랜잭션을 찾을 수 없습니다'); }
  const meta = t.meta || t.metaData || {}, tx = t.tx_json || t;
  if (t.validated !== true) throw precond('아직 검증되지 않은 트랜잭션입니다 — 잠시 뒤 다시 시도하세요');
  if (tx.TransactionType !== 'Payment' || meta.TransactionResult !== 'tesSUCCESS') throw precond('성공한 결제 트랜잭션이 아닙니다');
  if (tx.Account !== cfg.treasuryXrp) throw precond('운영 지갑에서 보낸 트랜잭션이 아닙니다');
  if (tx.Destination !== p.payoutAddress) throw precond('받는 주소가 청구 주소와 다릅니다');
  if (p.payoutTag != null && tx.DestinationTag !== p.payoutTag) throw precond('데스티네이션 태그가 청구 내용과 다릅니다');
  const d = meta.delivered_amount;
  if (typeof d !== 'string' || !/^[0-9]+$/.test(d) || BigInt(d) < want) throw precond('실제 전달된 XRP가 지급액보다 적습니다');
  const key = 'xrp_' + h;
  if (!(await reserve(key))) throw precond('이 트랜잭션은 이미 다른 지급 건의 증빙으로 사용되었습니다');
  return { key, txHash: h };
}

async function finalizePayout(ctx, actor, input) {
  requirePerm(actor, 'payout_final');
  const id = safeKey(input && input.payoutId);
  const p = (await ctx.db.ref('cl/payouts/' + id).get()).val();
  if (!p) throw notFound('당첨 내역이 없습니다');
  if (p.status !== 'approved') throw precond('승인된 건만 지급 확정할 수 있습니다 (' + (FLOW[p.status] || p.status) + ')');
  if (ctx.cfg.requireDistinctApprover && p.approvedBy === actor.uid) throw denied('승인한 사람은 같은 건을 확정할 수 없습니다 — 2인 규칙');
  if (p.uid === actor.uid) throw denied('본인의 당첨 건은 확정할 수 없습니다');
  const v = await verifyTransfer(ctx, p, input.txHash);
  const t = await transition(ctx, id, 'approved', () => ({ status: 'paid', paidAt: ctx.now(), paidBy: actor.uid, txHash: v.txHash, txKey: v.key }));
  if (!t.ok) { await ctx.db.ref('cl/payoutTx/' + v.key).remove(); throw explain(t, '지급 확정'); }
  await setPublic(ctx, p, 'paid');
  await audit(ctx, actor, '지급 확정', { payoutId: id, coin: p.coin, amount: p.amount, to: p.payoutAddress, txHash: v.txHash });
  return t.payout;
}

/** 기한 경과분 만료 처리 (매일 실행). 정책이 carry면 다음 회차 재원으로 이월한다. */
async function expireClaims(ctx) {
  const db = ctx.db, now = ctx.now();
  const won = (await db.ref('cl/payouts').orderByChild('status').equalTo('won').get()).val() || {};
  const done = [];
  for (const id of Object.keys(won)) {
    if (!(won[id].deadline < now) || won[id].channel !== 'manual') continue;   // 금고 건의 만료는 온체인 Released 이벤트로만 기록
    const t = await transition(ctx, id, 'won', (cur) => (cur.deadline < now && cur.channel === 'manual') ? { status: 'expired', expiredAt: now } : 'not-due');
    if (!t.ok) continue;
    const up = {}; up['cl/payoutPublic/' + t.payout.serial + '/status'] = 'expired';
    const u = payoutUnits(t.payout);   // 장부는 최소단위 정수
    if (ctx.cfg.expiredPolicy === 'carry') up['cl/carryLedger/' + t.payout.coin + '/expire_' + id] = u;
    else up['cl/treasuryLedger/' + t.payout.coin + '/expire_' + id] = u;
    await db.ref().update(up);
    done.push({ id, coin: t.payout.coin, amount: t.payout.amount });
  }
  if (done.length) await audit(ctx, { uid: 'system', role: 'system' }, '기한 만료 처리', { count: done.length, policy: ctx.cfg.expiredPolicy, items: done.slice(0, 20) });
  return { expired: done.length, items: done };
}

/* ───────────── 조회 ───────────── */
function publicView(p) {
  return { id: p.id, round: p.round, coin: p.coin, rank: p.rank, amount: p.amount, status: p.status, statusLabel: FLOW[p.status] || p.status,
           deadline: p.deadline, serial: p.serial, payoutAddress: p.payoutAddress || null, txHash: p.txHash || null, channel: p.channel };
}
async function myPayouts(ctx, uid) {
  requireUser(uid);
  const ids = Object.keys((await ctx.db.ref('cl/userPayouts/' + uid).get()).val() || {});
  const out = [];
  for (const id of ids.sort()) { const p = (await ctx.db.ref('cl/payouts/' + id).get()).val(); if (p) out.push(publicView(p)); }
  return out;
}
async function listPayouts(ctx, actor, input) {
  requirePerm(actor, 'view');
  let all;
  if (input && input.round) all = (await ctx.db.ref('cl/payouts').orderByChild('round').equalTo(Number(input.round)).get()).val() || {};
  else if (input && input.status) all = (await ctx.db.ref('cl/payouts').orderByChild('status').equalTo(String(input.status)).get()).val() || {};
  else all = (await ctx.db.ref('cl/payouts').get()).val() || {};
  let list = Object.values(all);
  if (input && input.status) list = list.filter(p => p.status === input.status);
  return list.sort((a, b) => (b.round - a.round) || (a.rank - b.rank) || (a.id < b.id ? -1 : 1));
}
/** 시리얼로 당첨 여부 조회 — 로그인 불필요. 통지를 보내지 않으므로 이것이 유일한 확인 경로다. */
async function checkWin(ctx, input) {
  const serial = normSerial(input && input.serial);
  const found = await payoutIdBySerial(ctx, serial);
  if (!found) {
    const entryId = (await ctx.db.ref('cl/serials/' + serial).get()).val();
    return entryId ? { found: true, entered: false } : { found: false };
  }
  const draw = (await ctx.db.ref('cl/draws/' + found.entry.round + '/state').get()).val();
  const pub = (await ctx.db.ref('cl/payoutPublic/' + found.serial).get()).val();
  const base = { found: true, entered: true, round: found.entry.round, coin: found.entry.coin, nums: found.entry.nums, drawn: draw === 'settled' };
  if (!pub) return Object.assign(base, { won: false });
  return Object.assign(base, { won: true, rank: pub.rank, amount: pub.amount, status: pub.status, statusLabel: FLOW[pub.status] || pub.status,
    deadline: pub.deadline, daysLeft: Math.max(0, Math.ceil((pub.deadline - ctx.now()) / 86400000)) });
}
module.exports = { FLOW, claimMessage, claimPayout, claimBySignature, registerClaim, approvePayout, rejectClaim, finalizePayout, verifyTransfer,
  expireClaims, myPayouts, listPayouts, checkWin, publicView, payoutIdBySerial };
