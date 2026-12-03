'use strict';
/**
 * COIN LOTTO 정산 엔진 — 순수 함수 (외부 의존성 없음)
 * ------------------------------------------------------------------
 * 서버(Cloud Functions) · 클라이언트(index.html) · 테스트가 동일한 코드를 공유한다.
 * 응모는 코인 1개 = 1장. 정산은 코인별 "지급 최소단위"(DEC) 정수로 계산한다 (2026-12-03 한진 결정 ② 소수점 지급).
 *   WLD·XRP = 소수 4자리(0.0001), USDT = 소수 2자리(0.01). 최소단위 미만 잔여는 전부 이월.
 *   → 응모가 적은 회차에도 1등이 0개가 되지 않는다(1장이라도 있으면 재원 0.5개).
 *   정수 계산을 유지하므로 부동소수 오차가 없고 보존 법칙도 그대로다.
 *   settleCoin 의 unit 기본값 1 = 예전 '코인 1개 단위' 동작(시험·호환용).
 *
 * 배당 정책 (코인별 완전 독립):
 *   재원(fund0)   = floor(확인 응모 n / 2)            … 응모의 50%
 *   풀(pool)      = fund0 + 이월 유입(carryIn)
 *   1·2·3등       = floor(pool × 70% / 20% / 7%) 을 당첨자 수로 균등 분할(버림)
 *   4등           = 1인 2개 정액. 충당 순서는 ① 재원의 잔여 3% 준비금
 *                   ② 운영분(n − fund0) 보전(subsidy) ③ 당회 미배정분.
 *                   셋을 다 써도 모자라는 극단적 경우에만 1인 지급액을 낮춘다.
 *   이월(carryOut)= 당첨자 없는 등수의 배분액 + 나눗셈 잔여 + 미사용 준비금
 *
 * 보존 법칙 (테스트로 강제):
 *   n + carryIn = 지급총액 + carryOut + 운영순액(operatingNet)
 *   즉 받은 코인보다 더 많이 나가는 일은 구조적으로 불가능하다.
 */

var COINS = ['WLD', 'XRP', 'USDT'];
var DEC = Object.freeze({ WLD: 4, XRP: 4, USDT: 2 });
function unitOf(coin) { var d = DEC[coin]; if (d == null) throw new Error('알 수 없는 코인: ' + coin); return Math.pow(10, d); }
/** 최소단위 정수 → 코인 문자열 ("0.525", "12", "0.01"). 끝의 0은 지운다. */
function fmtUnits(units, coin) {
  if (!isInt(units)) throw new Error('최소단위는 정수여야 합니다');
  var d = DEC[coin], neg = units < 0, u = Math.abs(units), base = Math.pow(10, d);
  var ip = Math.floor(u / base), fp = String(u % base);
  while (fp.length < d) fp = '0' + fp;
  fp = fp.replace(/0+$/, '');
  return (neg ? '-' : '') + ip + (fp ? '.' + fp : '');
}
/** 코인 문자열/숫자 → 최소단위 정수. 자릿수 초과·형식 오류는 Error. */
function parseUnits(amount, coin) {
  var d = DEC[coin]; if (d == null) throw new Error('알 수 없는 코인: ' + coin);
  var m = /^(\d+)(?:\.(\d+))?$/.exec(String(amount).trim());
  if (!m) throw new Error('수량 형식 오류: ' + amount);
  var fp = (m[2] || '').replace(/0+$/, '');
  if (fp.length > d) throw new Error(coin + ' 수량은 소수 ' + d + '자리까지입니다: ' + amount);
  while (fp.length < d) fp += '0';
  var v = Number(m[1]) * Math.pow(10, d) + Number(fp || 0);
  if (!Number.isSafeInteger(v)) throw new Error('수량이 너무 큽니다: ' + amount);
  return v;
}

var POLICY = Object.freeze({
  fundPercent: 50,
  share: Object.freeze({ 1: 70, 2: 20, 3: 7 }),
  rank4Fixed: 2
});

function isInt(x) { return typeof x === 'number' && isFinite(x) && Math.floor(x) === x; }

/** 당첨번호 검증 + 정규화(오름차순). 실패 시 Error. */
function validateDraw(nums, bonus) {
  if (!Array.isArray(nums) || nums.length !== 6) throw new Error('당첨번호는 6개여야 합니다');
  var seen = {}, out = [];
  for (var i = 0; i < 6; i++) {
    var v = nums[i];
    if (!isInt(v) || v < 1 || v > 45) throw new Error('당첨번호는 1~45 정수여야 합니다');
    if (seen[v]) throw new Error('당첨번호에 중복이 있습니다');
    seen[v] = true; out.push(v);
  }
  if (!isInt(bonus) || bonus < 1 || bonus > 45) throw new Error('보너스 번호는 1~45 정수여야 합니다');
  if (seen[bonus]) throw new Error('보너스 번호가 당첨번호와 중복됩니다');
  out.sort(function (a, b) { return a - b; });
  return { nums: out, bonus: bonus };
}

/** 응모 번호 검증 + 정규화. 실패 시 Error. */
function validateTicketNums(nums) {
  if (!Array.isArray(nums) || nums.length !== 6) throw new Error('번호 6개를 선택해야 합니다');
  var seen = {}, out = [];
  for (var i = 0; i < 6; i++) {
    var v = nums[i];
    if (!isInt(v) || v < 1 || v > 45) throw new Error('번호는 1~45 정수여야 합니다');
    if (seen[v]) throw new Error('같은 번호를 두 번 선택할 수 없습니다');
    seen[v] = true; out.push(v);
  }
  out.sort(function (a, b) { return a - b; });
  return out;
}

/** 등수 판정: 6개=1등, 5개+보너스=2등, 5개=3등, 4개=4등, 그 외 0 */
function rankOf(ticketNums, winNums, bonus) {
  if (!Array.isArray(ticketNums) || ticketNums.length !== 6) return 0;
  var hit = 0, hasBonus = false;
  for (var i = 0; i < 6; i++) {
    if (winNums.indexOf(ticketNums[i]) >= 0) hit++;
    if (ticketNums[i] === bonus) hasBonus = true;
  }
  if (hit === 6) return 1;
  if (hit === 5 && hasBonus) return 2;
  if (hit === 5) return 3;
  if (hit === 4) return 4;
  return 0;
}

/**
 * 단일 코인 정산.
 * @param {Array<{id:string, nums:number[]}>} tickets  해당 코인의 확정 응모 전부
 * @param {number[]} winNums  정규화된 당첨번호
 * @param {number} bonus
 * @param {number} carryIn   직전 회차에서 넘어온 이월(최소단위 정수, ≥0)
 * @param {number} [unit=1]  코인 1개의 최소단위 수 (WLD 10000 · USDT 100). 모든 금액 결과가 이 단위.
 */
function settleCoin(tickets, winNums, bonus, carryIn, unit) {
  carryIn = carryIn || 0; unit = unit || 1;
  if (!isInt(carryIn) || carryIn < 0) throw new Error('carryIn은 0 이상의 정수여야 합니다');
  if (!isInt(unit) || unit < 1) throw new Error('unit은 1 이상의 정수여야 합니다');
  var n = tickets.length, total = n * unit;
  var fund0 = Math.floor(total * POLICY.fundPercent / 100);
  var operating0 = total - fund0;
  var pool = fund0 + carryIn;

  var alloc = {
    1: Math.floor(pool * POLICY.share[1] / 100),
    2: Math.floor(pool * POLICY.share[2] / 100),
    3: Math.floor(pool * POLICY.share[3] / 100)
  };
  var reserve4 = pool - alloc[1] - alloc[2] - alloc[3];

  var byRank = { 1: [], 2: [], 3: [], 4: [] };
  for (var i = 0; i < n; i++) {
    var rk = rankOf(tickets[i].nums, winNums, bonus);
    if (rk) byRank[rk].push(tickets[i]);
  }

  var payPer = { 1: 0, 2: 0, 3: 0, 4: 0 };
  var paid = { 1: 0, 2: 0, 3: 0, 4: 0 };
  var carry = 0;

  [1, 2, 3].forEach(function (r) {
    var c = byRank[r].length;
    if (!c) { carry += alloc[r]; return; }
    payPer[r] = Math.floor(alloc[r] / c);
    paid[r] = payPer[r] * c;
    carry += alloc[r] - paid[r];
  });

  // 4등 정액 충당 순서: ① 준비금 → ② 운영분 보전 → ③ 당회 미배정분(이월 예정) → ④ 그래도 모자라면 감액
  var c4 = byRank[4].length, subsidy = 0, fromReserve = 0, fromCarry = 0;
  if (c4) {
    var fixed4 = POLICY.rank4Fixed * unit;
    var need4 = fixed4 * c4;
    var budgetA = reserve4 + operating0;
    if (need4 <= budgetA) payPer[4] = fixed4;
    else payPer[4] = Math.min(fixed4, Math.floor((budgetA + carry) / c4));
    paid[4] = payPer[4] * c4;
    fromReserve = Math.min(paid[4], reserve4);
    var rem = paid[4] - fromReserve;
    subsidy = Math.min(rem, operating0);
    fromCarry = rem - subsidy;
  }
  carry = carry - fromCarry + (reserve4 - fromReserve);

  var winners = [];
  [1, 2, 3, 4].forEach(function (r) {
    byRank[r].forEach(function (t) { winners.push({ id: t.id, rank: r, amount: payPer[r] }); });
  });

  var paidTotal = paid[1] + paid[2] + paid[3] + paid[4];
  return {
    entries: n, unit: unit, units: total, fund0: fund0, carryIn: carryIn, pool: pool,
    operating0: operating0, subsidy: subsidy, operatingNet: operating0 - subsidy,
    alloc: alloc, reserve4: reserve4,
    rankCount: { 1: byRank[1].length, 2: byRank[2].length, 3: byRank[3].length, 4: c4 },
    payPer: payPer, paid: paid, paidTotal: paidTotal,
    rank4Reduced: c4 > 0 && payPer[4] < POLICY.rank4Fixed * unit,
    carryOut: carry,
    winners: winners
  };
}

/**
 * 회차 전체 정산 (코인별 독립).
 * @param {{round:number, nums:number[], bonus:number,
 *          tickets:Array<{id:string, coin:string, nums:number[]}>,
 *          carryIn?:Object<string,number>}} input   carryIn 은 코인별 최소단위 정수
 * 결과 금액은 전부 최소단위 정수. 당첨 건에는 amountUnits(정수)와 amount(코인 문자열)를 함께 준다.
 */
function settleRound(input) {
  var d = validateDraw(input.nums, input.bonus);
  var carryIn = input.carryIn || {};
  var byCoin = {}, winners = [], total = 0;
  COINS.forEach(function (coin) {
    var list = input.tickets.filter(function (t) { return t.coin === coin; });
    var r = settleCoin(list, d.nums, d.bonus, carryIn[coin] || 0, unitOf(coin));
    r.winners.forEach(function (w) { winners.push({ id: w.id, coin: coin, rank: w.rank, amountUnits: w.amount, amount: fmtUnits(w.amount, coin) }); });
    delete r.winners;
    byCoin[coin] = r; total += list.length;
  });
  var unknown = input.tickets.length - total;
  if (unknown) throw new Error('알 수 없는 코인 종류의 응모가 ' + unknown + '건 있습니다');
  return { round: input.round, nums: d.nums, bonus: d.bonus, totalEntries: total, byCoin: byCoin, winners: winners };
}

/** 보존 법칙 검사 — 위반 시 Error. 정산 직후 서버가 항상 호출한다. */
function assertConservation(coinResult) {
  var c = coinResult;
  var lhs = (c.units != null ? c.units : c.entries) + c.carryIn;
  var rhs = c.paidTotal + c.carryOut + c.operatingNet;
  if (lhs !== rhs) throw new Error('보존 법칙 위반: ' + lhs + ' ≠ ' + rhs);
  if (c.operatingNet < 0 || c.carryOut < 0 || c.subsidy < 0) throw new Error('음수 잔액 발생');
  if (c.pool + c.subsidy !== c.paidTotal + c.carryOut) throw new Error('재원 항등식 위반');
  return true;
}

var api = {
  COINS: COINS, POLICY: POLICY, DEC: DEC, unitOf: unitOf, fmtUnits: fmtUnits, parseUnits: parseUnits,
  validateDraw: validateDraw, validateTicketNums: validateTicketNums,
  rankOf: rankOf, settleCoin: settleCoin, settleRound: settleRound,
  assertConservation: assertConservation
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.CLEngine = api;
