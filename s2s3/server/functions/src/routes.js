'use strict';
/** 요청 라우팅 — 사용자 / 공개 / 관리자. index.js는 인증 정보만 뽑아 여기로 넘긴다. */
const D = require('./deposits'), T = require('./tickets'), DR = require('./draw'), P = require('./payouts'), V = require('./vault'), A = require('./admin');
const R = require('./rounds');
const { withLease } = require('./lease');
const { requirePerm, requireUser } = require('./perm');
const { bad, denied, AppError } = require('./errors');
const { sha256Hex } = require('./util');
const { audit } = require('./audit');

const USER = {
  me: async (ctx, a) => {
    const u = (await ctx.db.ref('cl/users/' + a.uid).get()).val() || {};
    return { uid: a.uid, wallets: Object.keys((u.wallets && u.wallets.evm) || {}), xrpTag: u.xrpTag || null, payout: u.payout || {}, role: a.role || null,
             treasuryEvm: ctx.cfg.treasuryEvm, treasuryXrp: ctx.cfg.treasuryXrp };
  },
  /** 화면 동기화용 — 내 응모권·예약 번호·당첨 건·지갑 정보를 한 번에 */
  myState: async (ctx, a) => {
    const u = (await ctx.db.ref('cl/users/' + a.uid).get()).val() || {};
    return { now: ctx.now(), round: R.roundState(ctx.now()), uid: a.uid,
      wallets: Object.keys((u.wallets && u.wallets.evm) || {}), xrpTag: u.xrpTag || null, payout: u.payout || {},
      entries: await T.myEntries(ctx, a.uid), queue: await T.myQueue(ctx, a.uid), payouts: await P.myPayouts(ctx, a.uid) };
  },
  reserveNumbers: (ctx, a, d) => T.reserveNumbers(ctx, a.uid, d),
  cancelQueued: (ctx, a, d) => T.cancelQueued(ctx, a.uid, d),
  walletMessage: async (ctx, a, d) => ({ message: D.walletMessage(a.uid, String(d.address || '')) }),
  registerWallet: (ctx, a, d) => D.registerWallet(ctx, a.uid, d),
  getXrpTag: (ctx, a) => D.getXrpTag(ctx, a.uid),
  setPayoutAddress: (ctx, a, d) => D.setPayoutAddress(ctx, a.uid, d),
  submitNumbers: (ctx, a, d) => T.submitNumbersBatch(ctx, a.uid, d.items),
  myEntries: (ctx, a) => T.myEntries(ctx, a.uid),
  myPayouts: (ctx, a) => P.myPayouts(ctx, a.uid),
  claimPayout: (ctx, a, d) => P.claimPayout(ctx, a.uid, d),
  myVaultProof: (ctx, a, d) => V.myVaultProof(ctx, a.uid, d),
  bootstrapOwner: (ctx, a) => A.bootstrapOwner(ctx, { uid: a.uid, email: a.email, emailVerified: a.emailVerified })
};
const PUBLIC = {
  state: async (ctx) => ({ now: ctx.now(), round: R.roundState(ctx.now()), lastDraw: (await ctx.db.ref('cl/public/lastDraw').get()).val(),
    config: { treasuryEvm: ctx.cfg.treasuryEvm || '', treasuryXrp: ctx.cfg.treasuryXrp || '', vaultAddress: ctx.cfg.vaultAddress || '', claimDays: ctx.cfg.claimDays,
              networks: { WLD: ctx.cfg.worldChain && ctx.cfg.tokens.WLD.wcAddress ? ['worldchain', 'optimism'] : ['optimism'], USDT: ['optimism'], XRP: ['xrpl'] },   /* 화면 안내용: 코인별로 받는 체인 */
              tokens: { WLD: ctx.cfg.tokens.WLD, USDT: ctx.cfg.tokens.USDT }, policy: { fundPercent: 50, share: { 1: 70, 2: 20, 3: 7 }, rank4Fixed: 2, decimals: { WLD: 4, XRP: 4, USDT: 2 } /* 결정 ② 소수점 지급 자릿수 */ } } }),
  checkWin: (ctx, a, d) => P.checkWin(ctx, d),
  claimMessage: async (ctx, a, d) => ({ message: P.claimMessage(String(d.serial || '').trim().toUpperCase(), String(d.address || '')) }),
  claimBySignature: (ctx, a, d) => P.claimBySignature(ctx, d)
};
async function runScans(ctx) {
  return withLease(ctx, 'scan', 55000, async () => {
    const out = {}, safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { error: e.message }; } };
    await safe('evm', () => D.scanEvm(ctx)); await safe('wc', () => D.scanWc(ctx)); await safe('xrp', () => D.scanXrp(ctx));
    await safe('repair', () => D.repairDeposits(ctx)); await safe('vault', () => V.syncVault(ctx));
    return out;
  });
}
const ADMIN = {
  overview: (ctx, a) => A.overview(ctx, a),
  listUnmatched: (ctx, a) => D.listUnmatched(ctx, a),
  assignDeposit: (ctx, a, d) => D.assignDeposit(ctx, a, d),
  scanNow: async (ctx, a) => { requirePerm(a, 'deposit'); return runScans(ctx); },
  commitNow: async (ctx, a, d) => { requirePerm(a, 'settle'); const c = await DR.commitRound(ctx, d.round); let onchain; try { onchain = await V.sendCommit(ctx, Number(d.round)); } catch (e) { onchain = { error: e.message }; } return { commit: c, onchain }; },
  submitDrawNumbers: (ctx, a, d) => DR.submitDrawNumbers(ctx, a, d),
  resumeSettlement: (ctx, a, d) => DR.resumeSettlement(ctx, a, d),
  getDraw: async (ctx, a, d) => { requirePerm(a, 'view'); return DR.getDraw(ctx, d.round); },
  listDraws: (ctx, a, d) => DR.listDraws(ctx, a, d),
  listPayouts: (ctx, a, d) => P.listPayouts(ctx, a, d),
  registerClaim: (ctx, a, d) => P.registerClaim(ctx, a, d),
  approvePayout: (ctx, a, d) => P.approvePayout(ctx, a, d),
  rejectClaim: (ctx, a, d) => P.rejectClaim(ctx, a, d),
  finalizePayout: (ctx, a, d) => P.finalizePayout(ctx, a, d),
  exportCsv: (ctx, a, d) => A.exportCsv(ctx, a, d),
  setAdminRole: (ctx, a, d) => A.setAdminRole(ctx, a, d),
  listAdmins: (ctx, a) => A.listAdmins(ctx, a),
  setConfig: (ctx, a, d) => A.setConfig(ctx, a, d),
  listAudit: (ctx, a, d) => A.listAudit(ctx, a, d),
  auditCheck: (ctx, a) => A.auditCheck(ctx, a),
  prepareVaultRound: (ctx, a, d) => V.prepareVaultRound(ctx, a, d),
  revertVaultRound: (ctx, a, d) => V.revertVaultRound(ctx, a, d),
  vaultStatus: (ctx, a, d) => V.vaultStatus(ctx, a, d)
};

/** 토큰의 역할을 DB의 관리자 명부와 대조한다 — 권한을 회수하면 기존 토큰이 남아 있어도 즉시 막힌다. */
async function resolveAdmin(ctx, auth) {
  if (!auth || !auth.uid) throw denied('로그인이 필요합니다');
  const role = auth.token && auth.token.role;
  const rec = (await ctx.db.ref('cl/admins/' + auth.uid).get()).val();
  if (!role || !rec || rec.role !== role) throw denied('관리자 권한이 없거나 변경되었습니다 — 다시 로그인하세요');
  return { uid: auth.uid, role, email: (auth.token && auth.token.email) || rec.email || '' };
}
function resolveUser(auth) {
  if (!auth || !auth.uid) throw denied('로그인이 필요합니다');
  const t = auth.token || {};
  return { uid: auth.uid, email: t.email || '', emailVerified: !!t.email_verified, role: t.role || null };
}
/** 공개 API 남용 방지 — IP당 분당 limit회 */
async function rateLimit(ctx, ip, bucket, limit) {
  const key = sha256Hex(String(ip || 'unknown')).slice(0, 24), win = Math.floor(ctx.now() / 60000);
  const r = await ctx.db.ref('cl/state/rate/' + bucket + '/' + win + '/' + key).transaction(c => (c || 0) + 1);
  if (r.snapshot.val() > limit) throw new AppError('resource-exhausted', '요청이 너무 많습니다 — 잠시 후 다시 시도하세요');
}
async function dispatch(kind, ctx, auth, payload, meta) {
  const table = kind === 'admin' ? ADMIN : kind === 'user' ? USER : PUBLIC;
  const action = payload && payload.action, data = (payload && payload.data) || {};
  if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(table, action)) throw bad('알 수 없는 요청입니다');
  if (typeof data !== 'object' || Array.isArray(data) || JSON.stringify(data).length > 200000) throw bad('요청 형식이 올바르지 않습니다');
  if (kind === 'admin') return table[action](ctx, await resolveAdmin(ctx, auth), data);
  if (kind === 'user') { const u = resolveUser(auth); await rateLimit(ctx, 'uid:' + u.uid, 'user', 120); return table[action](ctx, u, data); }
  await rateLimit(ctx, meta && meta.ip, 'public', 40);
  return table[action](ctx, null, data);
}
/** 매주 토요일 마감 직후: 응모 확정 + (설정 시) 온체인 전송 */
async function weeklyCommit(ctx) {
  const now = ctx.now(), r = R.nextDrawRound(now);
  if (now < R.cutoffMs(r) + DR.COMMIT_GRACE_MS) return { skipped: '마감 전', round: r };
  const commit = await DR.commitRound(ctx, r);
  let onchain; try { onchain = await V.sendCommit(ctx, r); } catch (e) { onchain = { error: e.message }; await audit(ctx, DR.SYSTEM, '온체인 응모 확정 실패', { round: r, error: e.message }); }
  return { round: r, commit, onchain };
}
async function dailyMaintenance(ctx) {
  const out = {};
  out.expired = await P.expireClaims(ctx); out.repair = await D.repairDeposits(ctx); out.config = !!(await A.publishPublicConfig(ctx));
  const win = Math.floor(ctx.now() / 60000) - 5, up = {};
  for (const b of ['public', 'user']) { const rate = (await ctx.db.ref('cl/state/rate/' + b).get()).val() || {}; Object.keys(rate).forEach(k => { if (Number(k) < win) up['cl/state/rate/' + b + '/' + k] = null; }); }
  if (Object.keys(up).length) await ctx.db.ref().update(up);
  return out;
}
module.exports = { USER, PUBLIC, ADMIN, dispatch, resolveAdmin, resolveUser, rateLimit, runScans, weeklyCommit, dailyMaintenance };
