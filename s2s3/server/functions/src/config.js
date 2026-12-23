'use strict';
/** 기본 설정 — 배포 시 index.js가 환경 파라미터로 덮어쓴다. 테스트는 이 객체를 그대로 쓴다. */
const DEFAULTS = Object.freeze({
  region: 'asia-northeast3',
  tokens: Object.freeze({
    /* WLD 는 Optimism(address) + World Chain(wcAddress) 두 곳에서 받는다 — 2026-12-23 한진 결정 C (World App 사용자 대부분이 World Chain) */
    WLD:  Object.freeze({ chain: 'evm',  address: '0xdc6ff44d5d932cbd77b52e5612ba0529dc6226f1', wcAddress: '0x2cfc85d8e48f8eab294be644d9e25c3030863003', decimals: 18 }),
    USDT: Object.freeze({ chain: 'evm',  address: '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58', decimals: 6 }),
    XRP:  Object.freeze({ chain: 'xrpl', decimals: 6 })
  }),
  treasuryEvm: '', treasuryXrp: '', vaultAddress: '',
  evmConfirmations: 30,          // Optimism 2초 블록 × 30 ≈ 1분
  wcConfirmations: 30,           // World Chain(체인 480, OP Stack) 2초 블록 × 30 ≈ 1분
  worldChain: true,              // World Chain WLD 입금·지급 확인 켜기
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
