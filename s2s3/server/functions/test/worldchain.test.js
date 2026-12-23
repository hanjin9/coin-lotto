'use strict';
/**
 * World Chain(체인 480) WLD 추가 수신 시험 — 2026-12-23 한진 결정 C
 *  · World Chain 의 WLD 입금 → 응모권 발급 (Optimism 과 같은 규칙, 따로 집계)
 *  · World Chain 에서는 WLD 만 (USDT·가짜 토큰·다른 받는 주소는 무시)
 *  · 같은 해시가 두 체인에 있어도 겹치지 않음
 *  · 지급 확인: Optimism 에 없으면 World Chain 에서 찾음 (WLD 만)
 *  · 스마트 지갑(World App·Safe) 등록: EIP-1271 서명 확인
 *  · 기존 Optimism 동작은 그대로 (기존 62건이 별도로 확인)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, hashMessage, AbiCoder } = require('ethers');
const { makeCtx, evmLog, registerSigned, hash64, TREASURY_EVM } = require('./helpers');
const { TRANSFER_TOPIC, pad32 } = require('../src/chain');
const D = require('../src/deposits');
const P = require('../src/payouts');

const WC_WLD = '0x2cfc85d8e48f8eab294be644d9e25c3030863003';

/* 가짜 World Chain — helpers 의 가짜 Optimism 과 같은 모양 */
function addWc(ctx, opt = {}) {
  const c = ctx.chain;
  c.wcLatest = 5000000; c.wcLogs = []; c.wcReceipts = {}; c.wcContracts = opt.contracts || {};
  c.wcBlockNumber = async () => c.wcLatest;
  c.wcGetLogs = async (q) => c.wcLogs.filter(l => { const bn = parseInt(l.blockNumber, 16);
    return bn >= q.fromBlock && bn <= q.toBlock && q.address.includes(l.address.toLowerCase()) && l.topics[0] === q.topics[0] && l.topics[2] === q.topics[2]; });
  c.wcGetReceipt = async (h) => c.wcReceipts[h.toLowerCase()] || null;
  c.wcCall = async (to, data) => { const f = c.wcContracts[to.toLowerCase()]; if (!f) throw new Error('not a contract'); return f(data); };
  return c;
}
let n = 0;
function wcLog(ctx, o) {
  const atomic = BigInt(Math.round((o.units || 0) * 1e6)) * 10n ** 12n;
  const log = { address: o.tokenAddress || WC_WLD, topics: [TRANSFER_TOPIC, pad32(o.from), pad32(o.to || TREASURY_EVM)], data: '0x' + atomic.toString(16),
    blockNumber: '0x' + (o.block || ctx.chain.wcLatest - 100).toString(16), transactionHash: o.txHash || hash64(++n + 0x77c000), logIndex: '0x' + (o.logIndex || 0).toString(16) };
  ctx.chain.wcLogs.push(log); return log;
}
const dep = (ctx, id) => ctx.db._get(['cl', 'deposits', id]);

test('World Chain — WLD 입금이 응모권으로 발급되고 체인 표시가 남는다', async () => {
  const ctx = makeCtx(); addWc(ctx);
  const w = await registerSigned(ctx, D, 'u1');
  const log = wcLog(ctx, { from: w.address, units: 3 });
  const r = await D.scanWc(ctx);
  assert.equal(r.found, 1); assert.equal(r.credited, 1);
  const d = dep(ctx, 'wc_' + log.transactionHash + '_0');
  assert.equal(d.status, 'credited'); assert.equal(d.coin, 'WLD'); assert.equal(d.network, 'wc'); assert.equal(d.tickets, 3);
  assert.equal((await D.scanWc(ctx)).found, 0, '두 번 세지 않는다');
  assert.ok(ctx.db._get(['cl', 'state', 'wc', 'lastBlock']) > 0);
  assert.equal(ctx.db._get(['cl', 'state', 'evm', 'lastBlock']), null, 'Optimism 진행 상태와 따로 관리');
});

test('World Chain — WLD 외 토큰·다른 받는 주소·확인 수 부족은 인정하지 않는다', async () => {
  const ctx = makeCtx(); addWc(ctx);
  const w = await registerSigned(ctx, D, 'u1');
  wcLog(ctx, { from: w.address, units: 5, tokenAddress: ctx.cfg.tokens.USDT.address });   // USDT(Optimism 주소)를 World Chain 에서
  wcLog(ctx, { from: w.address, units: 5, tokenAddress: ctx.cfg.tokens.WLD.address });    // Optimism WLD 주소를 World Chain 에서 (가짜)
  wcLog(ctx, { from: w.address, units: 5, to: '0x3333333333333333333333333333333333333333' });   // 우리 수신 지갑이 아닌 곳
  const late = wcLog(ctx, { from: w.address, units: 2, block: ctx.chain.wcLatest - 5 });   // 확인 30 미만
  assert.equal((await D.scanWc(ctx)).found, 0);
  ctx.chain.wcLatest += 40;
  assert.equal((await D.scanWc(ctx)).credited, 1, '확인 수가 차면 그때 발급');
  assert.equal(dep(ctx, 'wc_' + late.transactionHash + '_0').tickets, 2);
});

test('World Chain — 같은 해시가 Optimism 에도 있어도 겹치지 않고, 미등록 입금은 등록 뒤 발급', async () => {
  const ctx = makeCtx(); addWc(ctx);
  const w = Wallet.createRandom();
  const h = hash64(0xabcdef);
  evmLog(ctx, { coin: 'WLD', from: w.address, units: 1, txHash: h });
  wcLog(ctx, { from: w.address, units: 4, txHash: h });
  await D.scanEvm(ctx); await D.scanWc(ctx);
  assert.equal(dep(ctx, 'evm_' + h + '_0').status, 'unmatched'); assert.equal(dep(ctx, 'wc_' + h + '_0').status, 'unmatched');
  await registerSigned(ctx, D, 'u2', w);
  assert.equal(dep(ctx, 'evm_' + h + '_0').status, 'credited'); assert.equal(dep(ctx, 'wc_' + h + '_0').status, 'credited');
  assert.equal(dep(ctx, 'wc_' + h + '_0').tickets + dep(ctx, 'evm_' + h + '_0').tickets, 5);
});

test('World Chain — 꺼져 있거나 접속 주소가 없으면 건너뛴다', async () => {
  const off = makeCtx({ worldChain: false }); addWc(off);
  assert.match((await D.scanWc(off)).skipped, /꺼짐/);
  const noRpc = makeCtx();
  assert.match((await D.scanWc(noRpc)).skipped, /접속 주소 없음/);
});

function receipt(token, from, to, atomic, block) {
  return { status: '0x1', blockNumber: '0x' + block.toString(16),
    logs: [{ address: token, topics: [TRANSFER_TOPIC, pad32(from), pad32(to)], data: '0x' + atomic.toString(16), logIndex: '0x0' }] };
}
test('지급 확인 — World Chain 으로 보낸 WLD 지급도 확정, USDT 는 World Chain 불인정, 증빙 중복 불가', async () => {
  const ctx = makeCtx(); addWc(ctx);
  const winner = Wallet.createRandom().address.toLowerCase();
  const p = { id: 'pay1', coin: 'WLD', amount: '15.4', payoutAddress: winner };
  const h = hash64(0x5150);
  ctx.chain.wcReceipts[h] = receipt(WC_WLD, TREASURY_EVM, winner, 154n * 10n ** 17n, ctx.chain.wcLatest - 100);
  const v = await P.verifyTransfer(ctx, p, h);
  assert.equal(v.network, 'wc'); assert.equal(v.key, 'wc_' + h + '_0');
  await assert.rejects(P.verifyTransfer(ctx, Object.assign({}, p, { id: 'pay2' }), h), /이미 다른 지급/);
  const h2 = hash64(0x5151);
  ctx.chain.wcReceipts[h2] = receipt(WC_WLD, TREASURY_EVM, winner, 154n * 10n ** 17n - 1n, ctx.chain.wcLatest - 100);
  await assert.rejects(P.verifyTransfer(ctx, Object.assign({}, p, { id: 'pay3' }), h2), /해당 지급이 없습니다/, '금액이 1 wei 라도 모자라면 거부');
  const h3 = hash64(0x5152);
  ctx.chain.wcReceipts[h3] = receipt(WC_WLD, '0x2222222222222222222222222222222222222222', winner, 154n * 10n ** 17n, ctx.chain.wcLatest - 100);
  await assert.rejects(P.verifyTransfer(ctx, Object.assign({}, p, { id: 'pay4' }), h3), /해당 지급이 없습니다/, '운영지갑이 아닌 곳에서 보낸 것은 거부');
  const h4 = hash64(0x5153);
  ctx.chain.wcReceipts[h4] = receipt(ctx.cfg.tokens.USDT.address, TREASURY_EVM, winner, 2910000n, ctx.chain.wcLatest - 100);
  await assert.rejects(P.verifyTransfer(ctx, { id: 'pay5', coin: 'USDT', amount: '2.91', payoutAddress: winner }, h4), /찾을 수 없습니다/, 'USDT 는 Optimism 에서만 찾는다');
  const h5 = hash64(0x5154);
  ctx.chain.wcReceipts[h5] = receipt(WC_WLD, TREASURY_EVM, winner, 154n * 10n ** 17n, ctx.chain.wcLatest - 3);
  await assert.rejects(P.verifyTransfer(ctx, Object.assign({}, p, { id: 'pay6' }), h5), /확인 수가 부족/);
});

test('스마트 지갑(World App·Safe) 등록 — EIP-1271 로 확인, 틀린 서명·일반 주소 위조는 거부', async () => {
  const smart = '0x' + 'ab'.repeat(20);
  const owner = Wallet.createRandom();
  const msg = D.walletMessage('u9', smart);
  const goodSig = await owner.signMessage(msg);       // 계약 지갑 안에서 쓰일 서명(형식만 맞으면 됨)
  const contracts = {};
  contracts[smart] = (data) => {
    const [digest, sig] = AbiCoder.defaultAbiCoder().decode(['bytes32', 'bytes'], '0x' + data.slice(10));
    return digest === hashMessage(msg) && sig === goodSig ? '0x1626ba7e' + '0'.repeat(56) : '0xffffffff' + '0'.repeat(56);
  };
  const ctx = makeCtx(); addWc(ctx, { contracts });
  const r = await D.registerWallet(ctx, 'u9', { address: smart, signature: goodSig });
  assert.equal(r.address, smart);
  assert.equal(ctx.db._get(['cl', 'wallets', 'evm', smart]).uid, 'u9');
  const bad = await Wallet.createRandom().signMessage(msg);
  await assert.rejects(D.registerWallet(ctx, 'u10', { address: '0x' + 'cd'.repeat(20), signature: bad }), /일치하지 않습니다/, '계약이 아닌 남의 주소는 거부');
  const ctx2 = makeCtx(); addWc(ctx2, { contracts });
  await assert.rejects(D.registerWallet(ctx2, 'u9', { address: smart, signature: bad }), /일치하지 않습니다/, '계약이 틀린 서명이라고 하면 거부');
  await assert.rejects(D.registerWallet(ctx2, 'u9', { address: smart, signature: '0x1234' }), /형식/);
});
