/* ══════════════════════════════════════════════════════════════
   COIN LOTTO 클라이언트 공용 모듈 (index.html · admin.html 공통)
   - Firebase 인증·서버 호출  - 지갑(EIP-1193) 연동  - 금고 컨트랙트 호출 인코딩
   설정은 config.js 의 window.CL_CONFIG 한 곳에서만 한다.
══════════════════════════════════════════════════════════════ */
(function (g) {
  'use strict';
  var CFG = g.CL_CONFIG || {};
  var FB = CFG.firebase || {};
  var SDK = 'https://www.gstatic.com/firebasejs/10.12.0/';
  var CL = {
    cfg: CFG,
    /** 서버 모드: 설정이 채워져 있을 때만 켜진다. 꺼져 있으면 화면은 기기 단독(데모) 모드로 동작한다. */
    enabled: !!(CFG.serverMode && FB.apiKey && String(FB.apiKey).indexOf('YOUR_') !== 0 && FB.projectId),
    user: null, auth: null, fn: null, _ready: null, _subs: []
  };

  /* ───────── 기본 도구 ───────── */
  CL.esc = function (s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); };
  CL.short = function (a, n) { a = String(a || ''); n = n || 6; return a.length > n * 2 + 3 ? a.slice(0, n + 2) + '…' + a.slice(-n) : a; };
  CL.kst = function (ms, withSec) {
    if (!ms) return '-';
    var d = new Date(Number(ms) + 9 * 3600e3), p = function (x) { return String(x).padStart(2, '0'); };
    var day = ['일', '월', '화', '수', '목', '금', '토'][d.getUTCDay()];
    return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '(' + day + ') ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + (withSec ? ':' + p(d.getUTCSeconds()) : '');
  };
  CL.copy = function (text) {
    text = String(text);
    try { if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return CL._copyFallback(text); }); } catch (e) {}
    return Promise.resolve(CL._copyFallback(text));
  };
  CL._copyFallback = function (text) {
    try { var t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); var ok = document.execCommand('copy'); document.body.removeChild(t); return ok; } catch (e) { return false; }
  };
  CL.download = function (filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8;' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); try { URL.revokeObjectURL(a.href); } catch (e) {} }, 400);
  };
  CL.txUrl = function (coin, hash) {
    if (!hash) return '';
    return coin === 'XRP' ? 'https://xrpscan.com/tx/' + hash : 'https://optimistic.etherscan.io/tx/' + hash;
  };

  /* ───────── Firebase ───────── */
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = function () { res(); }; s.onerror = function () { rej(new Error('필수 구성요소를 불러오지 못했습니다 — 인터넷 연결을 확인하세요')); };
      document.head.appendChild(s);
    });
  }
  CL.init = function () {
    if (CL._ready) return CL._ready;
    if (!CL.enabled) return (CL._ready = Promise.reject(new Error('서버 모드가 설정되지 않았습니다 (config.js)')));
    var have = g.firebase && g.firebase.auth && g.firebase.app && g.firebase.functions;
    var sdk = have ? Promise.resolve() : loadScript(SDK + 'firebase-app-compat.js').then(function () {
      return Promise.all([loadScript(SDK + 'firebase-auth-compat.js'), loadScript(SDK + 'firebase-functions-compat.js')]);
    });
    CL._ready = sdk.then(function () {
      if (!g.firebase.apps.length) g.firebase.initializeApp(FB);
      CL.auth = g.firebase.auth();
      CL.fn = g.firebase.app().functions(CFG.region || 'asia-northeast3');
      return new Promise(function (res) {
        var first = true;
        CL.auth.onAuthStateChanged(function (u) {
          CL.user = u || null;
          CL._subs.forEach(function (f) { try { f(CL.user); } catch (e) { try { console.error(e); } catch (e2) {} } });
          if (first) { first = false; res(); }
        });
      });
    });
    CL._ready.catch(function () { CL._ready = null; });      // 실패하면 다음 호출에서 다시 시도
    return CL._ready;
  };
  /** 로그인 상태가 바뀔 때마다 호출된다 (등록 즉시 현재 상태로도 한 번). */
  CL.onUser = function (f) { CL._subs.push(f); if (CL.auth) { try { f(CL.user); } catch (e) {} } };

  var AUTH_ERR = {
    'auth/invalid-email': '이메일 형식이 올바르지 않습니다',
    'auth/user-not-found': '이메일 또는 비밀번호가 올바르지 않습니다',
    'auth/wrong-password': '이메일 또는 비밀번호가 올바르지 않습니다',
    'auth/invalid-credential': '이메일 또는 비밀번호가 올바르지 않습니다',
    'auth/invalid-login-credentials': '이메일 또는 비밀번호가 올바르지 않습니다',
    'auth/email-already-in-use': '이미 가입된 이메일입니다 — 로그인해 주세요',
    'auth/weak-password': '비밀번호는 6자 이상이어야 합니다',
    'auth/missing-password': '비밀번호를 입력하세요',
    'auth/too-many-requests': '시도가 너무 많습니다 — 잠시 후 다시 시도하세요',
    'auth/network-request-failed': '네트워크 오류 — 인터넷 연결을 확인하세요',
    'auth/user-disabled': '사용이 중지된 계정입니다',
    'auth/requires-recent-login': '보안을 위해 다시 로그인한 뒤 시도하세요'
  };
  CL.errMsg = function (e) {
    if (!e) return '알 수 없는 오류';
    if (e.code && AUTH_ERR[e.code]) return AUTH_ERR[e.code];
    if (e.code === 4001 || e.code === 'ACTION_REJECTED') return '지갑에서 요청을 취소했습니다';
    var m = String(e.message || e);
    if (/^internal$/i.test(m) || e.code === 'functions/internal') return '서버 오류가 발생했습니다. 잠시 후 다시 시도하세요';
    if (e.code === 'functions/unavailable' || e.code === 'functions/deadline-exceeded') return '서버 응답이 늦습니다 — 잠시 후 다시 시도하세요';
    return m.replace(/^Firebase: /, '').replace(/\s*\((auth|functions)\/[^)]+\)\.?$/, '');
  };

  /** 서버 호출: kind = 'user' | 'public' | 'admin' */
  CL.call = function (kind, action, data) {
    return CL.init().then(function () { return CL.fn.httpsCallable(kind + 'Api')({ action: action, data: data || {} }); })
      .then(function (r) { return r.data; });
  };
  CL.signIn = function (email, pw) { return CL.init().then(function () { return CL.auth.signInWithEmailAndPassword(String(email).trim(), pw); }); };
  CL.signUp = function (email, pw) {
    return CL.init().then(function () { return CL.auth.createUserWithEmailAndPassword(String(email).trim(), pw); })
      .then(function (c) { try { c.user.sendEmailVerification(); } catch (e) {} return c; });
  };
  CL.resetPassword = function (email) { return CL.init().then(function () { return CL.auth.sendPasswordResetEmail(String(email).trim()); }); };
  CL.signOut = function () { return CL.init().then(function () { return CL.auth.signOut(); }); };
  CL.sendVerification = function () { return CL.user ? CL.user.sendEmailVerification() : Promise.reject(new Error('로그인이 필요합니다')); };
  /** 관리자 역할(커스텀 클레임). refresh=true면 서버에서 새 토큰을 받아온다. */
  CL.role = function (refresh) {
    if (!CL.user) return Promise.resolve(null);
    return CL.user.getIdTokenResult(!!refresh).then(function (t) { return (t.claims && t.claims.role) || null; });
  };

  /* ───────── 지갑 (메타마스크 등 EIP-1193) ───────── */
  var OPTIMISM = { chainId: '0xa', chainName: 'OP Mainnet', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://mainnet.optimism.io'], blockExplorerUrls: ['https://optimistic.etherscan.io'] };
  function utf8Hex(s) { var b = new TextEncoder().encode(s), h = '0x'; for (var i = 0; i < b.length; i++) h += b[i].toString(16).padStart(2, '0'); return h; }
  CL.wallet = {
    has: function () { return !!g.ethereum; },
    /** 휴대폰 일반 브라우저에는 지갑이 없다 → 메타마스크 앱 안의 브라우저로 이 페이지를 여는 링크 */
    deepLink: function () { return 'https://metamask.app.link/dapp/' + location.host + location.pathname + location.search; },
    connect: function () {
      if (!g.ethereum) return Promise.reject(new Error('지갑을 찾을 수 없습니다 — 메타마스크 앱의 브라우저에서 열어 주세요'));
      return g.ethereum.request({ method: 'eth_requestAccounts' }).then(function (a) { if (!a || !a[0]) throw new Error('지갑 계정을 선택하세요'); return String(a[0]).toLowerCase(); });
    },
    chainHex: function () { return '0x' + Number(CFG.chainId || 10).toString(16); },
    ensureChain: function () {
      var want = CL.wallet.chainHex();
      return g.ethereum.request({ method: 'eth_chainId' }).then(function (cur) {
        if (String(cur).toLowerCase() === want) return true;
        return g.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] }).catch(function (e) {
          if (e && (e.code === 4902 || /unrecognized|not been added/i.test(String(e.message))) && want === '0xa') return g.ethereum.request({ method: 'wallet_addEthereumChain', params: [OPTIMISM] });
          throw e;
        }).then(function () { return true; });
      });
    },
    sign: function (message, address) { return g.ethereum.request({ method: 'personal_sign', params: [utf8Hex(message), address] }); },
    send: function (from, to, data) { return CL.wallet.ensureChain().then(function () { return g.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: from, to: to, data: data }] }); }); }
  };
  CL._utf8Hex = utf8Hex;

  /* ───────── 금고 컨트랙트 호출 인코딩 (외부 라이브러리 없이) ───────── */
  var SEL = { commitEntries: '0x103ee101', finalizeDraw: '0x3acae650', publishRoot: '0x1e84f718', cancelRoot: '0x2fffda72', claim: '0x1f2e9764',
              releaseExpired: '0x630a2a97', pause: '0x8456cb59', unpause: '0x3f4ba83a', transfer: '0xa9059cbb' };
  function word(v) {
    var b = typeof v === 'bigint' ? v : BigInt(v);          // 10진 문자열·숫자·0x 16진 모두 허용
    if (b < 0n || b >= (1n << 256n)) throw new Error('값이 범위를 벗어났습니다');
    return b.toString(16).padStart(64, '0');
  }
  function addr(a) { if (!/^0x[0-9a-fA-F]{40}$/.test(String(a))) throw new Error('주소 형식이 올바르지 않습니다'); return String(a).slice(2).toLowerCase().padStart(64, '0'); }
  function b32(h) { if (!/^0x[0-9a-fA-F]{64}$/.test(String(h))) throw new Error('32바이트 값 형식이 올바르지 않습니다'); return String(h).slice(2).toLowerCase(); }
  CL.abi = {
    commitEntries: function (round, root, count) { return SEL.commitEntries + word(round) + b32(root) + word(count); },
    finalizeDraw: function (round, nums, bonus) { if (!nums || nums.length !== 6) throw new Error('번호 6개가 필요합니다'); return SEL.finalizeDraw + word(round) + nums.map(word).join('') + word(bonus); },
    publishRoot: function (round, token, root, total, deadlineSec) { return SEL.publishRoot + word(round) + addr(token) + b32(root) + word(total) + word(deadlineSec); },
    cancelRoot: function (round, token) { return SEL.cancelRoot + word(round) + addr(token); },
    releaseExpired: function (round, token) { return SEL.releaseExpired + word(round) + addr(token); },
    claim: function (round, token, index, account, amount, proof) {
      proof = proof || [];
      return SEL.claim + word(round) + addr(token) + word(index) + addr(account) + word(amount) + word(192) + word(proof.length) + proof.map(b32).join('');
    },
    pause: function () { return SEL.pause; },
    unpause: function () { return SEL.unpause; },
    transfer: function (to, amount) { return SEL.transfer + addr(to) + word(amount); }
  };
  /** 최소단위 → 사람이 읽는 수량 (예: '15000000000000000000', 18 → '15') */
  CL.fromAtomic = function (atomic, decimals) {
    var a = BigInt(atomic), u = 10n ** BigInt(decimals), w = a / u, f = (a % u).toString().padStart(decimals, '0').replace(/0+$/, '');
    return w.toString() + (f ? '.' + f : '');
  };

  g.CL = CL;
})(typeof window !== 'undefined' ? window : globalThis);
