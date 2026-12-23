'use strict';
/**
 * COIN LOTTO — Cloud Functions (2nd gen) 진입점
 * 배포 함수 7개: userApi · publicApi · adminApi · alchemyWebhook · scanDeposits · roundCommit · dailyMaintenance
 * 업무 로직은 전부 src/ 아래 순수 모듈에 있고 여기서는 인증·설정·오류 변환만 한다.
 */
const crypto = require('crypto');
const admin = require('firebase-admin');
const { setGlobalOptions, logger } = require('firebase-functions/v2');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineString, defineSecret, defineInt } = require('firebase-functions/params');
const { Wallet, JsonRpcProvider } = require('ethers');
const { merge, DEFAULTS } = require('./src/config');
const { makeChain } = require('./src/chain');
const { makeVaultReader } = require('./src/vault');
const { AppError } = require('./src/errors');
const A = require('./src/admin');
const routes = require('./src/routes');

admin.initializeApp();
setGlobalOptions({ region: DEFAULTS.region, maxInstances: 10, memory: '512MiB' });

// ── 배포 설정 (functions/.env 또는 배포 시 입력) ──
const TREASURY_EVM = defineString('TREASURY_EVM', { description: 'WLD·USDT 수신 지갑(Optimism) 주소' });
const TREASURY_XRP = defineString('TREASURY_XRP', { description: 'XRP 수신 지갑 주소(r...)' });
const OWNER_EMAIL = defineString('OWNER_EMAIL', { description: '최초 오너가 될 계정의 이메일' });
const DRAW_QUORUM = defineInt('DRAW_QUORUM', { default: 2, description: '당첨번호 확정에 필요한 관리자 수' });
const XRPL_RPC_URL = defineString('XRPL_RPC_URL', { default: 'https://xrplcluster.com' });
const WLD_ADDRESS = defineString('WLD_ADDRESS', { default: DEFAULTS.tokens.WLD.address });
const USDT_ADDRESS = defineString('USDT_ADDRESS', { default: DEFAULTS.tokens.USDT.address });
/* World Chain (체인 480) — WLD 추가 수신. WC_RPC_URL 이 비면 Alchemy Optimism 주소에서 같은 키로 자동 생성, 그것도 아니면 공개 주소 */
const WC_WLD_ADDRESS = defineString('WC_WLD_ADDRESS', { default: DEFAULTS.tokens.WLD.wcAddress });
const WC_RPC_URL = defineString('WC_RPC_URL', { default: '' });
const WORLD_CHAIN = defineString('WORLD_CHAIN', { default: 'on', description: 'World Chain WLD 입금 받기: on | off' });
function wcRpc(op) {
  const own = WC_RPC_URL.value().trim(); if (own) return own;
  const m = /^https:\/\/opt-mainnet\.g\.alchemy\.com\/v2\/([A-Za-z0-9_-]+)$/.exec(String(op || '').trim());
  return m ? 'https://worldchain-mainnet.g.alchemy.com/v2/' + m[1] : 'https://worldchain-mainnet.g.alchemy.com/public';
}
// ── 비밀값 (firebase functions:secrets:set 으로 등록) ──
const OP_RPC_URL = defineSecret('OP_RPC_URL');                     // 예: https://opt-mainnet.g.alchemy.com/v2/<키>
const SERIAL_SALT = defineSecret('SERIAL_SALT');                   // 32자 이상 무작위 문자열. 한 번 정하면 바꾸지 않는다
const ALCHEMY_WEBHOOK_KEY = defineSecret('ALCHEMY_WEBHOOK_KEY');   // 웹훅 미사용 시 'unset'
const COMMITTER_KEY = defineSecret('COMMITTER_KEY');               // 금고 미사용 시 'unset'. 가스비만 든 전용 지갑의 개인키
const SECRETS = [OP_RPC_URL, SERIAL_SALT, ALCHEMY_WEBHOOK_KEY, COMMITTER_KEY];
const isSet = (v) => !!v && v !== 'unset';

async function fetchOfficial(round) {
  try {
    const r = await fetch('https://www.dhlottery.co.kr/common.do?method=getLottoNumber&drwNo=' + round, { signal: AbortSignal.timeout(6000), headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!r.ok) return { ok: false, reason: 'http-' + r.status };
    const j = await r.json();
    if (!j || j.returnValue !== 'success') return { ok: false, reason: 'not-published' };
    const nums = [j.drwtNo1, j.drwtNo2, j.drwtNo3, j.drwtNo4, j.drwtNo5, j.drwtNo6].map(Number), bonus = Number(j.bnusNo);
    if (nums.some(n => !(n >= 1 && n <= 45)) || !(bonus >= 1 && bonus <= 45) || Number(j.drwNo) !== Number(round)) return { ok: false, reason: 'malformed' };
    return { ok: true, nums, bonus };
  } catch (e) { return { ok: false, reason: 'unreachable' }; }
}

async function buildCtx() {
  const db = admin.database();
  const base = merge({
    treasuryEvm: TREASURY_EVM.value().trim().toLowerCase(), treasuryXrp: TREASURY_XRP.value().trim(),
    ownerEmail: OWNER_EMAIL.value().trim(), drawQuorum: DRAW_QUORUM.value(),
    worldChain: WORLD_CHAIN.value().trim() !== 'off',
    tokens: { WLD: { chain: 'evm', address: WLD_ADDRESS.value().trim().toLowerCase(), wcAddress: WC_WLD_ADDRESS.value().trim().toLowerCase(), decimals: 18 },
              USDT: { chain: 'evm', address: USDT_ADDRESS.value().trim().toLowerCase(), decimals: 6 }, XRP: { chain: 'xrpl', decimals: 6 } }
  });
  const cfg = await A.loadConfig(db, base);
  const chain = makeChain({ evmRpcUrl: OP_RPC_URL.value(), wcRpcUrl: base.worldChain ? wcRpc(OP_RPC_URL.value()) : '', xrplRpcUrl: XRPL_RPC_URL.value() });
  const ctx = { db, cfg, chain, now: () => Date.now(), secrets: { serialSalt: SERIAL_SALT.value() }, auth: admin.auth(), official: fetchOfficial };
  if (cfg.vaultAddress) {
    ctx.vaultReader = makeVaultReader(chain, cfg.vaultAddress);
    if (isSet(COMMITTER_KEY.value())) ctx.committerSigner = new Wallet(COMMITTER_KEY.value(), new JsonRpcProvider(OP_RPC_URL.value()));
  }
  return ctx;
}
function toHttps(e) {
  if (e instanceof AppError) return new HttpsError(e.code, e.message, e.details || undefined);
  logger.error('unhandled', e);
  return new HttpsError('internal', '서버 오류가 발생했습니다. 잠시 후 다시 시도하세요');
}
const api = (kind) => onCall({ secrets: SECRETS, timeoutSeconds: 60, cors: true }, async (req) => {
  try { return await routes.dispatch(kind, await buildCtx(), req.auth, req.data, { ip: req.rawRequest && req.rawRequest.ip }); }
  catch (e) { throw toHttps(e); }
});
exports.userApi = api('user');
exports.publicApi = api('public');
exports.adminApi = api('admin');

/** Alchemy Address Activity 웹훅 — 내용은 믿지 않고 '지금 스캔하라'는 신호로만 쓴다. */
exports.alchemyWebhook = onRequest({ secrets: SECRETS, timeoutSeconds: 60 }, async (req, res) => {
  try {
    const key = ALCHEMY_WEBHOOK_KEY.value();
    if (!isSet(key)) { res.status(404).send('disabled'); return; }
    const sig = String(req.get('x-alchemy-signature') || ''), mac = crypto.createHmac('sha256', key).update(req.rawBody || Buffer.alloc(0)).digest('hex');
    if (sig.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(mac))) { res.status(401).send('bad signature'); return; }
    const out = await routes.runScans(await buildCtx());
    res.status(200).json({ ok: true, out });
  } catch (e) { logger.error('webhook', e); res.status(500).send('error'); }
});

const scheduled = (schedule, name, fn) => onSchedule({ schedule, timeZone: 'Asia/Seoul', secrets: SECRETS, timeoutSeconds: 300, retryCount: 2 }, async () => {
  const out = await fn(await buildCtx()); logger.info(name, out);
});
exports.scanDeposits = scheduled('every 1 minutes', 'scan', (ctx) => routes.runScans(ctx));
exports.roundCommit = scheduled('3,10,30 12 * * 6', 'commit', (ctx) => routes.weeklyCommit(ctx));       // 토요일 12:03·12:10·12:30 KST
exports.dailyMaintenance = scheduled('20 4 * * *', 'daily', (ctx) => routes.dailyMaintenance(ctx));    // 매일 04:20 KST
