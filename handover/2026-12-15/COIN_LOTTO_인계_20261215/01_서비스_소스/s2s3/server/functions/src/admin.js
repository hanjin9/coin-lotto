'use strict';
/** 관리자 계정·권한, 운영 현황, 내보내기, 설정 */
const E = require('./engine');
const R = require('./rounds');
const { ROLES, requirePerm } = require('./perm');
const { MUTABLE, merge } = require('./config');
const { normEvm, toCsv } = require('./util');
const { bad, precond, denied, notFound } = require('./errors');
const { audit, verifyAuditChain } = require('./audit');
const { carryBalances } = require('./draw');

/** 최초 1회: 배포 시 지정한 이메일의 계정이 스스로 오너가 된다. 그 뒤로는 영구히 닫힌다. */
async function bootstrapOwner(ctx, me) {
  if (!me || !me.uid) throw denied('로그인이 필요합니다');
  const want = String(ctx.cfg.ownerEmail || '').trim().toLowerCase();
  if (!want) throw precond('OWNER_EMAIL이 설정되지 않았습니다');
  if (!me.emailVerified || String(me.email || '').toLowerCase() !== want) throw denied('오너로 지정된 계정이 아닙니다 (이메일 인증 필요)');
  const res = await ctx.db.ref('cl/adminsMeta/bootstrapped').transaction(cur => cur ? undefined : { uid: me.uid, at: ctx.now() });
  if (!res.committed) throw precond('오너 계정은 이미 설정되었습니다');
  await ctx.auth.setCustomUserClaims(me.uid, { role: 'owner' });
  await ctx.db.ref('cl/admins/' + me.uid).set({ role: 'owner', email: me.email, at: ctx.now() });
  await audit(ctx, { uid: me.uid, role: 'owner', email: me.email }, '오너 계정 설정', { email: me.email });
  return { role: 'owner' };
}

async function setAdminRole(ctx, actor, input) {
  requirePerm(actor, 'roles');
  const email = String((input && input.email) || '').trim().toLowerCase(), role = input && input.role;
  if (!email) throw bad('이메일을 입력하세요');
  if (role !== 'none' && !ROLES[role]) throw bad('역할은 owner·exec·staff·none 중 하나입니다');
  let u; try { u = await ctx.auth.getUserByEmail(email); } catch (e) { throw notFound('해당 이메일로 가입한 계정이 없습니다 — 먼저 로그인 화면에서 가입해야 합니다'); }
  const admins = (await ctx.db.ref('cl/admins').get()).val() || {};
  const prev = admins[u.uid] ? admins[u.uid].role : 'none';
  if (prev === 'owner' && role !== 'owner') {
    const owners = Object.values(admins).filter(a => a.role === 'owner').length;
    if (owners <= 1) throw precond('마지막 오너는 내릴 수 없습니다 — 먼저 다른 오너를 지정하세요');
  }
  await ctx.auth.setCustomUserClaims(u.uid, role === 'none' ? {} : { role });
  await ctx.auth.revokeRefreshTokens(u.uid);                    // 기존 세션 무효화 → 다시 로그인해야 새 권한이 적용된다
  await ctx.db.ref('cl/admins/' + u.uid).set(role === 'none' ? null : { role, email, at: ctx.now(), by: actor.uid });
  await audit(ctx, actor, '관리자 권한 변경', { email, from: prev, to: role });
  return { uid: u.uid, email, role };
}
async function listAdmins(ctx, actor) {
  requirePerm(actor, 'view');
  const a = (await ctx.db.ref('cl/admins').get()).val() || {};
  return Object.keys(a).map(uid => ({ uid, email: a[uid].email, role: a[uid].role, roleName: ROLES[a[uid].role] ? ROLES[a[uid].role].name : a[uid].role }));
}

/** 운영센터 한 화면에 필요한 수치 전부 */
async function overview(ctx, actor) {
  requirePerm(actor, 'view');
  const db = ctx.db, now = ctx.now(), rs = R.roundState(now);
  const count = async (path, child, val) => Object.keys((await db.ref(path).orderByChild(child).equalTo(val).get()).val() || {}).length;
  const unmatched = (await db.ref('cl/unmatched').get()).val() || {};
  const head = (await db.ref('cl/auditHead').get()).val() || { seq: 0 };
  const recent = [];
  for (let s = head.seq; s > Math.max(0, head.seq - 8); s--) { const r = (await db.ref('cl/audit/' + String(s).padStart(9, '0')).get()).val(); if (r) recent.push({ at: r.at, role: r.role, email: r.email, action: r.action, detail: r.detail }); }
  const last = (await db.ref('cl/public/lastDraw').get()).val();
  const lastFull = last ? (await db.ref('cl/draws/' + last.round).get()).val() : null;
  const pending = (await db.ref('cl/draws/' + (rs.salesOpenForNextDraw ? rs.nextDrawRound - 1 : rs.nextDrawRound)).get()).val();
  return {
    now, role: actor.role, roleName: ROLES[actor.role].name, round: rs,
    queue: {
      unmatched: Object.keys(unmatched).length,
      noNumbers: await count('cl/entries', 'status', 'issued'),
      won: await count('cl/payouts', 'status', 'won'),
      claimed: await count('cl/payouts', 'status', 'claimed'),
      approved: await count('cl/payouts', 'status', 'approved')
    },
    saleRoundEntries: (await db.ref('cl/public/roundStats/' + rs.saleRound).get()).val() || {},
    carry: (c => { const o = {}; E.COINS.forEach(k => { o[k] = E.fmtUnits(c[k] || 0, k); }); return o; })(await carryBalances(ctx)),   // 장부는 최소단위 → 화면엔 코인 수
    lastDraw: lastFull ? { round: lastFull.round, nums: lastFull.nums, bonus: lastFull.bonus, state: lastFull.state, winnerCount: lastFull.winnerCount, totalEntries: lastFull.totalEntries, byCoin: lastFull.byCoin, official: lastFull.official || null } : null,
    awaitingDraw: pending && pending.state !== 'settled' ? { round: pending.round, state: pending.state, committed: !!pending.commit, conflict: !!pending.conflict, officialMismatch: !!pending.officialMismatch } : null,
    config: { drawQuorum: ctx.cfg.drawQuorum, claimDays: ctx.cfg.claimDays, officialCheck: ctx.cfg.officialCheck, expiredPolicy: ctx.cfg.expiredPolicy,
              requireDistinctApprover: ctx.cfg.requireDistinctApprover, vaultAddress: ctx.cfg.vaultAddress || '', treasuryEvm: ctx.cfg.treasuryEvm, treasuryXrp: ctx.cfg.treasuryXrp },
    recentAudit: recent
  };
}

const iso = (ms) => ms ? new Date(ms + 9 * 3600e3).toISOString().replace('T', ' ').slice(0, 19) + ' KST' : '';
async function exportCsv(ctx, actor, input) {
  requirePerm(actor, 'export');
  const kind = input && input.kind, db = ctx.db; let rows;
  if (kind === 'entries') {
    const a = (await db.ref('cl/entries').get()).val() || {};
    rows = [['응모권ID', '회원번호', '코인', '시리얼', '상태', '회차', '번호', '발급일시', '번호확정일시', '입금ID']];
    Object.keys(a).sort().forEach(id => { const e = a[id]; rows.push([id, e.uid, e.coin, e.serial, e.status, e.round || '', (e.nums || []).join(' '), iso(e.issuedAt), iso(e.enteredAt), e.depositId]); });
  } else if (kind === 'deposits') {
    const a = (await db.ref('cl/deposits').get()).val() || {};
    rows = [['입금ID', '체인', '코인', '보낸주소', '태그', '최소단위금액', '응모권수', '상태', '귀속회원', '귀속방식', '트랜잭션', '감지일시']];
    Object.keys(a).sort().forEach(id => { const d = a[id]; rows.push([id, d.chain, d.coin, d.from, d.tag == null ? '' : d.tag, d.amountAtomic, d.tickets, d.status, d.uid || '', d.via || '', d.txHash, iso(d.seenAt)]); });
  } else if (kind === 'payouts') {
    const a = (await db.ref('cl/payouts').get()).val() || {};
    rows = [['지급ID', '회차', '코인', '등수', '수량', '상태', '경로', '회원번호', '시리얼', '지급주소', '태그', '청구일시', '청구경로', '승인자', '승인일시', '지급일시', '트랜잭션', '청구기한']];
    Object.values(a).sort((x, y) => (y.round - x.round) || (x.rank - y.rank)).forEach(p => rows.push([p.id, p.round, p.coin, p.rank, p.amount, p.status, p.channel, p.uid, p.serial, p.payoutAddress || '', p.payoutTag == null ? '' : p.payoutTag,
      iso(p.claimedAt), p.claimedVia || '', p.approvedByEmail || p.approvedBy || '', iso(p.approvedAt), iso(p.paidAt), p.txHash || '', iso(p.deadline)]));
  } else if (kind === 'audit') {
    const a = (await db.ref('cl/audit').get()).val() || {};
    rows = [['순번', '일시', '역할', '계정', '행위', '상세', '해시']];
    Object.keys(a).sort().forEach(k => { const r = a[k]; rows.push([r.seq, iso(r.at), r.role, r.email || r.uid, r.action, r.detail, r.hash]); });
  } else if (kind === 'draws') {
    const a = (await db.ref('cl/draws').get()).val() || {};
    rows = [['회차', '상태', '당첨번호', '보너스', '총응모', '당첨건수', '응모확정루트', 'WLD지급', 'XRP지급', 'USDT지급', 'WLD이월', 'XRP이월', 'USDT이월', '공식대조']];
    Object.keys(a).sort().reverse().forEach(k => { const d = a[k], b = d.byCoin || {}; const g = (c, f) => b[c] ? b[c][f] : '';
      rows.push([d.round, d.state, (d.nums || []).join(' '), d.bonus || '', d.totalEntries == null ? (d.commit ? d.commit.count : '') : d.totalEntries, d.winnerCount == null ? '' : d.winnerCount, d.commit ? d.commit.root : '',
        g('WLD', 'paidTotal'), g('XRP', 'paidTotal'), g('USDT', 'paidTotal'), g('WLD', 'carryOut'), g('XRP', 'carryOut'), g('USDT', 'carryOut'), d.official ? (d.official.checked ? (d.official.match ? '일치' : '불일치') : '미확인') : '']); });
  } else throw bad('내보낼 종류가 올바르지 않습니다');
  await audit(ctx, actor, '데이터 내보내기', { kind, rows: rows.length - 1 });
  return { filename: 'COINLOTTO_' + kind + '_' + new Date(ctx.now() + 9 * 3600e3).toISOString().slice(0, 10) + '.csv', csv: toCsv(rows), rows: rows.length - 1 };
}

async function setConfig(ctx, actor, patch) {
  requirePerm(actor, 'system');
  const up = {};
  for (const k of Object.keys(patch || {})) {
    if (MUTABLE.indexOf(k) < 0) throw bad('변경할 수 없는 설정입니다: ' + k);
    const v = patch[k];
    if (k === 'claimDays') { if (!Number.isInteger(v) || v < 7 || v > 365) throw bad('청구 기한은 7~365일입니다'); }
    else if (k === 'officialCheck') { if (['enforce-if-reachable', 'advisory', 'off'].indexOf(v) < 0) throw bad('공식 대조 모드가 올바르지 않습니다'); }
    else if (k === 'expiredPolicy') { if (['carry', 'treasury'].indexOf(v) < 0) throw bad('만료 정책은 carry 또는 treasury입니다'); }
    else if (k === 'requireDistinctApprover') { if (typeof v !== 'boolean') throw bad('true/false 값이어야 합니다'); }
    else if (k === 'vaultAddress') { up[k] = v ? normEvm(v) : ''; continue; }
    up[k] = v;
  }
  if (!Object.keys(up).length) throw bad('변경할 설정이 없습니다');
  const before = (await ctx.db.ref('cl/settings').get()).val() || {};
  await ctx.db.ref('cl/settings').update(up);
  await audit(ctx, actor, '시스템 설정 변경', { before: Object.fromEntries(Object.keys(up).map(k => [k, before[k] === undefined ? '(기본값)' : before[k]])), after: up });
  return up;
}
async function loadConfig(db, base) {
  const s = (await db.ref('cl/settings').get()).val() || {};
  const over = {}; MUTABLE.forEach(k => { if (s[k] !== undefined && s[k] !== null) over[k] = s[k]; });
  return merge(Object.assign({}, base, over));
}
async function publishPublicConfig(ctx) {
  const c = ctx.cfg, now = ctx.now();
  const pub = { treasuryEvm: c.treasuryEvm || '', treasuryXrp: c.treasuryXrp || '', vaultAddress: c.vaultAddress || '', claimDays: c.claimDays,
    tokens: { WLD: c.tokens.WLD, USDT: c.tokens.USDT }, baseRound: R.BASE_ROUND, baseDrawMs: R.BASE_DRAW_MS, round: R.roundState(now), updatedAt: now,
    policy: { fundPercent: E.POLICY.fundPercent, share: E.POLICY.share, rank4Fixed: E.POLICY.rank4Fixed } };
  await ctx.db.ref('cl/public/config').set(pub);
  return pub;
}
async function listAudit(ctx, actor, input) {
  requirePerm(actor, 'view');
  const head = (await ctx.db.ref('cl/auditHead').get()).val() || { seq: 0 };
  const n = Math.min(200, Math.max(1, Number((input && input.limit) || 50))), from = Math.min(head.seq, Number((input && input.before) || head.seq)), out = [];
  for (let s = from; s > Math.max(0, from - n); s--) { const r = (await ctx.db.ref('cl/audit/' + String(s).padStart(9, '0')).get()).val(); if (r) out.push(r); }
  return { total: head.seq, items: out };
}
async function auditCheck(ctx, actor) { requirePerm(actor, 'view'); return verifyAuditChain(ctx); }
module.exports = { bootstrapOwner, setAdminRole, listAdmins, overview, exportCsv, setConfig, loadConfig, publishPublicConfig, listAudit, auditCheck };
