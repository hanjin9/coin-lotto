#!/usr/bin/env node
/**
 * COIN LOTTO 원클릭 배포 — 「배포값.env」 한 장으로 서버·DB 규칙·비밀값·화면(PWA)·호스팅까지.
 *
 *   node deploy/deploy.js --dry-run      점검만. 외부에 아무것도 하지 않는다 (값 검증 + 설정 파일 미리보기 + 화면 빌드)
 *   node deploy/deploy.js                실제 배포
 *   node deploy/deploy.js --only client  화면만 다시 빌드·업로드 (server | client)
 *   옵션: --values <파일>  (기본: deploy/배포값.env)
 *
 * 안전 장치
 *   - 값 검증 실패 시 아무것도 바꾸지 않고 멈춘다 (주소 체크섬까지 확인).
 *   - SERIAL_SALT 는 Firebase 에 이미 있으면 절대 덮어쓰지 않는다. 파일 값과 다르면 멈춘다.
 *   - 비밀값은 임시 파일(권한 600)로만 전달하고 즉시 지운다. 화면·로그에 값을 출력하지 않는다.
 *   - 배포 후 서버에 실제로 물어봐서(publicApi.state) 수신 지갑이 배포값과 같은지 확인한다.
 */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { spawnSync } = require('child_process');

const S2S3 = path.resolve(__dirname, '..');
const SERVER = path.join(S2S3, 'server'), FUNCS = path.join(SERVER, 'functions'), CLIENT = path.join(S2S3, 'client');
const argv = process.argv.slice(2);
const flag = (k) => argv.includes(k);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const DRY = flag('--dry-run'), ONLY = opt('--only', 'all');
const VALUES = path.resolve(opt('--values', path.join(__dirname, '배포값.env')));
const FIREBASE_TOOLS = 'firebase-tools@13';

let step = 0;
const say = (m) => console.log(m);
const head = (m) => say(`\n[${++step}] ${m}`);
const ok = (m) => say('   ✔ ' + m);
const warn = (m) => say('   ⚠ ' + m);
function fail(m) { console.error('\n✖ 멈춤: ' + m + '\n   (아무것도 바꾸지 않았거나, 바뀐 단계까지는 위에 ✔ 로 표시돼 있습니다)'); process.exit(1); }

// ── 값 파일 ──
function parseEnv(text) {
  const o = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !/^\s*#/.test(line)) o[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return o;
}
function writeBack(key, value) {
  const t = fs.readFileSync(VALUES, 'utf8');
  const re = new RegExp('^(\\s*' + key + '\\s*=).*$', 'm');
  fs.writeFileSync(VALUES, re.test(t) ? t.replace(re, '$1' + value) : t + '\n' + key + '=' + value + '\n', { mode: 0o600 });
}

function validate(v) {
  const U = require(path.join(FUNCS, 'src/util'));
  const errs = [], warns = [];
  const need = (k, why) => { if (!v[k]) errs.push(k + ' 가 비어 있습니다 — ' + why); };
  need('FIREBASE_PROJECT_ID', '결정 ③ Firebase 프로젝트 ID');
  need('TREASURY_EVM', '결정 ④ WLD·USDT 수신 지갑(Optimism)');
  need('TREASURY_XRP', '결정 ④ XRP 개인 지갑');
  need('OWNER_EMAIL', '결정 ⑤ 최초 오너 이메일');
  if (!v.ALCHEMY_KEY && !v.OP_RPC_URL) errs.push('ALCHEMY_KEY(또는 OP_RPC_URL) 가 비어 있습니다 — 입금 확인에 필요');
  if (v.FIREBASE_PROJECT_ID && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(v.FIREBASE_PROJECT_ID)) errs.push('FIREBASE_PROJECT_ID 형식 오류 (소문자·숫자·하이픈 6~30자)');
  if (v.TREASURY_EVM) { try { U.normEvm(v.TREASURY_EVM); if (/^0x0{40}$/i.test(v.TREASURY_EVM)) errs.push('TREASURY_EVM 이 0 주소입니다'); } catch (e) { errs.push('TREASURY_EVM: ' + e.message); } }
  if (v.TREASURY_XRP) { try { U.normXrp(v.TREASURY_XRP); } catch (e) { errs.push('TREASURY_XRP: ' + e.message); } }
  if (v.OWNER_EMAIL && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.OWNER_EMAIL)) errs.push('OWNER_EMAIL 형식 오류');
  const q = Number(v.DRAW_QUORUM || 2);
  if (!Number.isInteger(q) || q < 1 || q > 5) errs.push('DRAW_QUORUM 은 1~5 정수');
  else if (q === 1) warns.push('DRAW_QUORUM=1 — 관리자 한 사람이 혼자 당첨번호를 확정할 수 있습니다 (2 권장)');
  if (v.ALCHEMY_KEY && !/^[A-Za-z0-9_-]{16,64}$/.test(v.ALCHEMY_KEY)) errs.push('ALCHEMY_KEY 형식이 이상합니다 (키만 넣으세요. 주소 전체는 OP_RPC_URL 에)');
  if (v.OP_RPC_URL && !/^https:\/\//.test(v.OP_RPC_URL)) errs.push('OP_RPC_URL 은 https:// 로 시작해야 합니다');
  if (v.SERIAL_SALT && v.SERIAL_SALT.length < 32) errs.push('SERIAL_SALT 는 32자 이상이어야 합니다 (비워 두면 자동 생성)');
  for (const k of ['ALCHEMY_WEBHOOK_KEY', 'COMMITTER_KEY']) if (!v[k]) v[k] = 'unset';
  if (v.COMMITTER_KEY !== 'unset' && !/^0x[0-9a-fA-F]{64}$/.test(v.COMMITTER_KEY)) errs.push('COMMITTER_KEY 는 0x+64자리 개인키 또는 unset');
  const H = (v.HOSTING || 'firebase').toLowerCase();
  if (!['firebase', 'vercel', 'none'].includes(H)) errs.push('HOSTING 은 firebase · vercel · none 중 하나');
  if (H === 'vercel' && !v.VERCEL_TOKEN) warns.push('HOSTING=vercel 인데 VERCEL_TOKEN 이 없습니다 — 화면은 빌드만 하고 업로드는 건너뜁니다');
  if (v.GOOGLE_APPLICATION_CREDENTIALS && !fs.existsSync(v.GOOGLE_APPLICATION_CREDENTIALS)) errs.push('GOOGLE_APPLICATION_CREDENTIALS 파일이 없습니다: ' + v.GOOGLE_APPLICATION_CREDENTIALS);
  if (v.TREASURY_EVM && v.COMMITTER_KEY !== 'unset') warns.push('COMMITTER_KEY 사용 — 가스비만 든 전용 지갑인지 확인하세요 (수신 지갑 키를 넣으면 안 됩니다)');
  return { errs, warns, hosting: H, quorum: q };
}

// ── firebase CLI ──
function fb(args, o = {}) {
  const env = Object.assign({}, process.env, o.env || {});
  const r = spawnSync('npx', ['-y', FIREBASE_TOOLS].concat(args), { cwd: o.cwd || SERVER, env, encoding: 'utf8', stdio: o.inherit ? 'inherit' : 'pipe', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) fail('firebase 도구 실행 실패: ' + r.error.message);
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
function fbJson(args, o) {
  const r = fb(args.concat(['--json']), o);
  let j = null; try { j = JSON.parse(r.out); } catch (e) { /* 아래에서 처리 */ }
  return { code: r.code, j, raw: r.out || r.err };
}
function secretSet(name, value, env) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cl-sec-')), 'v');
  fs.writeFileSync(tmp, value, { mode: 0o600 });
  try {
    const r = fb(['functions:secrets:set', name, '--data-file', tmp, '--project', env.P, '--force', '--non-interactive'], { env: env.E });
    if (r.code !== 0) fail(name + ' 비밀값 등록 실패: ' + (r.err || r.out).split('\n').slice(-3).join(' '));
  } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
}
function secretGet(name, env) {
  const r = fb(['functions:secrets:access', name, '--project', env.P], { env: env.E });
  return r.code === 0 ? r.out.split('\n').pop().trim() : null;
}

// ── 생성물 ──
function serverEnvText(v) {
  return ['# deploy.js 가 배포값.env 에서 만든 파일 — 직접 고치지 말고 배포값.env 를 고친 뒤 다시 배포', 'TREASURY_EVM=' + v.TREASURY_EVM, 'TREASURY_XRP=' + v.TREASURY_XRP,
    'OWNER_EMAIL=' + v.OWNER_EMAIL, 'DRAW_QUORUM=' + (v.DRAW_QUORUM || 2), 'XRPL_RPC_URL=' + (v.XRPL_RPC_URL || 'https://xrplcluster.com'),
    'WORLD_CHAIN=' + ((v.WORLD_CHAIN || 'on').toLowerCase() === 'off' ? 'off' : 'on')]
    .concat(v.WLD_ADDRESS ? ['WLD_ADDRESS=' + v.WLD_ADDRESS] : []).concat(v.USDT_ADDRESS ? ['USDT_ADDRESS=' + v.USDT_ADDRESS] : []).join('\n') + '\n';
}
function clientConfigText(v, sdk) {
  const cfg = { serverMode: true, firebase: { apiKey: sdk.apiKey, authDomain: sdk.authDomain, projectId: sdk.projectId, appId: sdk.appId },
    region: 'asia-northeast3', chainId: Number(v.CHAIN_ID || 10) };
  return '/* deploy.js 가 배포값.env 로 만든 화면 설정 */\nwindow.CL_CONFIG = ' + JSON.stringify(cfg, null, 2) + ';\n';
}
function hostingConfig(dist) {
  const vj = JSON.parse(fs.readFileSync(path.join(dist, 'vercel.json'), 'utf8'));
  const toGlob = (src) => src === '/(.*)' ? '**' : src === '/' ? '/' : src.replace('/(index|admin|offline).html', '/@(index|admin|offline).html').replace('/(.*).webmanifest', '**/*.webmanifest').replace('/icons/(.*)', '/icons/**');
  return { hosting: { public: 'hosting-dist', ignore: ['vercel.json', '_headers'], cleanUrls: false,   /* Firebase 는 프로젝트 폴더 안만 올리므로 server/hosting-dist 로 복사해서 올림 */
    headers: vj.headers.map(h => ({ source: toGlob(h.source), headers: h.headers })) } };
}
function buildClient(cfgText, out) {
  const cfgFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cl-cfg-')), 'config.js');
  fs.writeFileSync(cfgFile, cfgText);
  if (!fs.existsSync(path.join(CLIENT, 'node_modules'))) { const i = spawnSync('npm', ['ci', '--silent'], { cwd: CLIENT, stdio: 'inherit' }); if (i.status !== 0) fail('화면 빌드 도구 설치 실패'); }
  const r = spawnSync(process.execPath, [path.join(CLIENT, 'build.js'), '--config', cfgFile, '--out', out], { encoding: 'utf8' });
  fs.rmSync(path.dirname(cfgFile), { recursive: true, force: true });
  if (r.status !== 0) fail('화면 빌드 실패: ' + (r.stderr || r.stdout));
  return r.stdout.trim().split('\n').pop().trim();
}
async function callPublic(P, action) {
  const url = process.env.CL_DEPLOY_PUBLIC_URL || `https://asia-northeast3-${P}.cloudfunctions.net/publicApi`;   /* 환경변수는 시험용 */
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { action, data: {} } }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + JSON.stringify(j).slice(0, 200));
  return j.result;
}

async function main() {
  say('COIN LOTTO 배포 ' + (DRY ? '— 점검 모드(--dry-run): 외부에 아무것도 하지 않습니다' : '— 실제 배포') + (ONLY !== 'all' ? ' · 범위: ' + ONLY : ''));

  head('배포값 읽기·검증');
  if (!fs.existsSync(VALUES)) fail('배포값 파일이 없습니다: ' + VALUES + '\n   deploy/배포값.example.env 를 배포값.env 로 복사해서 채우세요');
  const v = parseEnv(fs.readFileSync(VALUES, 'utf8'));
  const chk = validate(v);
  chk.warns.forEach(warn);
  if (chk.errs.length) fail('배포값을 고쳐 주세요:\n   - ' + chk.errs.join('\n   - '));
  if (!v.OP_RPC_URL) v.OP_RPC_URL = 'https://opt-mainnet.g.alchemy.com/v2/' + v.ALCHEMY_KEY;
  const P = v.FIREBASE_PROJECT_ID;
  ok(`프로젝트 ${P} · EVM ${v.TREASURY_EVM.slice(0, 6)}…${v.TREASURY_EVM.slice(-4)} · XRP ${v.TREASURY_XRP.slice(0, 5)}…${v.TREASURY_XRP.slice(-4)} · 오너 ${v.OWNER_EMAIL} · 정족수 ${chk.quorum} · 호스팅 ${chk.hosting}`);

  if (!v.SERIAL_SALT) {
    if (DRY) ok('SERIAL_SALT 비어 있음 → 실제 배포 때 64자리 무작위 값을 만들어 배포값.env 에 적습니다 (Firebase 에 이미 있으면 그 값을 유지)');
    else v.SERIAL_SALT = null;   // 아래 비밀값 단계에서 Firebase 확인 후 결정
  }

  const E = { env: v.GOOGLE_APPLICATION_CREDENTIALS ? { GOOGLE_APPLICATION_CREDENTIALS: path.resolve(v.GOOGLE_APPLICATION_CREDENTIALS) } : {} };
  const ctx = { P, E: E.env };

  if (DRY) {
    head('서버 설정 미리보기 (파일로 쓰지 않음)');
    say(serverEnvText(v).split('\n').filter(Boolean).map(l => '     ' + l).join('\n'));
    ok('비밀값 4개 등록 예정: OP_RPC_URL · SERIAL_SALT · ALCHEMY_WEBHOOK_KEY(' + (v.ALCHEMY_WEBHOOK_KEY === 'unset' ? '미사용' : '사용') + ') · COMMITTER_KEY(' + (v.COMMITTER_KEY === 'unset' ? '미사용' : '사용') + ')');
    head('화면(PWA) 시험 빌드');
    const sdk = { apiKey: v.FIREBASE_API_KEY || 'DRYRUN_API_KEY', authDomain: v.FIREBASE_AUTH_DOMAIN || P + '.firebaseapp.com', projectId: P, appId: v.FIREBASE_APP_ID || '1:0:web:dryrun' };
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-dist-dry-'));
    ok(buildClient(clientConfigText(v, sdk), out) + ' (' + out + ')');
    if (chk.hosting === 'firebase') ok('호스팅 설정 생성 확인: 헤더 ' + hostingConfig(out).hosting.headers.length + '개 규칙');
    say('\n✔ 점검 통과 — 이대로 실제 배포할 수 있습니다:  node deploy/deploy.js');
    return;
  }

  head('Firebase 로그인·프로젝트 확인');
  const pl = fbJson(['projects:list'], { env: E.env });
  if (pl.code !== 0 || !pl.j) fail('Firebase 로그인이 필요합니다.\n   이 컴퓨터에서 한 번:  npx -y ' + FIREBASE_TOOLS + ' login --no-localhost\n   (또는 배포값.env 의 GOOGLE_APPLICATION_CREDENTIALS 에 서비스 계정 JSON 경로)');
  const projects = (pl.j.result || []).map(p => p.projectId);
  if (!projects.includes(P)) fail(`로그인한 계정에서 프로젝트 ${P} 를 찾을 수 없습니다. 의뢰인 계정으로 로그인했는지, 프로젝트 ID 가 맞는지 확인하세요`);
  ok('프로젝트 접근 확인');

  // 웹 앱 식별값
  let sdk = { apiKey: v.FIREBASE_API_KEY, authDomain: v.FIREBASE_AUTH_DOMAIN || P + '.firebaseapp.com', projectId: P, appId: v.FIREBASE_APP_ID };
  if (ONLY !== 'server' && (!sdk.apiKey || !sdk.appId)) {
    head('웹 앱 식별값 가져오기');
    let apps = fbJson(['apps:list', 'WEB', '--project', P], { env: E.env });
    let app = ((apps.j && apps.j.result) || [])[0];
    if (!app) {
      const c = fbJson(['apps:create', 'WEB', 'COIN LOTTO', '--project', P], { env: E.env });
      if (c.code !== 0) fail('웹 앱 생성 실패: ' + c.raw.slice(-300));
      app = c.j.result; ok('웹 앱 새로 만듦: ' + app.appId);
    }
    const sc = fbJson(['apps:sdkconfig', 'WEB', app.appId, '--project', P], { env: E.env });
    const r = sc.j && sc.j.result;
    const conf = (r && (r.sdkConfig || (r.fileContents && JSON.parse((/\{[\s\S]*\}/.exec(r.fileContents) || ['{}'])[0])))) || null;
    if (!conf || !conf.apiKey) fail('웹 앱 식별값을 읽지 못했습니다: ' + (sc.raw || '').slice(-300));
    sdk = { apiKey: conf.apiKey, authDomain: conf.authDomain, projectId: conf.projectId || P, appId: conf.appId };
    writeBack('FIREBASE_API_KEY', sdk.apiKey); writeBack('FIREBASE_APP_ID', sdk.appId); writeBack('FIREBASE_AUTH_DOMAIN', sdk.authDomain);
    ok('식별값 확인 (배포값.env 에 기록)');
  }

  if (ONLY === 'all' || ONLY === 'server') {
    head('실시간 DB 확인');
    const dl = fbJson(['database:instances:list', '--project', P], { env: E.env });
    const inst = ((dl.j && dl.j.result) || []);
    if (!inst.length) {
      const c = fb(['database:instances:create', P + '-default-rtdb', '--location', 'asia-southeast1', '--project', P], { env: E.env });
      if (c.code !== 0) fail('실시간 DB 생성 실패 — 콘솔에서 Realtime Database → 데이터베이스 만들기(잠금 모드)를 한 번 눌러 주세요: ' + (c.err || c.out).slice(-200));
      ok('실시간 DB 생성 (싱가포르, 잠금 규칙은 다음 단계에서 배포)');
    } else ok('실시간 DB 있음: ' + inst.map(i => i.name || i.instance).join(', '));

    head('서버 설정 파일 쓰기');
    fs.writeFileSync(path.join(SERVER, '.firebaserc'), JSON.stringify({ projects: { default: P } }, null, 2) + '\n');
    fs.writeFileSync(path.join(FUNCS, '.env'), serverEnvText(v));
    ok('server/.firebaserc · server/functions/.env (둘 다 저장소 제외 파일)');
    if (!fs.existsSync(path.join(FUNCS, 'node_modules'))) { const i = spawnSync('npm', ['ci', '--silent'], { cwd: FUNCS, stdio: 'inherit' }); if (i.status !== 0) fail('서버 의존성 설치 실패'); }

    head('비밀값 등록');
    const curSalt = secretGet('SERIAL_SALT', ctx);
    if (curSalt) {
      if (v.SERIAL_SALT && v.SERIAL_SALT !== curSalt) fail('Firebase 의 SERIAL_SALT 가 배포값.env 와 다릅니다. 이미 발급된 시리얼이 있을 수 있어 덮어쓰지 않습니다.\n   배포값.env 의 SERIAL_SALT 를 비우면 기존 값을 그대로 씁니다');
      if (!v.SERIAL_SALT) writeBack('SERIAL_SALT', curSalt);
      ok('SERIAL_SALT — 기존 값 유지 (덮어쓰지 않음)');
    } else {
      if (!v.SERIAL_SALT) { v.SERIAL_SALT = crypto.randomBytes(32).toString('hex'); writeBack('SERIAL_SALT', v.SERIAL_SALT); ok('SERIAL_SALT 새로 생성 → 배포값.env 에 기록 (⚠ 비밀번호 관리자에 사본 보관)'); }
      secretSet('SERIAL_SALT', v.SERIAL_SALT, ctx); ok('SERIAL_SALT 등록');
    }
    for (const k of ['OP_RPC_URL', 'ALCHEMY_WEBHOOK_KEY', 'COMMITTER_KEY']) {
      if (secretGet(k, ctx) === v[k]) { ok(k + ' — 같은 값이 이미 있음'); continue; }
      secretSet(k, v[k], ctx); ok(k + ' 등록');
    }

    head('서버 배포 (함수 7개 + DB 보안 규칙)');
    const d = fb(['deploy', '--only', 'functions,database', '--project', P, '--force', '--non-interactive'], { env: E.env, inherit: true });
    if (d.code !== 0) fail('서버 배포 실패 — 위 로그의 마지막 오류를 확인하세요 (흔한 원인: Blaze 요금제 미전환, API 활성화 대기 1~2분 후 재시도)');
    ok('서버 배포 완료');

    head('배포된 서버에 직접 물어보기');
    try {
      const st = await callPublic(P, 'state');
      const c = (st && st.config) || {};
      if (String(c.treasuryEvm).toLowerCase() !== v.TREASURY_EVM.toLowerCase() || c.treasuryXrp !== v.TREASURY_XRP) fail('서버가 알려 주는 수신 지갑이 배포값과 다릅니다! 서버: ' + c.treasuryEvm + ' / ' + c.treasuryXrp);
      ok(`응답 정상 · 회차 ${st.round && (st.round.saleRound || st.round.round || '')} · 수신 지갑 일치 · 소수점 자릿수 ${JSON.stringify((c.policy || {}).decimals || {})}`);
    } catch (e) { warn('서버 응답 확인 실패(배포 직후 1~2분은 정상) — 잠시 뒤 다시: node deploy/deploy.js --only client 전에 브라우저로 확인. ' + e.message); }
  }

  if (ONLY === 'all' || ONLY === 'client') {
    head('화면(PWA) 빌드 — 서버 연결 모드');
    const dist = path.join(CLIENT, 'dist');
    fs.rmSync(dist, { recursive: true, force: true });
    ok(buildClient(clientConfigText(v, sdk), dist));

    if (chk.hosting === 'firebase') {
      head('화면 올리기 — Firebase 호스팅');
      const hc = path.join(SERVER, 'firebase.hosting.json');
      fs.writeFileSync(hc, JSON.stringify(hostingConfig(dist), null, 2));
      fs.rmSync(path.join(SERVER, 'hosting-dist'), { recursive: true, force: true });
      fs.cpSync(dist, path.join(SERVER, 'hosting-dist'), { recursive: true });
      const d = fb(['deploy', '--only', 'hosting', '--config', 'firebase.hosting.json', '--project', P, '--non-interactive'], { env: E.env, inherit: true });
      if (d.code !== 0) fail('호스팅 배포 실패');
      ok(`주소: https://${P}.web.app  ·  관리자: https://${P}.web.app/admin.html  (로그인 도메인 자동 승인)`);
    } else if (chk.hosting === 'vercel' && v.VERCEL_TOKEN) {
      head('화면 올리기 — Vercel');
      const stage = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cl-vc-')), v.VERCEL_PROJECT || 'coin-lotto');
      fs.cpSync(dist, stage, { recursive: true });
      const r = spawnSync('npx', ['-y', 'vercel@latest', 'deploy', stage, '--prod', '--yes', '--token', v.VERCEL_TOKEN], { encoding: 'utf8' });
      if (r.status !== 0) fail('Vercel 배포 실패: ' + (r.stderr || '').slice(-400));
      const url = (r.stdout || '').trim().split('\n').pop();
      ok('주소: ' + url + '   ⚠ 이 도메인(과 연결한 실제 도메인)을 Firebase 콘솔 → Authentication → 설정 → 승인된 도메인에 추가해야 로그인이 됩니다');
    } else ok('화면은 ' + dist + ' 에 빌드만 했습니다 (호스팅 업로드 생략)');
  }

  say('\n✔ 배포 끝. 다음 할 일 (사람만 할 수 있는 것):');
  say('   1. ' + v.OWNER_EMAIL + ' 로 admin.html 에서 계정 만들기 → 인증 메일 링크 클릭 → [최초 오너 설정]');
  say('   2. [관리자·설정] 탭에서 두 번째 관리자 추가 (당첨번호 2인 확정용)');
  say('   3. 소액 점검: WLD 1개 · XRP 1개(태그 포함) 송금 → 응모권 발급 확인 (docs/01_배포_가이드.md 6장)');
  say('   ※ 배포값.env 는 비밀값이 들어 있습니다. 비밀번호 관리자에 사본을 두세요.');
}
main().catch((e) => fail(e && e.stack || String(e)));
