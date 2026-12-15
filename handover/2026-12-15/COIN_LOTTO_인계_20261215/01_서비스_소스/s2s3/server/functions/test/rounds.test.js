'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rounds');
const kst = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh - 9, mm);

test('실제 동행복권 회차와 일치', () => {
  assert.equal(R.drawTimeMs(1239), kst(2026, 8, 29, 20, 45));
  assert.equal(R.drawTimeMs(1245), kst(2026, 10, 10, 20, 45), '1245회 = 10/10');
  assert.equal(R.drawTimeMs(1252), kst(2026, 11, 28, 20, 45), '1252회 = 11/28');
  assert.equal(R.nextDrawRound(kst(2026, 12, 3, 9, 8)), 1253);
  assert.equal(new Date(R.drawTimeMs(1253)).getUTCDay(), 6, '추첨일은 토요일');
});
test('마감·추첨 경계', () => {
  const cut = kst(2026, 12, 5, 12, 0), draw = kst(2026, 12, 5, 20, 45);
  assert.equal(R.cutoffMs(1253), cut);
  assert.equal(R.saleRound(cut - 1), 1253, '마감 1ms 전까지 이번 회차');
  assert.equal(R.saleRound(cut), 1254, '마감 정각부터 다음 회차로 편입');
  assert.equal(R.saleRound(draw - 1), 1254, '마감~추첨 사이는 다음 회차');
  assert.equal(R.nextDrawRound(draw - 1), 1253);
  assert.equal(R.nextDrawRound(draw), 1254);
  assert.equal(R.drawInputOpenMs(1253), kst(2026, 12, 5, 20, 35), '방송 추첨 시각부터 입력 허용');
});
test('기준 이전·단조성', () => {
  assert.equal(R.nextDrawRound(R.BASE_DRAW_MS - 1), 1239);
  assert.equal(R.nextDrawRound(R.BASE_DRAW_MS), 1240);
  let prev = 0;
  for (let t = R.BASE_DRAW_MS - R.WEEK_MS; t < R.BASE_DRAW_MS + 60 * R.WEEK_MS; t += 3600e3) {
    const s = R.saleRound(t); assert.ok(s >= prev); assert.ok(s >= R.nextDrawRound(t)); prev = s;
    assert.ok(t < R.cutoffMs(s), '편입 회차는 항상 아직 마감 전이어야 한다');
  }
});
