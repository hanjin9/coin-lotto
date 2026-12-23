'use strict';
/**
 * 체인 접근 계층 — Optimism(JSON-RPC) · World Chain(JSON-RPC, 체인 480) · XRP Ledger(JSON-RPC)
 * 서버는 개인키를 갖지 않는다. 읽기 전용 조회만 한다.
 */
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad32 = (addr) => '0x' + '0'.repeat(24) + addr.toLowerCase().replace(/^0x/, '');
const topicToAddr = (t) => '0x' + String(t).slice(-40).toLowerCase();
const hex = (n) => '0x' + Number(n).toString(16);

function makeChain(opts) {
  const f = opts.fetch || fetch;
  let rpcId = 0;
  async function post(url, body) {
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), opts.timeoutMs || 15000);
    try {
      const r = await f(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(timer); }
  }
  async function evm(method, params, url) {
    const j = await post(url || opts.evmRpcUrl, { jsonrpc: '2.0', id: ++rpcId, method, params });
    if (j.error) throw new Error('EVM RPC ' + method + ': ' + (j.error.message || JSON.stringify(j.error)));
    return j.result;
  }
  async function xrpl(method, params) {
    const j = await post(opts.xrplRpcUrl, { method, params: [Object.assign({ api_version: 1 }, params)] });
    const res = j.result || {};
    if (res.status !== 'success') throw new Error('XRPL RPC ' + method + ': ' + (res.error_message || res.error || 'unknown'));
    return res;
  }
  return {
    evmBlockNumber: async () => parseInt(await evm('eth_blockNumber', []), 16),
    evmGetLogs: (q) => evm('eth_getLogs', [{ address: q.address, topics: q.topics, fromBlock: hex(q.fromBlock), toBlock: hex(q.toBlock) }]),
    evmGetReceipt: (txHash) => evm('eth_getTransactionReceipt', [txHash]),
    evmCall: (to, data) => evm('eth_call', [{ to, data }, 'latest']),
    /* World Chain — 같은 EVM 규칙, 접속 주소만 다름. wcRpcUrl 이 없으면 이 메서드들이 없다(기능 꺼짐) */
    ...(opts.wcRpcUrl ? {
      wcBlockNumber: async () => parseInt(await evm('eth_blockNumber', [], opts.wcRpcUrl), 16),
      wcGetLogs: (q) => evm('eth_getLogs', [{ address: q.address, topics: q.topics, fromBlock: hex(q.fromBlock), toBlock: hex(q.toBlock) }], opts.wcRpcUrl),
      wcGetReceipt: (txHash) => evm('eth_getTransactionReceipt', [txHash], opts.wcRpcUrl),
      wcCall: (to, data) => evm('eth_call', [{ to, data }, 'latest'], opts.wcRpcUrl)
    } : {}),
    xrpValidatedLedger: async () => (await xrpl('ledger', { ledger_index: 'validated' })).ledger_index,
    xrpAccountTx: (q) => xrpl('account_tx', { account: q.account, ledger_index_min: q.min, ledger_index_max: q.max == null ? -1 : q.max, forward: true, limit: 200, marker: q.marker }),
    xrpTx: (hash) => xrpl('tx', { transaction: hash, binary: false })
  };
}

/**
 * ERC-20 Transfer 로그 → 입금 레코드. 조건을 하나라도 벗어나면 null.
 * 토큰 컨트랙트 주소를 반드시 확인한다 — 가짜 토큰이 같은 이벤트를 내보낼 수 있다.
 */
function parseEvmTransfer(log, cfg, net) {
  if (!log || log.removed) return null;
  const t = log.topics || [];
  if (t.length !== 3 || String(t[0]).toLowerCase() !== TRANSFER_TOPIC) return null;
  const token = String(log.address || '').toLowerCase();
  const wc = net === 'wc';   /* World Chain 에서는 WLD(wcAddress)만 인정. USDT 는 Optimism 만 */
  const coin = wc ? (cfg.tokens.WLD.wcAddress && cfg.tokens.WLD.wcAddress === token ? 'WLD' : null)
                  : ['WLD', 'USDT'].find(c => cfg.tokens[c].address === token);
  if (!coin) return null;
  if (!cfg.treasuryEvm || topicToAddr(t[2]) !== cfg.treasuryEvm.toLowerCase()) return null;
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(String(log.data || ''))) return null;
  const value = BigInt(log.data);
  if (value <= 0n) return null;
  const li = parseInt(log.logIndex, 16), bn = parseInt(log.blockNumber, 16);
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(log.transactionHash)) || !(li >= 0) || !(bn > 0)) return null;
  const txHash = log.transactionHash.toLowerCase();
  /* chain 은 'evm' 그대로(지갑 주인 찾기·미매칭 재처리가 같은 EVM 주소 장부를 쓴다). 체인 구분은 network + id 접두어 */
  return { id: (wc ? 'wc_' : 'evm_') + txHash + '_' + li, chain: 'evm', network: wc ? 'wc' : 'op', coin, from: topicToAddr(t[1]), amountAtomic: value.toString(), txHash, logIndex: li, block: bn };
}

/**
 * XRPL 결제 → 입금 레코드.
 * 금액은 반드시 meta.delivered_amount를 쓴다. Amount 필드를 믿으면 부분결제(partial payment)
 * 플래그를 이용해 1 XRP만 보내고 1,000 XRP로 인정받는 고전적 공격이 통한다.
 */
function parseXrpPayment(entry, treasury) {
  if (!entry || entry.validated !== true) return null;
  const tx = entry.tx || entry.tx_json || entry;
  const meta = entry.meta || entry.metaData;
  if (!tx || !meta || tx.TransactionType !== 'Payment') return null;
  if (meta.TransactionResult !== 'tesSUCCESS') return null;
  if (!treasury || tx.Destination !== treasury || tx.Account === treasury) return null;
  const d = meta.delivered_amount;
  if (typeof d !== 'string' || !/^[0-9]{1,17}$/.test(d)) return null;      // 문자열=XRP drops. 객체면 발행토큰(IOU)이므로 거부
  const hash = String(entry.hash || tx.hash || '').toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hash)) return null;
  const tag = Number.isInteger(tx.DestinationTag) && tx.DestinationTag >= 0 ? tx.DestinationTag : null;
  return { id: 'xrp_' + hash, chain: 'xrpl', coin: 'XRP', from: tx.Account, tag, amountAtomic: d, txHash: hash, block: tx.ledger_index || entry.ledger_index || null };
}
module.exports = { makeChain, parseEvmTransfer, parseXrpPayment, TRANSFER_TOPIC, pad32, topicToAddr };
