'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine');

// 결정적 PRNG (mulberry32) — 실패 시 시드로 재현 가능
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0;
  let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function pick6(r) { const s = new Set(); while (s.size < 6) s.add(1 + Math.floor(r() * 45)); return [...s]; }
// 독립적인 참조 구현 (엔진과 다른 방식으로 등수 계산)
function refRank(t, w, b) { const k = t.filter(x => w.includes(x)).length;
  return k === 6 ? 1 : k === 5 ? (t.includes(b) ? 2 : 3) : k === 4 ? 4 : 0; }

test('등수 판정 — 경계 사례', () => {
  const W = [3, 15, 22, 31, 38, 44], B = 7;
  assert.equal(E.rankOf([3, 15, 22, 31, 38, 44], W, B), 1);
  assert.equal(E.rankOf([44, 38, 31, 22, 15, 3], W, B), 1, '순서 무관');
  assert.equal(E.rankOf([3, 15, 22, 31, 38, 7], W, B), 2);
  assert.equal(E.rankOf([3, 15, 22, 31, 38, 45], W, B), 3);
  assert.equal(E.rankOf([3, 15, 22, 31, 7, 45], W, B), 4, '4개+보너스도 4등');
  assert.equal(E.rankOf([3, 15, 22, 1, 2, 7], W, B), 0, '3개+보너스는 미당첨(5등 없음)');
  assert.equal(E.rankOf([], W, B), 0);
  assert.equal(E.rankOf(null, W, B), 0);
});

test('당첨번호 검증', () => {
  assert.deepEqual(E.validateDraw([44, 3, 15, 22, 31, 38], 7).nums, [3, 15, 22, 31, 38, 44]);
  assert.throws(() => E.validateDraw([3, 3, 22, 31, 38, 44], 7), /중복/);
  assert.throws(() => E.validateDraw([3, 15, 22, 31, 38, 44], 44), /중복/);
  assert.throws(() => E.validateDraw([0, 15, 22, 31, 38, 44], 7), /1~45/);
  assert.throws(() => E.validateDraw([3, 15, 22, 31, 38, 46], 7), /1~45/);
  assert.throws(() => E.validateDraw([3, 15, 22, 31, 38], 7), /6개/);
  assert.throws(() => E.validateDraw([3, 15, 22, 31, 38, 4.5], 7), /정수/);
  assert.throws(() => E.validateDraw([3, 15, 22, 31, 38, '44'], 7), /정수/, '문자열 거부');
  assert.throws(() => E.validateDraw([3, 15, 22, 31, 38, 44], 0), /보너스/);
});

test('오늘 아침 클라이언트 엔진이 틀렸던 사례 — 소규모 풀의 4등', () => {
  // 응모 4장, 그중 1장이 4등. 재원 2 · 1등 배분 1 · 준비금 1 → 4등 2개 지급 시 1개 부족
  const W = [1, 2, 3, 4, 5, 6], B = 7;
  const tickets = [
    { id: 'a', nums: [1, 2, 3, 4, 40, 41] },      // 4등
    { id: 'b', nums: [10, 11, 12, 13, 14, 15] },
    { id: 'c', nums: [20, 21, 22, 23, 24, 25] },
    { id: 'd', nums: [30, 31, 32, 33, 34, 35] }
  ];
  const r = E.settleCoin(tickets, W, B, 0);
  assert.equal(r.payPer[4], 2, '4등 정액 2개는 지켜진다');
  assert.equal(r.subsidy, 1, '부족분 1개는 운영분에서 보전되고 명시된다');
  assert.equal(r.operatingNet, 1);
  assert.equal(r.carryOut, 1, '1등 배분 1개는 당첨자 없어 이월');
  E.assertConservation(r);
  assert.equal(r.entries + r.carryIn, r.paidTotal + r.carryOut + r.operatingNet);
});

test('극단 — 전원 4등이면 정액을 낮춰서라도 받은 것 이상은 나가지 않는다', () => {
  const W = [1, 2, 3, 4, 5, 6], B = 7;
  const tickets = Array.from({ length: 10 }, (_, i) => ({ id: 't' + i, nums: [1, 2, 3, 4, 40, 41] }));
  const r = E.settleCoin(tickets, W, B, 0);
  assert.equal(r.payPer[4], 1, '10장 수입으로 20개는 못 준다 → 1개로 감액');
  assert.equal(r.rank4Reduced, true);
  assert.ok(r.paidTotal <= r.entries);
  E.assertConservation(r);
});

test('이월 유입이 풀에 합산된다', () => {
  const W = [1, 2, 3, 4, 5, 6], B = 7;
  const tickets = [{ id: 'w', nums: [1, 2, 3, 4, 5, 6] }].concat(
    Array.from({ length: 99 }, (_, i) => ({ id: 'x' + i, nums: [10, 11, 12, 13, 14, 15] })));
  const a = E.settleCoin(tickets, W, B, 0), b = E.settleCoin(tickets, W, B, 1000);
  assert.equal(a.pool, 50); assert.equal(b.pool, 1050);
  assert.equal(a.payPer[1], 35); assert.equal(b.payPer[1], 735);
  E.assertConservation(a); E.assertConservation(b);
});

test('빈 풀 — 이월은 그대로 넘어간다', () => {
  const r = E.settleCoin([], [1, 2, 3, 4, 5, 6], 7, 37);
  assert.equal(r.paidTotal, 0); assert.equal(r.carryOut, 37); E.assertConservation(r);
});

test('속성 테스트 — 무작위 풀 3,000개에서 보존 법칙·참조 구현 일치', () => {
  let cases = 0, withWinners = 0, withSubsidy = 0, reduced = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const r = rng(seed);
    const W = pick6(r).sort((a, b) => a - b);
    let B; do { B = 1 + Math.floor(r() * 45); } while (W.includes(B));
    const n = Math.floor(r() * (seed % 10 === 0 ? 3000 : 120));
    const carryIn = r() < 0.3 ? Math.floor(r() * 500) : 0;
    const tickets = [];
    for (let i = 0; i < n; i++) {
      let nums = pick6(r);
      const roll = r();                       // 당첨자를 인위적으로 섞어 넣는다
      if (roll < 0.01) nums = W.slice();
      else if (roll < 0.03) nums = W.slice(0, 5).concat([B]);
      else if (roll < 0.06) { let x; do { x = 1 + Math.floor(r() * 45); } while (W.includes(x) || x === B); nums = W.slice(0, 5).concat([x]); }
      else if (roll < 0.20) { const o = []; while (o.length < 2) { const x = 1 + Math.floor(r() * 45); if (!W.includes(x) && !o.includes(x)) o.push(x); } nums = W.slice(0, 4).concat(o); }
      tickets.push({ id: 's' + seed + '_' + i, nums });
    }
    const out = E.settleCoin(tickets, W, B, carryIn);
    E.assertConservation(out);
    assert.ok(out.paidTotal <= out.entries + out.carryIn, 'seed ' + seed + ': 받은 것보다 많이 지급');
    assert.ok(out.payPer[4] <= E.POLICY.rank4Fixed);
    // 참조 구현과 등수별 인원 일치
    const ref = { 1: 0, 2: 0, 3: 0, 4: 0 };
    tickets.forEach(t => { const k = refRank(t.nums, W, B); if (k) ref[k]++; });
    assert.deepEqual(out.rankCount, ref, 'seed ' + seed);
    // 당첨자 목록 합계 = paid 합계, 같은 등수는 같은 금액
    const sum = out.winners.reduce((s, w) => s + w.amount, 0);
    assert.equal(sum, out.paidTotal, 'seed ' + seed);
    out.winners.forEach(w => assert.equal(w.amount, out.payPer[w.rank]));
    // 결정성
    assert.deepEqual(E.settleCoin(tickets, W, B, carryIn), out);
    cases++; if (out.winners.length) withWinners++; if (out.subsidy) withSubsidy++; if (out.rank4Reduced) reduced++;
  }
  console.log(`    ${cases}개 풀 · 당첨 포함 ${withWinners} · 운영분 보전 발생 ${withSubsidy} · 4등 감액 ${reduced}`);
  assert.ok(withWinners > 1000 && withSubsidy > 10, '테스트가 흥미로운 사례를 충분히 덮어야 한다');
});

test('회차 전체 — 코인별 독립, 미지 코인 거부', () => {
  const W = [3, 15, 22, 31, 38, 44], B = 7;
  const mk = (id, coin, nums) => ({ id, coin, nums });
  const tickets = [mk('1', 'WLD', W), mk('2', 'XRP', W), mk('3', 'USDT', [3, 15, 22, 31, 1, 2])];
  for (let i = 0; i < 40; i++) tickets.push(mk('w' + i, 'WLD', [1, 2, 4, 5, 6, 8]));
  const r = E.settleRound({ round: 1253, nums: [44, 38, 31, 22, 15, 3], bonus: B, tickets, carryIn: { XRP: 1000000 } });   // 이월은 최소단위 (XRP 100개)
  assert.equal(r.byCoin.WLD.entries, 41); assert.equal(r.byCoin.XRP.entries, 1); assert.equal(r.byCoin.USDT.entries, 1);
  assert.equal(r.byCoin.XRP.pool, 5000 + 1000000, 'XRP 이월만 XRP 풀에 들어간다 (재원 0.5 + 이월 100)');
  assert.equal(r.byCoin.WLD.pool, 205000, 'WLD 41장 → 재원 20.5개');
  assert.equal(r.winners.length, 3);
  assert.deepEqual(r.nums, [3, 15, 22, 31, 38, 44]);
  E.COINS.forEach(c => E.assertConservation(r.byCoin[c]));
  assert.throws(() => E.settleRound({ round: 1, nums: W, bonus: B, tickets: [mk('z', 'DOGE', W)] }), /알 수 없는 코인/);
});
