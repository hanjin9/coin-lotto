'use strict';
/**
 * 회차·시각 계산 (KST 기준, 서버 권위)
 * 기준: 제1239회 추첨 = 2026-08-29(토) 20:45 KST = 11:45 UTC
 * 판매 마감 = 추첨일 12:00 KST (추첨 8시간 45분 전)
 * 클라이언트는 기기 현지시각으로 계산하므로 해외 사용자에게 어긋날 수 있다.
 * 서버 모드에서는 이 모듈이 유일한 기준이다.
 */
var BASE_ROUND = 1239;
var BASE_DRAW_MS = Date.UTC(2026, 7, 29, 11, 45, 0);
var WEEK_MS = 7 * 24 * 60 * 60 * 1000;
var SALES_CLOSE_LEAD_MS = (8 * 60 + 45) * 60 * 1000;
var DRAW_INPUT_LEAD_MS = 10 * 60 * 1000;   // 실제 방송 추첨(20:35) 이후부터 번호 입력 허용

function drawTimeMs(round) { return BASE_DRAW_MS + (round - BASE_ROUND) * WEEK_MS; }
function cutoffMs(round) { return drawTimeMs(round) - SALES_CLOSE_LEAD_MS; }
function drawInputOpenMs(round) { return drawTimeMs(round) - DRAW_INPUT_LEAD_MS; }

/** 아직 추첨하지 않은 가장 가까운 회차 (클라이언트 getCurrentRound와 동일 규칙) */
function nextDrawRound(nowMs) {
  if (nowMs < BASE_DRAW_MS) return BASE_ROUND;
  return BASE_ROUND + Math.floor((nowMs - BASE_DRAW_MS) / WEEK_MS) + 1;
}
/** 지금 번호를 제출하면 편입되는 회차. 마감~추첨 사이에는 다음 회차로 넘어간다. */
function saleRound(nowMs) {
  var r = nextDrawRound(nowMs);
  return nowMs < cutoffMs(r) ? r : r + 1;
}
function roundState(nowMs) {
  var r = nextDrawRound(nowMs);
  return {
    nextDrawRound: r, saleRound: saleRound(nowMs),
    drawTimeMs: drawTimeMs(r), cutoffMs: cutoffMs(r),
    salesOpenForNextDraw: nowMs < cutoffMs(r)
  };
}
module.exports = {
  BASE_ROUND: BASE_ROUND, BASE_DRAW_MS: BASE_DRAW_MS, WEEK_MS: WEEK_MS,
  SALES_CLOSE_LEAD_MS: SALES_CLOSE_LEAD_MS, DRAW_INPUT_LEAD_MS: DRAW_INPUT_LEAD_MS,
  drawTimeMs: drawTimeMs, cutoffMs: cutoffMs, drawInputOpenMs: drawInputOpenMs,
  nextDrawRound: nextDrawRound, saleRound: saleRound, roundState: roundState
};
