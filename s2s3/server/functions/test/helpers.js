'use strict';
const { Wallet } = require('ethers');
const { FakeDb } = require('./fakedb');
const { merge } = require('../src/config');
const { TRANSFER_TOPIC, pad32 } = require('../src/chain');
const R = require('../src/rounds');

const TREASURY_EVM = '0x1111111111111111111111111111111111111111';
const TREASURY_XRP = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const kst = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh - 9, mm || 0);

function makeChain() {
  const c = {
    latest: 1000000, logs: [], receipts: {}, ledger: 90000000, xrpTxs: [], xrpByHash: {}, pageSize: 200,
    evmBlockNumber: async () => c.latest,
    evmGetLogs: async (q) => c.logs.filter(l => {
      const bn = parseInt(l.blockNumber, 16);
      return bn >= q.fromBlock && bn <= q.toBlock && q.address.includes(l.address.toLowerCase()) &&
             l.topics[0] === q.topics[0] && l.topics[2] === q.topics[2];
    }),
    evmGetReceipt: async (h) => c.receipts[h.toLowerCase()] || null,
    xrpValidatedLedger: async () => c.ledger,
    xrpAccountTx: async (q) => {
      const all = c.xrpTxs.filter(e => { const li = (e.tx || e.tx_json).ledger_index; return li >= q.min && li <= q.max; });
      const start = q.marker ? q.marker.i : 0, page = all.slice(start, start + c.pageSize);
      const res = { status: 'success', transactions: page, ledger_index_min: q.min, ledger_index_max: q.max };
      if (start + c.pageSize < all.length) res.marker = { i: start + c.pageSize };
      return res;
    },
    xrpTx: async (h) => { const e = c.xrpByHash[h.toUpperCase()]; if (!e) throw new Error('txnNotFound'); return e; }
  };
  return c;
}
let txn = 0;
const hash64 = (n) => '0x' + n.toString(16).padStart(64, '0');
function evmLog(ctx, o) {
  const tok = ctx.cfg.tokens[o.coin];
  const atomic = o.atomic != null ? BigInt(o.atomic) : BigInt(Math.round((o.units || 0) * 1e6)) * 10n ** BigInt(tok.decimals - 6);
  const log = {
    address: o.tokenAddress || tok.address, topics: [TRANSFER_TOPIC, pad32(o.from), pad32(o.to || ctx.cfg.treasuryEvm)],
    data: '0x' + atomic.toString(16), blockNumber: '0x' + (o.block || ctx.chain.latest - 100).toString(16),
    transactionHash: o.txHash || hash64(++txn + 0xabc000), logIndex: '0x' + (o.logIndex || 0).toString(16)
  };
  ctx.chain.logs.push(log); return log;
}
function xrpEntry(ctx, o) {
  const hash = (o.hash || (++txn + 0xfee000).toString(16).padStart(64, '0')).toUpperCase();
  const drops = String(o.drops != null ? o.drops : Math.round((o.xrp || 0) * 1e6));
  const tx = { TransactionType: o.type || 'Payment', Account: o.from, Destination: o.to || ctx.cfg.treasuryXrp,
               Amount: o.amountField || drops, hash, ledger_index: o.ledger || ctx.chain.ledger - 10 };
  if (o.tag != null) tx.DestinationTag = o.tag;
  const e = { tx, meta: { TransactionResult: o.result || 'tesSUCCESS', delivered_amount: o.delivered !== undefined ? o.delivered : drops }, validated: o.validated !== false };
  ctx.chain.xrpTxs.push(e);
  ctx.chain.xrpByHash[hash] = Object.assign({}, tx, { meta: e.meta, validated: e.validated });
  return e;
}
function makeCtx(over) {
  const clock = { t: kst(2026, 12, 3, 10, 0) };
  const users = {};
  const ctx = {
    db: new FakeDb(), chain: makeChain(), clock,
    cfg: merge(Object.assign({ treasuryEvm: TREASURY_EVM, treasuryXrp: TREASURY_XRP }, over || {})),
    now: () => clock.t, secrets: { serialSalt: 'unit-test-salt-0123456789abcdef' },
    official: async () => ({ ok: false, reason: 'unreachable' }),
    auth: {
      users, claims: {}, revoked: [],
      getUser: async (uid) => { if (!users[uid]) throw new Error('auth/user-not-found'); return users[uid]; },
      getUserByEmail: async (email) => { const u = Object.values(users).find(x => x.email === email); if (!u) throw new Error('auth/user-not-found'); return u; },
      setCustomUserClaims: async (uid, c) => { ctx.auth.claims[uid] = c; users[uid].customClaims = c; },
      revokeRefreshTokens: async (uid) => { ctx.auth.revoked.push(uid); }
    }
  };
  Object.keys(ADMINS).forEach(k => ctx.db._set(['cl', 'admins', ADMINS[k].uid], { role: ADMINS[k].role, email: ADMINS[k].email }));
  ctx.db.writes = 0;
  ctx.addUser = (uid, email) => { users[uid] = { uid, email: email || uid + '@example.com', emailVerified: true }; return users[uid]; };
  ctx.setTime = (ms) => { clock.t = ms; };
  return ctx;
}
const ADMINS = {
  owner: { uid: 'adm-owner', role: 'owner', email: 'owner@example.com' },
  exec:  { uid: 'adm-exec',  role: 'exec',  email: 'exec@example.com' },
  exec2: { uid: 'adm-exec2', role: 'exec',  email: 'exec2@example.com' },
  staff: { uid: 'adm-staff', role: 'staff', email: 'staff@example.com' }
};
async function registerSigned(ctx, D, uid, wallet) {
  wallet = wallet || Wallet.createRandom();
  const sig = await wallet.signMessage(D.walletMessage(uid, wallet.address));
  await D.registerWallet(ctx, uid, { address: wallet.address, signature: sig });
  return wallet;
}
module.exports = { makeCtx, evmLog, xrpEntry, registerSigned, ADMINS, TREASURY_EVM, TREASURY_XRP, kst, R, hash64 };
