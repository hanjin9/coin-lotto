'use strict';
/**
 * 전체 스택 테스트 도구 — 실제 화면(dist/*.html)을 jsdom에 띄우고,
 * 화면이 부르는 Firebase를 '진짜 서버 코드 + 인메모리 DB'에 직접 연결한다.
 * 화면 → 공용 모듈 → 서버 라우터 → 업무 로직 → DB 까지 한 프로세스에서 관통한다.
 */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const { JSDOM, VirtualConsole } = require('jsdom');
const SRV = require('path').join(__dirname, '../../server/functions');
const { Wallet } = require(SRV + '/node_modules/ethers');

const routes = require(SRV + '/src/routes');
const H = require(SRV + '/test/helpers');
const ROOT = path.join(__dirname, '..');

function build(mode) {
  const out = path.join(__dirname, '.dist-' + mode);
  const args = [path.join(ROOT, 'build.js'), '--out', out];
  if (mode === 'server') args.push('--config', path.join(__dirname, 'config.server.js'));
  execFileSync(process.execPath, args, { stdio: 'pipe' });
  return out;
}
function makeWorld(over) {
  const ctx = H.makeCtx(Object.assign({ ownerEmail: 'owner@coinlotto.test' }, over || {}));
  ctx.db.ref('cl/admins').remove();
  return { ctx, accounts: {}, seq: 0 };
}
/** 창 하나의 Firebase SDK 흉내. 계정은 world에 공유되고 로그인 상태는 창마다 따로다. */
function fakeFirebase(world) {
  const ctx = world.ctx; let cur = null; const subs = [];
  const userObj = (a) => a && { uid: a.uid, email: a.email, get emailVerified() { return a.emailVerified; },
    getIdTokenResult: async () => ({ claims: Object.assign({}, ctx.auth.claims[a.uid] || {}) }), getIdToken: async () => 'token',
    reload: async () => {}, sendEmailVerification: async () => { a.verificationSent = true; } };
  const emit = () => subs.forEach(f => f(userObj(cur)));
  const err = (code) => { const e = new Error('Firebase: Error (' + code + ').'); e.code = code; return e; };
  const auth = {
    get currentUser() { return userObj(cur); },
    onAuthStateChanged(f) { subs.push(f); setTimeout(() => f(userObj(cur)), 0); },
    async signInWithEmailAndPassword(email, pw) { const a = world.accounts[email.toLowerCase()]; if (!a || a.password !== pw) throw err('auth/invalid-credential'); cur = a; emit(); return { user: userObj(a) }; },
    async createUserWithEmailAndPassword(email, pw) {
      email = email.toLowerCase(); if (world.accounts[email]) throw err('auth/email-already-in-use'); if (pw.length < 6) throw err('auth/weak-password');
      const a = world.accounts[email] = { uid: 'uid' + (++world.seq) + 'x' + email.replace(/[^a-z0-9]/g, '').slice(0, 8), email, password: pw, emailVerified: false };
      ctx.addUser(a.uid, email); cur = a; emit(); return { user: userObj(a) };
    },
    async sendPasswordResetEmail(email) { if (!world.accounts[email.toLowerCase()]) throw err('auth/user-not-found'); world.resetSent = email; },
    async signOut() { cur = null; emit(); }
  };
  const functions = () => ({ httpsCallable: (name) => async (payload) => {
    const kind = name.replace(/Api$/, '');
    const a = cur ? { uid: cur.uid, token: Object.assign({ email: cur.email, email_verified: cur.emailVerified }, ctx.auth.claims[cur.uid] || {}) } : null;
    try { const r = await routes.dispatch(kind, ctx, a, JSON.parse(JSON.stringify(payload)), { ip: '10.0.0.' + (world.seq + 1) }); return { data: r === undefined ? null : JSON.parse(JSON.stringify(r)) }; }
    catch (e) { const x = new Error(e.message); x.code = 'functions/' + (e.code || 'internal'); if (!e.code) { x.message = 'internal'; world.lastServerError = e; } throw x; }
  } });
  return { apps: [], initializeApp(c) { this.apps.push(c); }, auth: () => auth, app: () => ({ functions }), functions };
}
/** 지갑(메타마스크) 흉내 — 실제 키로 서명한다. sent에 보낸 트랜잭션이 쌓인다. */
function fakeWallet(wallet) {
  const w = wallet || Wallet.createRandom(), sent = [];
  return { wallet: w, sent, request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts') return [w.address];
    if (method === 'eth_chainId') return '0xa';
    if (method === 'personal_sign') return w.signMessage(Buffer.from(params[0].slice(2), 'hex'));
    if (method === 'eth_sendTransaction') { sent.push(params[0]); return '0x' + String(sent.length).padStart(64, 'a'); }
    throw new Error('지원하지 않는 지갑 요청: ' + method);
  } };
}
async function loadPage(dir, file, opts) {
  opts = opts || {};
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { const m = String((e && (e.detail && e.detail.message || e.message)) || e); if (!/Not implemented|Could not load script|Could not parse CSS/.test(m)) errors.push(m.slice(0, 300)); });
  vc.on('error', (...a) => { const m = a.map(String).join(' '); if (!/Not implemented/.test(m)) errors.push('console.error: ' + m.slice(0, 300)); });
  const dom = new JSDOM(fs.readFileSync(path.join(dir, file), 'utf8'), {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://coinlotto.test/' + file, virtualConsole: vc,
    beforeParse(win) {
      try { if (!opts.lang) win.localStorage.setItem('cl_lang', 'ko'); else win.localStorage.setItem('cl_lang', opts.lang); } catch (e) {}   /* 기존 시험은 한국어 화면 기준 */
      win.scrollTo = () => {}; win.matchMedia = win.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
      win.fetch = (u) => {   /* 다국어 사전만 빌드 폴더에서 내준다. 그 밖은 오프라인 */
        const m = /\/i18n\/([A-Za-z-]+)\.json/.exec(String(u)); const f = m && path.join(dir, 'i18n', m[1] + '.json');
        if (f && fs.existsSync(f)) return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(f, 'utf8')) });
        return Promise.reject(new Error('offline'));
      }; delete win.WebSocket;
      win.TextEncoder = TextEncoder; win.URL.createObjectURL = () => 'blob:x'; win.URL.revokeObjectURL = () => {};
      win.navigator.clipboard = { writeText: async (t) => { win.__clip = t; } };
      if (opts.world) win.firebase = fakeFirebase(opts.world);
      if (opts.wallet) win.ethereum = opts.wallet;
      win.__toasts = [];
    }
  });
  const win = dom.window;
  await sleep(opts.settle || 500);
  if (typeof win.showToast === 'function') { const orig = win.showToast; win.showToast = function (m) { win.__toasts.push(String(m)); try { return orig.apply(this, arguments); } catch (e) {} }; }
  const page = { win, doc: win.document, errors, dom, close: () => { try { win.close(); } catch (e) {} } };
  PAGES.push(page); return page;
}
const PAGES = [];
/** 실패한 테스트가 창을 열어둔 채 끝나면 타이머 때문에 프로세스가 끝나지 않는다 — 항상 정리한다 */
function closeAll() { while (PAGES.length) PAGES.pop().close(); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms, label) { const t0 = Date.now(); for (;;) { let v; try { v = await fn(); } catch (e) { v = false; } if (v) return v; if (Date.now() - t0 > (ms || 4000)) throw new Error('시간 초과: ' + (label || fn.toString().slice(0, 80))); await sleep(25); } }
module.exports = { build, makeWorld, fakeFirebase, fakeWallet, loadPage, closeAll, sleep, until, H, routes, SRV };
