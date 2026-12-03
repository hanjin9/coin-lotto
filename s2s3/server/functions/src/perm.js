'use strict';
/**
 * 관리자 3단계 권한 — 클라이언트 ADM_ROLES와 같은 구조이되 서버가 최종 판정한다.
 * 역할은 Firebase Auth 커스텀 클레임(role)에 들어 있고, 브라우저에서 바꿀 수 없다.
 */
const { denied } = require('./errors');
const ROLES = Object.freeze({
  owner: { name: '오너', perms: ['*'] },
  exec:  { name: '임원', perms: ['view', 'deposit', 'deposit_assign', 'draw', 'settle', 'claim_intake', 'payout_approve', 'export'] },
  staff: { name: '직원', perms: ['view', 'deposit', 'claim_intake'] }
});
const PERM_LABEL = Object.freeze({
  view: '조회', deposit: '입금 조회', deposit_assign: '미매칭 입금 수동 귀속', draw: '당첨번호 제출',
  settle: '정산', claim_intake: '청구 접수', payout_approve: '지급 승인', payout_final: '지급 확정',
  export: '데이터 내보내기', system: '시스템 설정', roles: '관리자 권한 부여'
});
function hasPerm(actor, perm) {
  if (!actor || !actor.uid || !actor.role || !ROLES[actor.role]) return false;
  const p = ROLES[actor.role].perms;
  return p.indexOf('*') >= 0 || p.indexOf(perm) >= 0;
}
function requirePerm(actor, perm) {
  if (!actor || !actor.uid) throw denied('로그인이 필요합니다');
  if (!hasPerm(actor, perm)) {
    const r = ROLES[actor.role];
    throw denied((PERM_LABEL[perm] || perm) + ' 권한이 없습니다' + (r ? ' (' + r.name + ')' : ''));
  }
}
function requireUser(uid) { if (!uid) throw denied('로그인이 필요합니다'); }
function drawSignerRoles() { return Object.keys(ROLES).filter(k => ROLES[k].perms.indexOf('*') >= 0 || ROLES[k].perms.indexOf('draw') >= 0); }
module.exports = { ROLES, PERM_LABEL, hasPerm, requirePerm, requireUser, drawSignerRoles };
