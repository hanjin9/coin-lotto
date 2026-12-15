'use strict';
/**
 * 감사 로그 — 추가 전용 + 해시 체인.
 * 각 레코드는 직전 레코드의 해시를 포함하므로, 중간 기록을 고치거나 지우면 체인이 끊어져 드러난다.
 * 클라이언트 쓰기는 보안규칙으로 전면 차단되고 서버에는 삭제 코드가 없다.
 */
const { sha256Hex } = require('./util');
function canon(o) { return JSON.stringify(o, Object.keys(o).sort()); }
async function audit(ctx, actor, action, detail) {
  const at = ctx.now();
  const body = {
    at, action: String(action),
    uid: (actor && actor.uid) || 'system', role: (actor && actor.role) || 'system',
    email: (actor && actor.email) || '',
    detail: detail == null ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1500)
  };
  let rec = null;
  await ctx.db.ref('cl/auditHead').transaction(function (head) {
    const seq = ((head && head.seq) || 0) + 1;
    const prev = (head && head.hash) || 'GENESIS';
    const hash = sha256Hex(prev + '|' + seq + '|' + canon(body));
    rec = Object.assign({ seq, prev, hash }, body);
    return { seq, hash, at };
  });
  await ctx.db.ref('cl/audit/' + String(rec.seq).padStart(9, '0')).set(rec);
  return rec;
}
/** 체인 무결성 검증 — 끊어진 지점을 돌려준다. */
async function verifyAuditChain(ctx) {
  const all = (await ctx.db.ref('cl/audit').get()).val() || {};
  const keys = Object.keys(all).sort();
  let prev = 'GENESIS', n = 0;
  for (const k of keys) {
    const r = all[k]; n++;
    const body = { at: r.at, action: r.action, uid: r.uid, role: r.role, email: r.email || '', detail: r.detail || '' };
    if (r.seq !== n) return { ok: false, brokenAt: k, reason: '순번 불연속 (기록 삭제 의심)' };
    if (r.prev !== prev) return { ok: false, brokenAt: k, reason: '이전 해시 불일치' };
    if (sha256Hex(prev + '|' + r.seq + '|' + canon(body)) !== r.hash) return { ok: false, brokenAt: k, reason: '내용 변조' };
    prev = r.hash;
  }
  const head = (await ctx.db.ref('cl/auditHead').get()).val();
  if (n && (!head || head.seq !== n || head.hash !== prev)) return { ok: false, brokenAt: 'head', reason: '헤드 불일치 (마지막 기록 삭제 의심)' };
  return { ok: true, count: n, head: prev };
}
module.exports = { audit, verifyAuditChain };
