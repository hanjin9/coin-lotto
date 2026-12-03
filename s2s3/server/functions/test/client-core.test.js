'use strict';
/** 클라이언트 공용 모듈 검증 — 브라우저 없이 vm에서 실행해 ethers와 대조한다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { Wallet, verifyMessage, Interface } = require('ethers');
const V = require('../src/vault'), D = require('../src/deposits');
const SRC = fs.readFileSync(path.join(__dirname, '../../../client/src/cl-core.js'), 'utf8');

function load(cfg, extra) {
  const win = Object.assign({ CL_CONFIG: cfg, TextEncoder, BigInt, Promise, console, location: { host: 'coinlotto.example', pathname: '/', search: '' } }, extra || {});
  win.window = win; vm.createContext(win); vm.runInContext(SRC, win); return win.CL;
}
const OK = { serverMode: true, firebase: { apiKey: 'AIzaReal', projectId: 'p' } };

test('서버 모드 판정 — 자리표시자·미설정이면 꺼진다', () => {
  assert.equal(load(OK).enabled, true);
  assert.equal(load({ serverMode: false, firebase: OK.firebase }).enabled, false);
  assert.equal(load({ serverMode: true, firebase: { apiKey: 'YOUR_API_KEY', projectId: 'p' } }).enabled, false);
  assert.equal(load({ serverMode: true, firebase: { apiKey: 'AIzaReal' } }).enabled, false);
  assert.equal(load(undefined).enabled, false);
});

test('컨트랙트 호출 인코딩이 ethers와 한 글자도 다르지 않다', () => {
  const CL = load(OK), I = V.IFACE, erc = new Interface(['function transfer(address to, uint256 amount)']);
  const tok = '0xdC6fF44d5d932Cbd77B52E5612Ba0529DC6226F1', acct = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const root = '0x' + 'ab'.repeat(32), proof = ['0x' + '11'.repeat(32), '0x' + '22'.repeat(32), '0x' + 'f0'.repeat(32)];
  assert.equal(CL.abi.commitEntries(1253, root, 5321), I.encodeFunctionData('commitEntries', [1253, root, 5321]));
  assert.equal(CL.abi.finalizeDraw(1253, [3, 15, 22, 31, 38, 44], 7), I.encodeFunctionData('finalizeDraw', [1253, [3, 15, 22, 31, 38, 44], 7]));
  assert.equal(CL.abi.publishRoot(1253, tok, root, '22000000000000000000', 1790000000), I.encodeFunctionData('publishRoot', [1253, tok, root, 22000000000000000000n, 1790000000]));
  assert.equal(CL.abi.cancelRoot(1253, tok), I.encodeFunctionData('cancelRoot', [1253, tok]));
  assert.equal(CL.abi.releaseExpired(1253, tok), I.encodeFunctionData('releaseExpired', [1253, tok]));
  assert.equal(CL.abi.claim(1253, tok, 7, acct, '15000000000000000000', proof), I.encodeFunctionData('claim', [1253, tok, 7, acct, 15000000000000000000n, proof]));
  assert.equal(CL.abi.claim(1253, tok, 0, acct, '2000000', []), I.encodeFunctionData('claim', [1253, tok, 0, acct, 2000000n, []]), '당첨자 1명(증명 없음)');
  assert.equal(CL.abi.transfer(acct, '15000000'), erc.encodeFunctionData('transfer', [acct, 15000000n]));
  assert.throws(() => CL.abi.claim(1253, 'not-an-address', 0, acct, '1', []), /주소 형식/);
  assert.throws(() => CL.abi.commitEntries(1253, '0x12', 1), /32바이트/);
  assert.throws(() => CL.abi.finalizeDraw(1253, [1, 2, 3], 7), /6개/);
  assert.equal(CL.fromAtomic('15000000000000000000', 18), '15'); assert.equal(CL.fromAtomic('2500000', 6), '2.5'); assert.equal(CL.fromAtomic('0', 6), '0');
});

test('지갑 서명 — 브라우저가 보내는 형식 그대로 서버가 검증한다', async () => {
  const w = Wallet.createRandom(), calls = [];
  const ethereum = { request: async ({ method, params }) => {
    calls.push(method);
    if (method === 'eth_requestAccounts') return [w.address];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_switchEthereumChain') { const e = new Error('Unrecognized chain'); e.code = 4902; throw e; }
    if (method === 'wallet_addEthereumChain') { assert.equal(params[0].chainId, '0xa'); return null; }
    if (method === 'personal_sign') { assert.match(params[0], /^0x[0-9a-f]+$/); return w.signMessage(Buffer.from(params[0].slice(2), 'hex')); }
    if (method === 'eth_sendTransaction') return '0x' + 'cd'.repeat(32);
  } };
  const CL = load(OK, { ethereum });
  const addr = await CL.wallet.connect();
  assert.equal(addr, w.address.toLowerCase());
  const msg = D.walletMessage('uid-한글도-안전', addr);
  const sig = await CL.wallet.sign(msg, addr);
  assert.equal(verifyMessage(msg, sig).toLowerCase(), addr, '서버의 verifyMessage와 일치');
  await CL.wallet.send(addr, '0x' + '99'.repeat(20), '0x8456cb59');
  assert.deepEqual(calls.slice(-4), ['eth_chainId', 'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_sendTransaction'], '옵티미즘이 없으면 추가한 뒤 전송');
  assert.equal(CL.wallet.deepLink(), 'https://metamask.app.link/dapp/coinlotto.example/');
});

test('표시 도구 — 이스케이프·시각·오류 문구', () => {
  const CL = load(OK);
  assert.equal(CL.esc('<img src=x onerror="alert(1)">\'&'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;');
  assert.equal(CL.kst(Date.UTC(2026, 11, 5, 11, 45)), '12/5(토) 20:45');
  assert.equal(CL.short('0x1234567890abcdef1234567890abcdef12345678'), '0x123456…345678');
  assert.equal(CL.errMsg({ code: 'auth/invalid-credential', message: 'Firebase: Error (auth/invalid-credential).' }), '이메일 또는 비밀번호가 올바르지 않습니다');
  assert.equal(CL.errMsg({ code: 'functions/permission-denied', message: '지급 확정 권한이 없습니다 (임원)' }), '지급 확정 권한이 없습니다 (임원)');
  assert.equal(CL.errMsg({ code: 4001, message: 'User rejected' }), '지갑에서 요청을 취소했습니다');
  assert.equal(CL.errMsg({ code: 'functions/internal', message: 'internal' }), '서버 오류가 발생했습니다. 잠시 후 다시 시도하세요');
  assert.equal(CL.txUrl('XRP', 'ABC'), 'https://xrpscan.com/tx/ABC'); assert.match(CL.txUrl('WLD', '0x1'), /optimistic\.etherscan/);
});
