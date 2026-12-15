'use strict';
/**
 * 결정 ② 소수점 지급 (2026-12-03 한진) 전용 시험.
 * WLD·XRP = 소수 4자리, USDT = 소수 2자리. 최소단위 미만은 이월. 정수 연산·보존 법칙 유지.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine');
const { toAtomic } = require('../src/util');

function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0;
  let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function pick6(r) { const s = new Set(); while (s.size < 6) s.add(1 + Math.floor(r() * 45)); return [...s]; }

const W = [3, 15, 22, 31, 38, 44], B = 7;

test('소수점 — 자릿수 정책과 단위', () => {
  assert.deepEqual(E.DEC, { WLD: 4, XRP: 4, USDT: 2 });
  assert.equal(E.unitOf('WLD'), 10000); assert.equal(E.unitOf('XRP'), 10000); assert.equal(E.unitOf('USDT'), 100);
  assert.throws(() => E.unitOf('DOGE'), /알 수 없는 코인/);
});

test('소수점 — 표시 변환 왕복 (fmtUnits ↔ parseUnits)', () => {
  const cases = [['WLD', 0, '0'], ['WLD', 1, '0.0001'], ['WLD', 5000, '0.5'], ['WLD', 154000, '15.4'], ['WLD', 123456789, '12345.6789'],
                 ['USDT', 1, '0.01'], ['USDT', 291, '2.91'], ['USDT', 200, '2'], ['XRP', 35000, '3.5']];
  for (const [c, u, s] of cases) { assert.equal(E.fmtUnits(u, c), s, c + ' ' + u); assert.equal(E.parseUnits(s, c), u, c + ' ' + s); }
  assert.equal(E.parseUnits('2.9100', 'USDT'), 291, '끝의 0은 허용');
  assert.equal(E.parseUnits(15, 'WLD'), 150000, '숫자 입력 허용');
  assert.throws(() => E.parseUnits('0.001', 'USDT'), /소수 2자리까지/);
  assert.throws(() => E.parseUnits('1e3', 'WLD'), /형식 오류/);
  assert.throws(() => E.parseUnits('-1', 'WLD'), /형식 오류/);
  assert.throws(() => E.fmtUnits(1.5, 'WLD'), /정수/);
});

test('소수점 — 체인 최소단위 변환은 정확한 정수 (부동소수 없음)', () => {
  assert.equal(toAtomic('15.4', 18), '15400000000000000000');
  assert.equal(toAtomic('0.0001', 18), '100000000000000');
  assert.equal(toAtomic('2.91', 6), '2910000');
  assert.equal(toAtomic('3.5', 6), '3500000');            // XRP drops
  assert.equal(toAtomic(15, 18), '15000000000000000000', '예전 정수 기록도 그대로');
  assert.equal(toAtomic('0.1', 18), '100000000000000000', '0.1 처럼 2진수로 안 떨어지는 값도 정확');
  assert.throws(() => toAtomic('0.0000001', 6), /자릿수/);
  assert.throws(() => toAtomic('abc', 6), /형식/);
});

test('소수점 — 응모 1장 회차에서도 1등은 0이 아니다 (결정 ②의 목적)', () => {
  for (const coin of E.COINS) {
    const r = E.settleRound({ round: 1, nums: W, bonus: B, tickets: [{ id: 'a', coin, nums: W }] });
    const w = r.winners.find(x => x.coin === coin);
    assert.equal(w.rank, 1);
    assert.equal(w.amount, coin === 'USDT' ? '0.35' : '0.35', coin + ': 재원 0.5 × 70% = 0.35');
    assert.ok(w.amountUnits > 0);
    E.assertConservation(r.byCoin[coin]);
  }
  // 예전 규칙(unit=1)이었다면 0개 — 차이를 기록으로 남긴다
  const old = E.settleCoin([{ id: 'a', nums: W }], W, B, 0);
  assert.equal(old.payPer[1], 0, '예전 1개 단위 규칙에서는 1등 0개였다');
});

test('소수점 — 코인별 정밀도가 다르게 적용된다 (USDT 는 0.01 미만 버림 → 이월)', () => {
  // 3장, 1등 1명: 재원 1.5 × 70% = 1.05 (두 정밀도 모두 정확히 표현됨)
  // 7장, 1등 3명: 재원 3.5 × 70% = 2.45 → 3명 분할 0.8166.. → WLD 0.8166, USDT 0.81
  const mk = (coin) => [0, 1, 2].map(i => ({ id: 'w' + i, coin, nums: W })).concat([3, 4, 5, 6].map(i => ({ id: 'l' + i, coin, nums: [1, 2, 4, 5, 6, 8] })));
  const w = E.settleRound({ round: 2, nums: W, bonus: B, tickets: mk('WLD') });
  const u = E.settleRound({ round: 2, nums: W, bonus: B, tickets: mk('USDT') });
  assert.equal(w.byCoin.WLD.payPer[1], 8166); assert.equal(w.winners[0].amount, '0.8166');
  assert.equal(u.byCoin.USDT.payPer[1], 81); assert.equal(u.winners[0].amount, '0.81');
  E.assertConservation(w.byCoin.WLD); E.assertConservation(u.byCoin.USDT);
  // 분할 잔여는 이월로 간다: WLD 24500 - 8166×3 = 2 (+2등·3등·준비금 몫)
  assert.equal(w.byCoin.WLD.carryOut, 35000 - 24500 + 2);
});

test('소수점 — 무작위 3000 회차 × 3코인: 보존 법칙 · 음수 없음 · 받은 것보다 많이 지급 없음', () => {
  let cases = 0, nonzeroSmall = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const r = rng(seed * 7919);
    const n = Math.floor(r() * (seed % 10 === 0 ? 2000 : 40));
    const tickets = [];
    for (let i = 0; i < n; i++) {
      const coin = E.COINS[Math.floor(r() * 3)];
      let nums = pick6(r); const roll = r();
      if (roll < 0.02) nums = W.slice();
      else if (roll < 0.05) nums = W.slice(0, 5).concat([B]);
      else if (roll < 0.25) nums = W.slice(0, 4).concat([1, 2]);
      tickets.push({ id: 't' + seed + '_' + i, coin, nums });
    }
    const carryIn = {}; E.COINS.forEach(c => { if (r() < 0.3) carryIn[c] = Math.floor(r() * 5e6); });
    const out = E.settleRound({ round: seed, nums: W, bonus: B, tickets, carryIn });
    for (const c of E.COINS) {
      const b = out.byCoin[c];
      E.assertConservation(b);
      assert.equal(b.units, b.entries * E.unitOf(c));
      assert.ok(b.paidTotal <= b.units + b.carryIn, 'seed ' + seed + ' ' + c);
      assert.ok(b.payPer[4] <= E.POLICY.rank4Fixed * E.unitOf(c));
      const ws = out.winners.filter(x => x.coin === c);
      assert.equal(ws.reduce((s, x) => s + x.amountUnits, 0), b.paidTotal, 'seed ' + seed + ' ' + c + ' 당첨 합계');
      ws.forEach(x => { assert.equal(E.parseUnits(x.amount, c), x.amountUnits); assert.ok(Number.isSafeInteger(x.amountUnits)); });
      if (b.entries > 0 && b.entries <= 3 && b.rankCount[1] > 0) { assert.ok(b.payPer[1] > 0); nonzeroSmall++; }
      cases++;
    }
  }
  console.log(`    ${cases}개 코인-회차 · 소액(≤3장) 1등 지급 > 0 확인 ${nonzeroSmall}건`);
  assert.ok(nonzeroSmall > 5, '소액 회차 1등 사례를 충분히 덮어야 한다');
});
