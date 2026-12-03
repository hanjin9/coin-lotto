'use strict';
/**
 * 배포 도구 시험 — 가짜 firebase 도구(fake-npx.js)와 가짜 서버로 실제 배포 흐름 전체를 돌린다.
 * 진짜 계정이 없어도 '순서·안전 장치·되돌릴 수 없는 값 보호'를 확인할 수 있다.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const { spawn } = require('child_process');

const S2S3 = path.resolve(__dirname, '..', '..');
const EVM = '0x78191c911374CBa7C75B25A19A4e5C6b87F89ad9', XRP = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';

function setup(o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-deploy-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(__dirname, 'fake-npx.js') + '" "$@"\n', { mode: 0o755 });
  const state = Object.assign({ calls: [], projects: ['coin-lotto-test1'], apps: [], db: [], secrets: {}, deployed: [] }, o.state || {});
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  const env = fs.readFileSync(path.join(S2S3, 'deploy/배포값.example.env'), 'utf8')
    .replace(/^FIREBASE_PROJECT_ID=$/m, 'FIREBASE_PROJECT_ID=coin-lotto-test1').replace(/^TREASURY_EVM=$/m, 'TREASURY_EVM=' + EVM)
    .replace(/^TREASURY_XRP=$/m, 'TREASURY_XRP=' + XRP).replace(/^OWNER_EMAIL=$/m, 'OWNER_EMAIL=owner@example.com')
    .replace(/^ALCHEMY_KEY=$/m, 'ALCHEMY_KEY=abcdefghijklmnop1234').replace(/^SERIAL_SALT=$/m, 'SERIAL_SALT=' + (o.salt || ''));
  fs.writeFileSync(path.join(dir, 'v.env'), env);
  return { dir, bin, stateFile: path.join(dir, 'state.json'), values: path.join(dir, 'v.env'), state: () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) };
}
function fakeServer(cfg) {
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => { rsp.setHeader('Content-Type', 'application/json');
      rsp.end(JSON.stringify({ result: { round: { saleRound: 1253 }, config: Object.assign({ policy: { decimals: { WLD: 4, XRP: 4, USDT: 2 } } }, cfg) } })); });
    srv.listen(0, '127.0.0.1', () => res(srv));
  });
}
function run(t, srv, extra = []) {
  return new Promise((res) => {
    const p = spawn(process.execPath, [path.join(S2S3, 'deploy/deploy.js'), '--values', t.values].concat(extra), {
      env: Object.assign({}, process.env, { PATH: t.bin + path.delimiter + process.env.PATH, FAKE_FB_STATE: t.stateFile,
        CL_DEPLOY_PUBLIC_URL: 'http://127.0.0.1:' + srv.address().port + '/' }) });
    let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('close', (code) => res({ code, out }));
  });
}
// 시험이 저장소의 실제 설정 파일(.firebaserc · functions/.env · client/dist)을 남기지 않도록 원상 복구
const TOUCH = ['server/.firebaserc', 'server/functions/.env', 'server/firebase.hosting.json', 'server/hosting-dist', 'client/dist'].map(f => path.join(S2S3, f));
const backup = TOUCH.map(f => fs.existsSync(f) ? null : f);
test.after(() => backup.forEach(f => { if (f) fs.rmSync(f, { recursive: true, force: true }); }));

test('배포 — 새 프로젝트: 웹앱 생성 → DB 생성 → 솔트 생성·기록 → 비밀값 4개 → 서버·호스팅 배포 → 서버 응답 대조', async () => {
  const t = setup(), srv = await fakeServer({ treasuryEvm: EVM.toLowerCase(), treasuryXrp: XRP });
  const r = await run(t, srv); srv.close();
  assert.equal(r.code, 0, r.out);
  const s = t.state();
  assert.equal(s.apps.length, 1, '웹 앱을 만들었다');
  assert.deepEqual(s.db.map(d => d.name), ['coin-lotto-test1-default-rtdb']);
  assert.deepEqual(Object.keys(s.secrets).sort(), ['ALCHEMY_WEBHOOK_KEY', 'COMMITTER_KEY', 'OP_RPC_URL', 'SERIAL_SALT']);
  assert.equal(s.secrets.OP_RPC_URL, 'https://opt-mainnet.g.alchemy.com/v2/abcdefghijklmnop1234');
  assert.match(s.secrets.SERIAL_SALT, /^[0-9a-f]{64}$/);
  assert.equal(s.secretMode, '600', '비밀값 임시 파일은 본인만 읽기');
  assert.deepEqual(s.deployed, ['functions,database', 'hosting'], '서버 → 호스팅 순서');
  const v = fs.readFileSync(t.values, 'utf8');
  assert.match(v, new RegExp('^SERIAL_SALT=' + s.secrets.SERIAL_SALT + '$', 'm'), '생성한 솔트를 배포값.env 에 적어 둔다');
  assert.match(v, /^FIREBASE_API_KEY=AIzaFAKEKEY$/m);
  assert.doesNotMatch(r.out, new RegExp(s.secrets.SERIAL_SALT), '솔트 값은 화면에 출력하지 않는다');
  assert.doesNotMatch(r.out, /abcdefghijklmnop1234/, 'Alchemy 키는 화면에 출력하지 않는다');
  const envFile = fs.readFileSync(path.join(S2S3, 'server/functions/.env'), 'utf8');
  assert.match(envFile, new RegExp('TREASURY_EVM=' + EVM)); assert.match(envFile, /DRAW_QUORUM=2/);
  assert.ok(fs.existsSync(path.join(S2S3, 'server/hosting-dist/manifest.webmanifest')), 'PWA 가 호스팅 폴더에 들어간다');
  assert.match(fs.readFileSync(path.join(S2S3, 'client/dist/index.html'), 'utf8'), /"serverMode": true/, '서버 모드로 빌드');
  assert.match(r.out, /수신 지갑 일치/);
});

test('배포 — 재배포: Firebase 에 있는 SERIAL_SALT 는 절대 덮어쓰지 않는다 (파일 값이 다르면 멈춤)', async () => {
  const old = 'a'.repeat(64);
  const t = setup({ salt: 'b'.repeat(64), state: { apps: [{ appId: '1:1:web:x' }], db: [{ name: 'x' }], secrets: { SERIAL_SALT: old } } });
  const srv = await fakeServer({ treasuryEvm: EVM, treasuryXrp: XRP });
  const r = await run(t, srv); srv.close();
  assert.notEqual(r.code, 0); assert.match(r.out, /SERIAL_SALT 가 배포값\.env 와 다릅니다/);
  const s = t.state();
  assert.equal(s.secrets.SERIAL_SALT, old, '기존 솔트 유지');
  assert.deepEqual(s.deployed, [], '배포하지 않았다');
  // 파일 칸을 비우면 기존 값을 받아 적고 계속 진행
  fs.writeFileSync(t.values, fs.readFileSync(t.values, 'utf8').replace(/^SERIAL_SALT=.*$/m, 'SERIAL_SALT='));
  const srv2 = await fakeServer({ treasuryEvm: EVM, treasuryXrp: XRP });
  const r2 = await run(t, srv2); srv2.close();
  assert.equal(r2.code, 0, r2.out);
  assert.equal(t.state().secrets.SERIAL_SALT, old);
  assert.match(fs.readFileSync(t.values, 'utf8'), new RegExp('^SERIAL_SALT=' + old + '$', 'm'));
  assert.ok(!t.state().calls.some(c => c[1] === 'functions:secrets:set' && c[2] === 'SERIAL_SALT'), 'SERIAL_SALT 를 set 한 적이 없다');
});

test('배포 — 배포된 서버가 알려 주는 수신 지갑이 배포값과 다르면 멈춘다 (화면은 올리지 않음)', async () => {
  const t = setup({ state: { apps: [{ appId: '1:1:web:x' }], db: [{ name: 'x' }] } });
  const srv = await fakeServer({ treasuryEvm: '0x0000000000000000000000000000000000000001', treasuryXrp: XRP });
  const r = await run(t, srv); srv.close();
  assert.notEqual(r.code, 0); assert.match(r.out, /수신 지갑이 배포값과 다릅니다/);
  assert.deepEqual(t.state().deployed, ['functions,database'], '호스팅 배포 전에 멈췄다');
});

test('배포 — 로그인 안 됨 / 다른 계정(프로젝트 없음)이면 아무것도 바꾸지 않고 멈춘다', async () => {
  const t = setup({ state: { projects: ['someone-else'] } });
  const srv = await fakeServer({});
  const r = await run(t, srv); srv.close();
  assert.notEqual(r.code, 0); assert.match(r.out, /프로젝트 coin-lotto-test1 를 찾을 수 없습니다/);
  const s = t.state();
  assert.deepEqual(s.secrets, {}); assert.deepEqual(s.deployed, []);
});
