'use strict';
/**
 * 금고 연동 (S3) — 서버 정산 결과를 온체인 금고의 머클 청구로 연결한다.
 * ------------------------------------------------------------------
 * 대상: WLD·USDT 당첨 건 중 소유가 증명된 EVM 지급 주소가 있는 건. (XRP·주소 미등록 건은 수동 경로 유지)
 * 이중 지급 방지: 금고로 넘긴 건은 channel이 'manual'이 아니게 되어 수동 청구·승인·확정이 전부 막힌다.
 * 상태의 원천: 금고 건의 지급완료·만료는 온체인 이벤트(Claimed·Released)로만 기록한다.
 */
const E = require('./engine');
const { StandardMerkleTree } = require('@openzeppelin/merkle-tree');
const { Interface, id: keccakId } = require('ethers');
const { normEvm, toAtomic, safeKey } = require('./util');
const { topicToAddr } = require('./chain');
const { bad, precond, notFound } = require('./errors');
const { requirePerm, requireUser } = require('./perm');
const { audit } = require('./audit');

const LEAF_TYPES = ['uint256', 'address', 'uint256', 'address', 'uint256'];
const VAULT_ABI = [
  'function commits(uint32) view returns (bytes32 root, uint64 count, uint64 at)',
  'function drawOf(uint32) view returns (uint8[6] nums, uint8 bonus, uint64 finalizedAt)',
  'function payouts(uint32,address) view returns (bytes32 root, uint256 total, uint256 claimed, uint64 activeAt, uint64 deadline, uint64 pausedSnapshot, bool released)',
  'function reserved(address) view returns (uint256)',
  'function unreserved(address) view returns (uint256)',
  'function isClaimed(uint32,address,uint256) view returns (bool)',
  'function commitEntries(uint32 round, bytes32 root, uint64 count)',
  'function finalizeDraw(uint32 round, uint8[6] nums, uint8 bonus)',
  'function publishRoot(uint32 round, address token, bytes32 root, uint256 total, uint64 deadline)',
  'function cancelRoot(uint32 round, address token)',
  'function claim(uint32 round, address token, uint256 index, address account, uint256 amount, bytes32[] proof)',
  'function releaseExpired(uint32 round, address token)',
  'event Claimed(uint32 indexed round, address indexed token, uint256 index, address indexed account, uint256 amount)',
  'event Released(uint32 indexed round, address indexed token, uint256 amount)'
];
const IFACE = new Interface(VAULT_ABI);
const TOPIC_CLAIMED = keccakId('Claimed(uint32,address,uint256,address,uint256)');
const TOPIC_RELEASED = keccakId('Released(uint32,address,uint256)');

/** 지급 머클트리 — 순수 함수. items는 payoutId 오름차순으로 정렬되어 index가 결정적이다. */
function buildPayoutTree(round, token, items) {
  if (!items.length) throw new Error('금고로 넘길 당첨 건이 없습니다');
  const sorted = items.slice().sort((a, b) => (a.payoutId < b.payoutId ? -1 : a.payoutId > b.payoutId ? 1 : 0));
  const values = sorted.map((it, i) => [String(round), token.toLowerCase(), String(i), it.account.toLowerCase(), String(it.amountAtomic)]);
  const tree = StandardMerkleTree.of(values, LEAF_TYPES);
  let total = 0n; const leaves = [];
  for (const [i, v] of tree.entries()) {
    const index = Number(v[2]);
    leaves[index] = { index, payoutId: sorted[index].payoutId, account: v[3], amountAtomic: v[4], proof: tree.getProof(i) };
    total += BigInt(v[4]);
  }
  return { root: tree.root, total: total.toString(), count: leaves.length, leaves };
}

/** 체인 조회기 — index.js가 실제 RPC로, 테스트가 가짜/하드햇 노드로 주입한다. */
function makeVaultReader(chain, vaultAddress) {
  const call = async (fn, args) => IFACE.decodeFunctionResult(fn, await chain.evmCall(vaultAddress, IFACE.encodeFunctionData(fn, args)));
  // 반환값은 반드시 위치로 읽는다 — 필드명 'at'은 배열 내장 메서드 at()과 충돌한다
  return {
    commitOf: async (round) => { const r = await call('commits', [round]); return { root: r[0], count: Number(r[1]), at: Number(r[2]) }; },
    drawOf: async (round) => { const r = await call('drawOf', [round]); return { nums: Array.from(r[0]).map(Number), bonus: Number(r[1]), finalizedAt: Number(r[2]) }; },
    payoutOf: async (round, token) => { const r = await call('payouts', [round, token]); return { root: r[0], total: r[1].toString(), claimed: r[2].toString(), activeAt: Number(r[3]), deadline: Number(r[4]), released: r[6] }; },
    unreservedOf: async (token) => (await call('unreserved', [token]))[0].toString()
  };
}
const ZERO32 = '0x' + '0'.repeat(64);
function needVault(ctx) { if (!ctx.cfg.vaultAddress || !ctx.vaultReader) throw precond('금고 컨트랙트가 설정되지 않았습니다'); }
function evmCoin(ctx, coin) { const t = ctx.cfg.tokens[coin]; if (!t || t.chain !== 'evm') throw bad('금고는 WLD·USDT만 지원합니다'); return t; }

/** 정산된 회차의 당첨 건을 금고 청구용 머클트리로 묶는다. 다시 실행해도 같은 결과를 돌려준다. */
async function prepareVaultRound(ctx, actor, input) {
  requirePerm(actor, 'settle'); needVault(ctx);
  const round = Number(input && input.round), coin = input && input.coin, tok = evmCoin(ctx, coin), db = ctx.db;
  const have = (await db.ref('cl/vault/' + round + '/' + coin).get()).val();
  if (have && have.root) return Object.assign({ already: true }, summary(have));
  const draw = (await db.ref('cl/draws/' + round).get()).val();
  if (!draw || draw.state !== 'settled') throw precond('정산이 끝난 회차만 금고로 넘길 수 있습니다');
  const oc = await ctx.vaultReader.commitOf(round);
  if (!oc.at) throw precond('이 회차는 추첨 전에 온체인 응모 확정이 되지 않아 금고를 쓸 수 없습니다 — 수동 지급으로 진행하세요');
  if (oc.root.toLowerCase() !== String(draw.commit.root).toLowerCase() || oc.count !== draw.commit.count) throw precond('온체인 응모 확정값이 서버 기록과 다릅니다 — 금고 사용을 중단하고 원인을 확인하세요');

  const all = (await db.ref('cl/payouts').orderByChild('round').equalTo(round).get()).val() || {};
  const now = ctx.now();
  for (const id of Object.keys(all)) {                         // 1단계: 대상 건을 금고 경로로 잠근다
    const p = all[id];
    if (p.coin !== coin || p.status !== 'won' || p.channel !== 'manual' || !p.payoutAddress) continue;
    try { normEvm(p.payoutAddress); } catch (e) { continue; }
    await db.ref('cl/payouts/' + id).transaction(cur => (cur && cur.status === 'won' && cur.channel === 'manual') ? Object.assign({}, cur, { channel: 'vault-pending' }) : undefined);
  }
  const fresh = (await db.ref('cl/payouts').orderByChild('round').equalTo(round).get()).val() || {};
  const picked = Object.values(fresh).filter(p => p.coin === coin && p.channel === 'vault-pending' && p.status === 'won');
  if (!picked.length) return { round, coin, count: 0 };
  const tree = buildPayoutTree(round, tok.address, picked.map(p => ({ payoutId: p.id, account: p.payoutAddress, amountAtomic: toAtomic(p.amount, tok.decimals) })));
  const deadlineSec = Math.floor(picked[0].deadline / 1000);
  if (deadlineSec < Math.floor(now / 1000) + 31 * 86400 + 13 * 3600) {
    for (const p of picked) await db.ref('cl/payouts/' + p.id + '/channel').set('manual');
    throw precond('청구 기한이 금고 최소 요건(이의기간 12시간 + 청구 30일)보다 짧습니다 — 이 회차는 수동 지급으로 진행하세요');
  }
  const up = {}, byIndex = {};
  tree.leaves.forEach(l => {
    byIndex[l.index] = l.payoutId;
    up['cl/payouts/' + l.payoutId + '/channel'] = 'vault';
    up['cl/payouts/' + l.payoutId + '/vault'] = { index: l.index, amountAtomic: l.amountAtomic, proof: l.proof };
  });
  const rec = { round, coin, token: tok.address, root: tree.root, total: tree.total, count: tree.count, deadlineSec, preparedAt: now, preparedBy: actor.uid, byIndex };
  up['cl/vault/' + round + '/' + coin] = rec;
  await db.ref().update(up);
  await audit(ctx, actor, '금고 루트 준비', { round, coin, root: tree.root, total: tree.total, count: tree.count });
  return summary(rec);
}
function summary(v) { return { round: v.round, coin: v.coin, token: v.token, root: v.root, total: v.total, count: v.count, deadlineSec: v.deadlineSec }; }

/** 온체인에 루트가 올라가지 않았을 때(또는 취소됐을 때) 수동 지급 경로로 되돌린다. */
async function revertVaultRound(ctx, actor, input) {
  requirePerm(actor, 'system'); needVault(ctx);
  const round = Number(input && input.round), coin = input && input.coin, tok = evmCoin(ctx, coin), db = ctx.db;
  const reason = String((input && input.reason) || '').trim();
  if (reason.length < 5) throw bad('되돌리는 사유를 5자 이상 남겨야 합니다');
  const v = (await db.ref('cl/vault/' + round + '/' + coin).get()).val();
  if (!v) throw notFound('준비된 금고 루트가 없습니다');
  const on = await ctx.vaultReader.payoutOf(round, tok.address);
  if (on.root !== ZERO32) throw precond('온체인에 루트가 이미 올라가 있습니다 — 되돌릴 수 없습니다 (이의기간 내라면 먼저 cancelRoot)');
  const up = {};
  for (const id of Object.values(v.byIndex || {})) {
    const p = (await db.ref('cl/payouts/' + id).get()).val();
    if (p && p.status === 'won') { up['cl/payouts/' + id + '/channel'] = 'manual'; up['cl/payouts/' + id + '/vault'] = null; }
  }
  up['cl/vault/' + round + '/' + coin] = null;
  await db.ref().update(up);
  await audit(ctx, actor, '금고 루트 되돌림', { round, coin, reason });
  return { round, coin, reverted: Object.keys(v.byIndex || {}).length };
}

/** 관리자 화면용: 서버 준비값과 온체인 상태를 나란히 보여준다. */
async function vaultStatus(ctx, actor, input) {
  requirePerm(actor, 'view'); needVault(ctx);
  const round = Number(input && input.round), out = { round, vault: ctx.cfg.vaultAddress, coins: {} };
  out.onchainCommit = await ctx.vaultReader.commitOf(round);
  out.onchainDraw = await ctx.vaultReader.drawOf(round);
  for (const coin of ['WLD', 'USDT']) {
    const tok = ctx.cfg.tokens[coin];
    const prepared = (await ctx.db.ref('cl/vault/' + round + '/' + coin).get()).val();
    const on = await ctx.vaultReader.payoutOf(round, tok.address);
    const free = await ctx.vaultReader.unreservedOf(tok.address);
    const need = prepared && on.root === ZERO32 ? (BigInt(prepared.total) > BigInt(free) ? (BigInt(prepared.total) - BigInt(free)).toString() : '0') : '0';
    out.coins[coin] = { prepared: prepared ? summary(prepared) : null, onchain: on, unreserved: free, fundingShortfall: need,
      published: on.root !== ZERO32, rootMatches: !!prepared && on.root.toLowerCase() === prepared.root.toLowerCase() };
  }
  return out;
}

/** 당첨자용: 금고에서 직접 수령할 때 필요한 값 전부. */
async function myVaultProof(ctx, uid, input) {
  requireUser(uid);
  const p = (await ctx.db.ref('cl/payouts/' + safeKey(input && input.payoutId)).get()).val();
  if (!p || p.uid !== uid) throw notFound('당첨 내역이 없습니다');
  if (p.channel !== 'vault' || !p.vault) throw precond('이 당첨금은 금고 수령 대상이 아닙니다');
  return { vault: ctx.cfg.vaultAddress, round: p.round, token: ctx.cfg.tokens[p.coin].address, index: p.vault.index, account: p.payoutAddress, amount: p.vault.amountAtomic, proof: p.vault.proof || [] };
}

/** 금고 이벤트 동기화 — Claimed는 지급완료, Released는 미청구분 만료로 기록한다. */
async function syncVault(ctx) {
  if (!ctx.cfg.vaultAddress) return { skipped: 'vaultAddress 미설정' };
  const { db, cfg, chain } = ctx;
  const latest = await chain.evmBlockNumber(), safe = latest - cfg.evmConfirmations;
  const last = (await db.ref('cl/state/vault/lastBlock').get()).val();
  let from = last ? last + 1 : Math.max(1, safe - cfg.evmInitialLookback);
  const out = { paid: 0, expired: 0, from, to: from - 1 };
  const coinOf = (addr) => ['WLD', 'USDT'].find(c => cfg.tokens[c].address === addr);
  for (let chunk = 0; chunk < 25 && from <= safe; chunk++) {
    const to = Math.min(safe, from + cfg.evmChunk - 1);
    const logs = await chain.evmGetLogs({ address: [cfg.vaultAddress.toLowerCase()], topics: [[TOPIC_CLAIMED, TOPIC_RELEASED]], fromBlock: from, toBlock: to });
    for (const log of logs || []) {
      if (String(log.address).toLowerCase() !== cfg.vaultAddress.toLowerCase() || log.removed) continue;
      const round = parseInt(log.topics[1], 16), coin = coinOf(topicToAddr(log.topics[2]));
      if (!coin) continue;
      const v = (await db.ref('cl/vault/' + round + '/' + coin).get()).val();
      if (!v) continue;
      if (log.topics[0] === TOPIC_CLAIMED) {
        const d = IFACE.decodeEventLog('Claimed', log.data, log.topics);
        const id = (v.byIndex || {})[Number(d.index)];
        if (!id) continue;
        const res = await db.ref('cl/payouts/' + id).transaction(cur => (cur && cur.channel === 'vault' && cur.status !== 'paid')
          ? Object.assign({}, cur, { status: 'paid', paidAt: ctx.now(), paidBy: 'vault', txHash: String(log.transactionHash).toLowerCase() }) : undefined);
        if (res.committed) {
          const p = res.snapshot.val(), up = {};
          up['cl/payoutPublic/' + p.serial + '/status'] = 'paid';
          up['cl/carryLedger/' + coin + '/expire_' + id] = null;       // 만료로 잡혔다가 연장 기한 안에 수령한 경우 이월 취소
          await db.ref().update(up); out.paid++;
        }
      } else {
        for (const id of Object.values(v.byIndex || {})) {
          const res = await db.ref('cl/payouts/' + id).transaction(cur => (cur && cur.channel === 'vault' && cur.status === 'won')
            ? Object.assign({}, cur, { status: 'expired', expiredAt: ctx.now() }) : undefined);
          if (!res.committed) continue;
          const p = res.snapshot.val(), up = {};
          up['cl/payoutPublic/' + p.serial + '/status'] = 'expired';
          up['cl/' + (cfg.expiredPolicy === 'carry' ? 'carryLedger' : 'treasuryLedger') + '/' + coin + '/expire_' + id] = (p.amountUnits != null ? p.amountUnits : E.parseUnits(p.amount, coin));   // 장부는 최소단위 정수
          await db.ref().update(up); out.expired++;
        }
      }
    }
    await db.ref('cl/state/vault/lastBlock').set(to);
    out.to = to; from = to + 1;
  }
  if (out.paid || out.expired) await audit(ctx, { uid: 'system', role: 'system' }, '금고 이벤트 반영', out);
  return out;
}

/** 응모 확정값을 온체인에 올린다 (커미터 키가 설정된 경우에만 자동). */
async function sendCommit(ctx, round) {
  if (!ctx.cfg.vaultAddress || !ctx.committerSigner) return { skipped: '커미터 미설정' };
  const c = (await ctx.db.ref('cl/draws/' + round + '/commit').get()).val();
  if (!c) throw precond('서버 응모 확정이 먼저 필요합니다');
  if (c.onchainTx) return { already: true, txHash: c.onchainTx };
  const tx = await ctx.committerSigner.sendTransaction({ to: ctx.cfg.vaultAddress, data: IFACE.encodeFunctionData('commitEntries', [round, c.root, c.count]) });
  await ctx.db.ref('cl/draws/' + round + '/commit/onchainTx').set(tx.hash);
  await audit(ctx, { uid: 'system', role: 'system' }, '온체인 응모 확정 전송', { round, root: c.root, count: c.count, txHash: tx.hash });
  return { txHash: tx.hash };
}
module.exports = { LEAF_TYPES, VAULT_ABI, IFACE, TOPIC_CLAIMED, TOPIC_RELEASED, buildPayoutTree, makeVaultReader,
  prepareVaultRound, revertVaultRound, vaultStatus, myVaultProof, syncVault, sendCommit };
