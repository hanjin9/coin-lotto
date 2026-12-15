'use strict';
/** 기본 설정 — 배포 시 index.js가 환경 파라미터로 덮어쓴다. 테스트는 이 객체를 그대로 쓴다. */
const DEFAULTS = Object.freeze({
  region: 'asia-northeast3',
  tokens: Object.freeze({
    WLD:  Object.freeze({ chain: 'evm',  address: '0xdc6ff44d5d932cbd77b52e5612ba0529dc6226f1', decimals: 18 }),
    USDT: Object.freeze({ chain: 'evm',  address: '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58', decimals: 6 }),
    XRP:  Object.freeze({ chain: 'xrpl', decimals: 6 })
  }),
  treasuryEvm: '', treasuryXrp: '', vaultAddress: '',
  evmConfirmations: 30,          // Optimism 2초 블록 × 30 ≈ 1분
  evmChunk: 2000, evmInitialLookback: 1800,
  claimDays: 90,
  drawQuorum: 2,                 // 당첨번호 확정에 필요한 서로 다른 관리자 수
  requireDistinctApprover: true, // 승인자 ≠ 확정자 (2인 규칙)
  officialCheck: 'enforce-if-reachable', // 동행복권 공식 API 대조: enforce-if-reachable | advisory | off
  expiredPolicy: 'carry',        // 기한 만료 당첨금: carry(다음 회차 이월) | treasury(운영 귀속)
  maxTicketsPerDeposit: 5000, maxNumbersBatch: 200
});
const MUTABLE = ['claimDays', 'officialCheck', 'expiredPolicy', 'requireDistinctApprover', 'vaultAddress'];
function merge(over) { return Object.freeze(Object.assign({}, DEFAULTS, over || {})); }
module.exports = { DEFAULTS, MUTABLE, merge };
