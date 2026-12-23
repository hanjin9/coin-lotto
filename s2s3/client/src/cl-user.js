/* ══════════════════════════════════════════════════════════════
   COIN LOTTO 고객 화면 ↔ 서버 연동 (index.html 끝에 붙는다)
   - 두 모드 공통: 구입 화면 QR·주소 복사를 선택한 코인에 맞게 수정
   - 서버 모드   : 로그인·지갑 등록·입금 안내·번호 접수·당첨 조회·청구를 서버로 연결하고
                   기기 단독(데모) 로직은 모두 끈다
   기존 화면 코드는 건드리지 않고 전역 함수를 감싸는 방식이라, 이 블록을 빼면 원래대로 돌아간다.
══════════════════════════════════════════════════════════════ */
(function (g) {
  'use strict';
  var CL = g.CL, d = document;
  if (!CL) return;                                        // 아주 오래된 브라우저: 공용 모듈을 읽지 못함 → 기존 화면 그대로
  var $ = function (id) { return d.getElementById(id); }, esc = CL.esc;
  var SV = g.CLUser = { on: CL.enabled, state: null, pub: null, _sync: null, lastCert: null, signup: false };
  function toast(m) { try { g.showToast(m); } catch (e) {} }
  function val(id) { var el = $(id); return el ? String(el.value || '').trim() : ''; }
  function safe(name) { try { if (typeof g[name] === 'function') g[name](); } catch (e) {} }
  function ready(fn) { if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', fn); else fn(); }
  var COIN_ICO = { WLD: '🌐', XRP: '💧', USDT: '💵' };

  /* ════════ 두 모드 공통: 구입 화면 ════════ */
  function curCoin() { return g.selectedCoin || 'WLD'; }
  function depositAddr() { var c = g.COINS && g.COINS[curCoin()]; return c ? String(c.wallet || '') : ''; }
  function isPlaceholder(a) { return !a || /X{6,}/.test(a) || /YOUR_|여기에/.test(a); }
  function renderDepositQr() {
    var box = $('depositQr'), cap = $('depositQrCap'); if (!box) return;
    var coin = curCoin(), addr = depositAddr();
    if (isPlaceholder(addr)) {
      box.innerHTML = '<div style="font-size:12px;color:#888;text-align:center;line-height:1.6">' + esc(coin) + '<br>송금 주소<br>미설정</div>';
    } else {
      try {
        var q = g.qrcode(0, 'M'); q.addData(addr); q.make();
        box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
        var svg = box.firstChild; if (svg && svg.style) { svg.style.width = '180px'; svg.style.height = '180px'; svg.style.display = 'block'; }
      } catch (e) { box.innerHTML = '<div style="font-size:52px">📱</div>'; }
    }
    if (cap) cap.textContent = coin === 'XRP' ? '📱 Xaman(XUMM)으로 스캔하여 송금' : '📱 MetaMask · 월드앱으로 스캔하여 송금';
  }
  g.copyAddr = function () {
    var addr = depositAddr(), coin = curCoin();
    if (isPlaceholder(addr)) { toast('⚠️ ' + coin + ' 송금 주소가 아직 설정되지 않았습니다'); return; }
    CL.copy(addr);
    var btn = $('copyBtn');
    if (btn) { btn.textContent = '✅ 복사됨!'; btn.classList.add('done'); setTimeout(function () { btn.textContent = '📋 주소 복사'; btn.classList.remove('done'); }, 2000); }
    toast('✅ ' + coin + ' 송금 주소가 복사됐습니다!');
  };
  var _selectBuyCoin = g.selectBuyCoin;
  g.selectBuyCoin = function () {
    var r = _selectBuyCoin ? _selectBuyCoin.apply(this, arguments) : undefined;
    renderDepositQr(); if (SV.on) renderBuyPanel();
    return r;
  };
  SV.renderDepositQr = renderDepositQr;

  if (!SV.on) {
    /* 기기 단독 모드 = 데모. 입금 확인·정산·지급이 실제로 이뤄지지 않는다는 점을 화면에 밝힌다. */
    ready(function () {
      renderDepositQr();
      if (CL.cfg && CL.cfg.hideDemoBadge) return;
      var b = d.createElement('div'); b.id = 'clDemoBadge';
      b.textContent = 'DEMO · 서버 미연결';
      b.title = '이 화면은 기기 단독(데모) 모드입니다. 입금 확인·정산·지급은 서버 모드에서만 실제로 처리됩니다.';
      b.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:9999;padding:4px 9px;border-radius:99px;font-size:10px;font-weight:800;letter-spacing:.3px;color:#fbbf24;background:rgba(0,0,0,.72);border:1px solid rgba(251,191,36,.55);pointer-events:auto';
      d.body.appendChild(b);
    });
    return;
  }

  /* ════════ 서버 모드 ════════ */
  /* 1) 기기 단독 로직 차단 — 브라우저가 입금을 '확인'하거나 시리얼을 '발급'하는 길을 모두 막는다 */
  g.initFirebase = function () {};
  g.startAllWatchers = function () { toast('ℹ️ 입금은 서버가 자동으로 확인합니다'); };
  g.runDepositCheckBatch = function () { return { confirmed: 0, sms: 0 }; };
  g.checkDepositOnchain = function () { return false; };
  g.startDepositBatchScheduler = function () {};
  g.onCoinReceived = function () {};
  g.issueSerials = function () { return []; };
  g.fbSaveEntry = function () {}; g.fbConfirmEntry = function () {};
  g.openAdmLogin = function () { location.href = 'admin.html'; };
  try { if (g._depositBatchTimer) clearInterval(g._depositBatchTimer); } catch (e) {}
  try { localStorage.removeItem(g.USER_SESSION_KEY || 'coinlotto_user_v1'); } catch (e) {}
  g.currentUser = null;

  /* 2) 화면 캐시: 서버 상태를 기존 화면이 읽는 형식으로 바꿔 넣는다 (기기에는 내 것만 남는다) */
  function iso(ms) { return new Date(ms || Date.now()).toISOString(); }
  function toLocal(st) {
    var out = [], i = 0;
    st.entries.forEach(function (e) {
      if (!e.nums) return;                                 // 번호 미선택 응모권은 계정 카드에서 따로 안내한다
      out.push({ fbKey: e.entryId, idx: ++i, serial: e.serial, nums: e.nums, round: e.round, issuedAt: iso(e.issuedAt), status: 'confirmed',
                 depositConfirmed: true, confirmedAt: iso(e.enteredAt), smsSent: false, wallet: '', phone: '', coinType: e.coin, coinAmount: 1, owner: st.uid, server: true });
    });
    st.queue.forEach(function (q) {
      out.push({ fbKey: 'q_' + q.queueId, queueId: q.queueId, idx: ++i, serial: '', nums: q.nums, round: st.round.saleRound, issuedAt: iso(q.at), status: 'pending',
                 depositConfirmed: false, confirmedAt: null, smsSent: false, wallet: '', phone: '', coinType: q.coin, owner: st.uid, server: true });
    });
    return out;
  }
  function writeCache(list) { try { localStorage.setItem(g.SERIAL_KEY || 'wld_serials_v1', JSON.stringify(list)); } catch (e) {} }
  function countEntered(st) { return st ? st.entries.filter(function (e) { return e.status === 'entered'; }).length : 0; }
  function openIssued(st) { var m = {}; if (st) st.entries.forEach(function (e) { if (!e.nums) m[e.coin] = (m[e.coin] || 0) + 1; }); return m; }
  function rerender() { safe('renderWalletStats'); safe('renderMyPage'); safe('refreshOpenCertStamps'); renderAccountCard(); renderBuyPanel(); }

  SV.sync = function (quiet) {
    if (!CL.user) return Promise.resolve(null);
    if (SV._sync) return SV._sync;
    SV._sync = CL.call('user', 'myState').then(function (st) {
      var before = SV.state; SV.state = st; writeCache(toLocal(st));
      SV.skew = (Number(st.now) || Date.now()) - Date.now();   // 기한 계산은 기기 시계가 아니라 서버 시계 기준
      if (before && before.uid === st.uid) {
        var gained = countEntered(st) - countEntered(before), tickets = st.entries.length - before.entries.length;
        if (gained > 0) toast('✅ 입금 확인! 응모권 ' + gained + '장이 확정됐습니다');
        else if (tickets > 0) toast('✅ 입금 확인! 응모권 ' + tickets + '장 발급 — 번호를 골라 주세요');
      }
      rerender(); return st;
    }).catch(function (e) { if (!quiet) toast('⚠️ ' + CL.errMsg(e)); return null; })
      .then(function (r) { SV._sync = null; return r; });
    return SV._sync;
  };
  setInterval(function () {
    var st = SV.state; if (!CL.user || !st || d.visibilityState !== 'visible') return;
    var waiting = st.queue.length || st.payouts.some(function (p) { return p.status === 'claimed' || p.status === 'approved'; });
    if (waiting || SV._expectDeposit > Date.now()) SV.sync(true);
  }, 20000);

  /* 3) 로그인 */
  function setLoginMode(signup) {
    SV.signup = !!signup;
    var b = $('svLoginBtnText'), l = $('svSignupLink');
    if (b) b.textContent = SV.signup ? '🎉 가입하기' : '🔑 로그인';
    if (l) l.textContent = SV.signup ? '이미 계정이 있어요 — 로그인' : '처음이신가요? 회원가입';
  }
  function patchLoginModal() {
    var tabPhone = $('loginTabPhone'), secPhone = $('loginPhoneSection'), em = $('loginEmailInput');
    if (tabPhone && tabPhone.parentNode) tabPhone.parentNode.style.display = 'none';       // 문자 인증을 쓰지 않으므로 이메일만
    if (secPhone) secPhone.style.display = 'none';
    if (em && !$('loginPwInput')) {
      var pw = d.createElement('input');
      pw.id = 'loginPwInput'; pw.type = 'password'; pw.placeholder = '비밀번호 (6자 이상)'; pw.autocomplete = 'current-password';
      pw.style.cssText = em.style.cssText; pw.onkeydown = function (e) { if (e.key === 'Enter') g.doUserLogin(); };
      em.parentNode.appendChild(pw);
      var links = d.createElement('div');
      links.style.cssText = 'display:flex;justify-content:space-between;gap:8px;font-size:12.5px;margin:2px 2px 12px';
      links.innerHTML = '<a id="svSignupLink" href="#" style="color:#ffd700;font-weight:700;text-decoration:none"></a><a id="svResetLink" href="#" style="color:rgba(255,255,255,.55);text-decoration:none">비밀번호 재설정</a>';
      em.parentNode.appendChild(links);
      $('svSignupLink').onclick = function (e) { e.preventDefault(); setLoginMode(!SV.signup); };
      $('svResetLink').onclick = function (e) {
        e.preventDefault(); var m = val('loginEmailInput');
        if (!m) { g.showLoginMsg('⚠️ 이메일을 먼저 입력하세요', 'err'); return; }
        CL.resetPassword(m).then(function () { g.showLoginMsg('📧 재설정 메일을 보냈습니다', 'ok'); }, function (er) { g.showLoginMsg('⚠️ ' + CL.errMsg(er), 'err'); });
      };
    }
    var btns = d.querySelectorAll('button[onclick="doUserLogin()"]');
    Array.prototype.forEach.call(btns, function (b) {
      b.innerHTML = '<span id="svLoginBtnText"></span>';
      var note = b.nextElementSibling;
      if (note) note.innerHTML = '로그인하면 입금이 내 계정에 자동으로 연결됩니다<br>응모 내역은 어느 기기에서든 확인할 수 있어요';
    });
    setLoginMode(false);
  }
  g.doUserLogin = function () {
    var em = val('loginEmailInput'), pw = ($('loginPwInput') || {}).value || '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { g.showLoginMsg('⚠️ 올바른 이메일 주소를 입력하세요', 'err'); return; }
    if (pw.length < 6) { g.showLoginMsg('⚠️ 비밀번호는 6자 이상이어야 합니다', 'err'); return; }
    if (SV._authBusy) return; SV._authBusy = true;
    g.showLoginMsg('⏳ 확인 중…', 'ok');
    var wasSignup = SV.signup;
    (wasSignup ? CL.signUp(em, pw) : CL.signIn(em, pw)).then(function () {
      SV._authBusy = false; try { $('loginPwInput').value = ''; } catch (e) {}
      safe('closeLoginModal'); toast(wasSignup ? '🎉 가입 완료! 환영합니다' : '✅ 로그인 완료!');
    }, function (e) { SV._authBusy = false; g.showLoginMsg('⚠️ ' + CL.errMsg(e), 'err'); });
  };
  g.userLogout = function () { CL.signOut().then(function () { toast('👋 로그아웃 완료'); }, function (e) { toast('⚠️ ' + CL.errMsg(e)); }); };
  var _updateLoginUI = g.updateLoginUI;
  g.updateLoginUI = function () {
    if (_updateLoginUI) _updateLoginUI.apply(this, arguments);
    var b = $('loginBtn'), u = g.currentUser;
    if (b && u && u.email) b.textContent = '👤 ' + (u.email.length > 14 ? u.email.slice(0, 12) + '…' : u.email);
  };
  CL.onUser(function (u) {
    if (u) g.currentUser = { id: u.uid, email: u.email || '', type: 'email', loginAt: iso() };
    else { g.currentUser = null; SV.state = null; writeCache([]); }
    safe('updateLoginUI');
    if (u) SV.sync(); else rerender();
  });

  /* 4) 구입 화면: 서버가 알려준 주소 + 내 입금 식별 수단 */
  function applyPublicConfig(pub) {
    SV.pub = pub; var c = pub.config || {};
    if (g.COINS) {
      if (c.treasuryEvm) { g.COINS.WLD.wallet = c.treasuryEvm; g.COINS.USDT.wallet = c.treasuryEvm; }
      if (c.treasuryXrp) g.COINS.XRP.wallet = c.treasuryXrp;
    }
    /* WLD: 서버가 World Chain 도 받는다고 하면 네트워크 안내를 바꾼다 (2026-12-23 결정 C). USDT 는 Optimism 그대로 */
    var wcOn = !!(c.networks && c.networks.WLD && c.networks.WLD.indexOf('worldchain') >= 0);
    if (wcOn && g.COINS && g.COINS.WLD) g.COINS.WLD.network = 'World Chain · Optimism';
    var box = $('coinInfo-WLD');
    if (box && wcOn) {
      var sp = box.querySelectorAll('.pr span');
      if (sp[1]) sp[1].textContent = '✓ World Chain · Optimism';
      if (!$('svWcNote')) {
        var note = document.createElement('div'); note.id = 'svWcNote';
        note.style.cssText = 'margin-top:6px;font-size:11px;line-height:1.5;color:rgba(253,230,138,.8)';
        note.textContent = 'WLD는 World Chain과 Optimism 모두 받습니다 — World App에서 그대로 보내도 됩니다';
        box.appendChild(note);
      }
    }
    try { g.selectBuyCoin(curCoin()); } catch (e) { renderDepositQr(); }
  }
  function buyPanelHost() {
    var p = $('svBuyPanel'); if (p) return p;
    var addr = $('walletAddr'); if (!addr || !addr.parentNode) return null;
    p = d.createElement('div'); p.id = 'svBuyPanel'; p.style.cssText = 'margin:10px 0 16px';
    addr.parentNode.insertBefore(p, addr.nextSibling);
    return p;
  }
  var BOX = 'padding:12px;border-radius:12px;font-size:12.5px;line-height:1.65;';
  function renderBuyPanel() {
    var host = buyPanelHost(); if (!host) return;
    var coin = curCoin(), st = SV.state, h = '';
    if (!CL.user) {
      h = '<div style="' + BOX + 'background:rgba(255,215,0,.08);border:1px solid rgba(255,215,0,.35);color:rgba(255,255,255,.8)"><b style="color:#ffd700">🔑 먼저 로그인하세요</b><br>로그인해야 보낸 코인이 내 응모권으로 자동 연결됩니다.' +
          '<div style="margin-top:8px"><button onclick="openLoginModal()" style="padding:9px 14px;border-radius:9px;border:none;background:linear-gradient(135deg,#c8920a,#ffd700);color:#000;font-weight:900;font-size:13px;cursor:pointer">로그인 / 가입</button></div></div>';
    } else if (coin === 'XRP') {
      var tag = st && st.xrpTag;
      h = '<div style="' + BOX + 'background:rgba(96,165,250,.10);border:1.5px solid rgba(96,165,250,.55);color:rgba(255,255,255,.85)"><b style="color:#60a5fa">💧 데스티네이션 태그 (필수)</b>' +
          (tag ? '<div style="display:flex;align-items:center;gap:8px;margin:8px 0"><span id="svXrpTag" style="font-size:22px;font-weight:900;letter-spacing:1px;color:#fff;font-family:monospace">' + esc(tag) + '</span>' +
                 '<button onclick="CLUser.copyTag()" style="padding:7px 11px;border-radius:8px;border:1px solid rgba(96,165,250,.6);background:rgba(96,165,250,.18);color:#60a5fa;font-weight:800;font-size:12px;cursor:pointer">태그 복사</button></div>'
               : '<div style="margin:8px 0;color:rgba(255,255,255,.5)">태그 발급 중…</div>') +
          '보낼 때 <b>태그 칸에 이 숫자</b>를 꼭 넣으세요. 태그가 내 계정을 구분합니다.<br><span style="color:#fbbf24">⚠️ 태그 없이 보내면 자동 발급되지 않고, 운영자 확인을 거쳐야 합니다.</span></div>';
      if (!tag && !SV._tagBusy) { SV._tagBusy = true; CL.call('user', 'getXrpTag').then(function (r) { SV._tagBusy = false; if (SV.state) SV.state.xrpTag = r.tag; renderBuyPanel(); }, function () { SV._tagBusy = false; }); }
    } else {
      var ws = (st && st.wallets) || [];
      h = '<div style="' + BOX + 'background:rgba(74,222,128,.08);border:1.5px solid rgba(74,222,128,.45);color:rgba(255,255,255,.85)">';
      if (ws.length) h += '<b style="color:#4ade80">✔ 보내는 지갑 등록됨</b><div style="font-family:monospace;font-size:11.5px;margin:6px 0;word-break:break-all">' + ws.map(esc).join('<br>') + '</div>이 지갑에서 보내면 1~2분 안에 자동으로 응모권이 발급됩니다.';
      else h += '<b style="color:#fbbf24">① 보내는 지갑을 먼저 등록하세요 (최초 1회)</b><br>지갑에서 서명 한 번으로 끝납니다. 가스비는 들지 않습니다.';
      h += '<div style="margin-top:9px;display:flex;gap:8px;flex-wrap:wrap">';
      if (CL.wallet.has()) h += '<button onclick="CLUser.registerWallet()" style="padding:9px 13px;border-radius:9px;border:1px solid rgba(74,222,128,.6);background:rgba(74,222,128,.18);color:#4ade80;font-weight:800;font-size:12.5px;cursor:pointer">' + (ws.length ? '다른 지갑 추가' : '🦊 지갑 등록') + '</button>';
      else h += '<a href="' + esc(CL.wallet.deepLink()) + '" style="padding:9px 13px;border-radius:9px;border:1px solid rgba(74,222,128,.6);background:rgba(74,222,128,.18);color:#4ade80;font-weight:800;font-size:12.5px;text-decoration:none">🦊 메타마스크 앱에서 열어 등록</a>';
      h += '</div><div style="margin-top:9px;font-size:11.5px;color:rgba(255,255,255,.5)">거래소에서 바로 보내면 보낸 사람을 알 수 없어 자동 발급되지 않습니다. 그 경우 전송 후 마이 페이지의 회원번호와 전송 내역을 운영자에게 알려 주세요.</div></div>';
    }
    host.innerHTML = h;
  }
  SV.copyTag = function () { var t = SV.state && SV.state.xrpTag; if (t) { CL.copy(String(t)); toast('✅ 태그가 복사됐습니다 — 송금 화면의 태그 칸에 붙여넣으세요'); } };
  SV.registerWallet = function () {
    var addr;
    return CL.wallet.connect().then(function (a) { addr = a; return CL.call('user', 'walletMessage', { address: a }); })
      .then(function (r) { toast('🦊 지갑에서 서명을 확인해 주세요'); return CL.wallet.sign(r.message, addr); })
      .then(function (sig) { return CL.call('user', 'registerWallet', { address: addr, signature: sig }); })
      .then(function (r) { toast('✅ 지갑 등록 완료' + (r.credited ? ' — 기다리던 입금 ' + r.credited + '장 발급!' : '')); return SV.sync(); })
      .catch(function (e) { toast('⚠️ ' + CL.errMsg(e)); });
  };
  var _doTransfer = g.doTransfer;
  g.doTransfer = function () {
    if (!CL.user) { toast('🔑 먼저 로그인해 주세요'); safe('openLoginModal'); return; }
    SV._expectDeposit = Date.now() + 15 * 60000;          // 입금을 기다리는 동안은 자주 확인한다
    return _doTransfer ? _doTransfer.apply(this, arguments) : undefined;
  };

  /* 5) 번호 접수 → 응모증서 */
  function certRows(tickets, items, err) {
    var html = '';
    for (var i = 0; i < tickets.length; i++) {
      var it = items && items[i], tag;
      if (err) tag = '<span style="font-size:11px;color:#f87171;font-weight:700">⚠️ 접수 실패 — 다시 시도</span>';
      else if (!it) tag = '<span style="font-size:11px;color:rgba(255,255,255,.5)">⏳ 접수 중…</span>';
      else if (it.state === 'entered') tag = '<span class="cert-serial-tag" onclick="copySerial(\'' + esc(it.serial) + '\')" title="탭하여 복사">📌 ' + esc(it.serial) + '</span>';
      else tag = '<span style="font-size:11px;color:rgba(255,255,255,.55);font-style:italic">⏳ 입금 확인 후 자동 확정</span>';
      html += '<div class="cert-ticket-row"><div class="cert-ticket-label"><span>🎟️ ' + (i + 1) + '장' + (it && it.round ? ' · 제' + it.round + '회' : '') + '</span>' + tag + '</div>' +
              '<div class="cert-ticket-balls">' + tickets[i].map(function (n) { return '<div class="cert-t-ball">' + Number(n) + '</div>'; }).join('') + '</div></div>';
    }
    var el = $('certTicketsList'); if (el) el.innerHTML = html;
  }
  function showCert() {
    var c = $('agreeChk'), b = $('certConfBtn'), w = $('agreeWarn'), o = $('certOverlay');
    if (c) c.checked = false; if (b) b.className = 'cert-confirm off'; if (w) w.classList.remove('show'); if (o) o.classList.add('show');
    safe('updateNavArrows');
  }
  g.openCert = function () {
    var tickets = (g.allTickets || []).map(function (t) { return t.slice(); }), coin = curCoin();
    if (!tickets.length) {                                 // 다시 열기: 서버에 또 보내지 않는다
      if (SV.lastCert) { certRows(SV.lastCert.tickets, SV.lastCert.items); showCert(); }
      return;
    }
    if (!CL.user) { toast('🔑 로그인 후 응모할 수 있습니다'); safe('openLoginModal'); return; }
    if (SV._reserving) return; SV._reserving = true;
    certRows(tickets, null); showCert();
    CL.call('user', 'reserveNumbers', { coin: coin, list: tickets }).then(function (r) {
      SV._reserving = false; g.allTickets = [];
      SV.lastCert = { tickets: tickets, items: r.items };
      certRows(tickets, r.items);
      var q = r.items.filter(function (x) { return x.state === 'queued'; }).length;
      toast(q ? '📝 번호 ' + tickets.length + '장 접수 — ' + coin + ' ' + q + '개를 보내면 자동 확정됩니다' : '✅ ' + tickets.length + '장 응모 확정!');
      return SV.sync(true);
    }, function (e) { SV._reserving = false; certRows(tickets, null, true); toast('⚠️ ' + CL.errMsg(e)); });
  };

  /* 6) 당첨 조회 — 통지를 보내지 않으므로 이 조회가 유일한 확인 경로다 */
  function ballsHtml(nums) { return (nums || []).map(function (n) { return '<span style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:rgba(255,215,0,.15);border:1px solid #ffd700;color:#ffd700;font-size:10.5px;font-weight:900;margin-right:3px">' + Number(n) + '</span>'; }).join(''); }
  function plain(msg, color) { return '<div style="background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.14);border-radius:10px;padding:12px;font-size:12.5px;line-height:1.65;color:' + (color || 'rgba(255,255,255,.7)') + '">' + msg + '</div>'; }
  g.checkMyWin = function () {
    var q = val('winCheckInput'), out = $('winCheckResult'); if (!out) return;
    if (!q) { out.innerHTML = plain('시리얼 번호를 입력하세요 (예: W-AB12-CD34-EF56)', '#fbbf24'); return; }
    out.innerHTML = plain('⏳ 조회 중…');
    CL.call('public', 'checkWin', { serial: q }).then(function (r) {
      if (!r.found) { out.innerHTML = plain('일치하는 응모 기록이 없습니다. 시리얼 번호를 다시 확인해 주세요.'); return; }
      if (!r.entered) { out.innerHTML = plain('<b style="color:#fff">발급된 응모권입니다.</b><br>아직 번호를 고르지 않았습니다 — 마이 페이지에서 번호를 선택하세요.'); return; }
      var head = '<div style="margin-bottom:6px">' + (COIN_ICO[r.coin] || '') + ' ' + esc(r.coin) + ' · 제' + r.round + '회</div><div style="margin-bottom:8px">' + ballsHtml(r.nums) + '</div>';
      if (!r.drawn) { out.innerHTML = plain(head + '<b style="color:#fff">응모 완료 — 아직 추첨 전입니다.</b><br>추첨(토요일 20:45) 후 다시 조회해 주세요.'); return; }
      if (!r.won) { out.innerHTML = plain(head + '아쉽지만 이번 회차에는 당첨되지 않았습니다.'); return; }
      if (r.status === 'zero' || !(Number(r.amount) > 0)) {  // 등수에는 들었지만 배정 재원이 지급 최소단위(WLD·XRP 0.0001 · USDT 0.01) 미만이라 0인 경우 (소수점 지급 이후 극히 드묾) — '당첨 축하'로 보이면 안 된다
        out.innerHTML = plain(head + '<b style="color:#fff">' + r.rank + '등 번호와 일치합니다.</b><br>다만 이번 회차는 이 등수에 배정된 재원이 지급 최소단위(WLD·XRP 0.0001개, USDT 0.01개)에 못 미쳐 <b>지급액이 없습니다</b>. 배정되지 못한 재원은 다음 회차로 이월됩니다.'); return;
      }
      var stt = r.status === 'paid' ? '<span style="color:#34d399;font-weight:800">지급 완료</span>'
        : r.status === 'expired' ? '<span style="color:#f87171;font-weight:800">청구 기한 만료</span>'
        : r.status === 'won' ? '<span style="color:#fbbf24;font-weight:800">청구 가능 — 남은 ' + r.daysLeft + '일</span>'
        : '<span style="color:#a78bfa;font-weight:800">' + esc(r.statusLabel) + ' — 처리 중</span>';
      out.innerHTML = '<div style="background:rgba(255,215,0,.08);border:1px solid rgba(255,215,0,.4);border-radius:10px;padding:12px;font-size:12.5px;line-height:1.65;color:rgba(255,255,255,.8)">' +
        '<div style="font-size:16px;font-weight:900;color:#ffd700;margin-bottom:4px">🎉 제' + r.round + '회 ' + r.rank + '등 당첨!</div>' +
        '<div style="font-size:14px;font-weight:800;color:#fff;margin-bottom:6px">' + (COIN_ICO[r.coin] || '') + ' ' + esc(r.coin) + ' ' + r.amount + '개</div>' + ballsHtml(r.nums) + '<div style="margin-top:6px">' + stt + '</div>' +
        (r.status === 'won' ? '<div style="margin-top:8px;color:#fbbf24;background:rgba(251,191,36,.1);border-radius:7px;padding:8px">⚠️ 기한 안에 [마이 페이지]에서 청구하지 않으면 지급되지 않습니다</div>' : '') + '</div>';
    }, function (e) { out.innerHTML = plain('⚠️ ' + esc(CL.errMsg(e)), '#f87171'); });
  };

  /* 7) 마이 페이지: 계정 · 번호 미선택 응모권 · 당첨금 청구 */
  var BTN = 'padding:8px 12px;border-radius:9px;font-weight:800;font-size:12px;cursor:pointer;';
  function renderAccountCard() {
    var banner = $('myLoginBanner'); if (!banner || !banner.parentNode) return;
    var host = $('svAccount');
    if (!host) { host = d.createElement('div'); host.id = 'svAccount'; banner.parentNode.insertBefore(host, banner.nextSibling); }
    var st = SV.state;
    if (!CL.user || !st) { host.innerHTML = ''; return; }
    var h = '<div style="margin:10px 0;padding:13px;border-radius:14px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1);font-size:12.5px;line-height:1.6;color:rgba(255,255,255,.8)">';
    h += '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span style="color:rgba(255,255,255,.5)">회원번호</span><span style="font-family:monospace;font-size:11px;word-break:break-all;flex:1">' + esc(st.uid) + '</span>' +
         '<button onclick="CLUser.copyUid()" style="' + BTN + 'border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.07);color:#fff">복사</button></div>' +
         '<div style="font-size:11px;color:rgba(255,255,255,.4);margin-top:2px">입금 문의 때 이 번호를 알려 주세요</div>';
    var open = openIssued(st), coins = Object.keys(open);
    if (coins.length) {
      h += '<div style="margin-top:11px;padding:11px;border-radius:11px;background:rgba(96,165,250,.10);border:1px solid rgba(96,165,250,.45)"><b style="color:#60a5fa">🔢 번호를 아직 고르지 않은 응모권</b>' +
        coins.map(function (c) { return '<div style="display:flex;align-items:center;gap:8px;margin-top:7px"><span style="flex:1">' + (COIN_ICO[c] || '') + ' ' + esc(c) + ' <b style="color:#fff">' + open[c] + '장</b></span><button onclick="CLUser.pickNumbers(\'' + esc(c) + '\')" style="' + BTN + 'border:none;background:linear-gradient(135deg,#c8920a,#ffd700);color:#000">번호 고르기</button></div>'; }).join('') +
        '<div style="font-size:11px;color:rgba(255,255,255,.45);margin-top:6px">번호를 골라야 추첨에 참여됩니다 · 토요일 12:00 마감</div></div>';
    }
    if (st.payouts.length) {
      h += '<div style="margin-top:11px"><b style="color:#ffd700">🏆 당첨 내역</b>';
      st.payouts.slice().sort(function (a, b) { return b.round - a.round || a.rank - b.rank; }).forEach(function (p) {
        var act, left = Math.max(0, Math.ceil((p.deadline - (Date.now() + (SV.skew || 0))) / 86400000));
        if (p.status === 'paid') act = '<span style="color:#34d399;font-weight:800">지급 완료</span>' + (p.txHash ? ' <a href="' + esc(CL.txUrl(p.coin, p.txHash)) + '" target="_blank" rel="noopener" style="color:#60a5fa;font-size:11px">내역</a>' : '');
        else if (p.status === 'expired') act = '<span style="color:#f87171;font-weight:800">기한 만료</span>';
        else if (p.status === 'zero') act = '<span style="color:rgba(255,255,255,.4)">지급액 없음</span>';
        else if (p.status === 'won' && p.channel === 'vault') act = '<button onclick="CLUser.vaultClaim(\'' + esc(p.id) + '\')" style="' + BTN + 'border:none;background:linear-gradient(135deg,#c8920a,#ffd700);color:#000">금고에서 수령</button>';
        else if (p.status === 'won' && p.channel === 'manual') act = '<button onclick="CLUser.claim(\'' + esc(p.id) + '\')" style="' + BTN + 'border:none;background:linear-gradient(135deg,#c8920a,#ffd700);color:#000">청구하기</button>';
        else if (p.status === 'won') act = '<span style="color:rgba(255,255,255,.5)">수령 준비 중</span>';
        else act = '<span style="color:#a78bfa;font-weight:800">' + esc(p.statusLabel) + ' · 처리 중</span>';
        h += '<div style="display:flex;align-items:center;gap:8px;padding:9px 0;border-top:1px solid rgba(255,255,255,.07)"><div style="flex:1"><b style="color:#fff">제' + p.round + '회 ' + p.rank + '등</b> · ' + (COIN_ICO[p.coin] || '') + ' ' + esc(p.coin) + ' <b style="color:#ffd700">' + p.amount + '개</b>' +
             (p.status === 'won' ? '<div style="font-size:11px;color:#fbbf24">청구 기한 ' + left + '일 남음</div>' : '') + '</div>' + act + '</div>';
      });
      h += '</div>';
    }
    host.innerHTML = h + '</div>';
  }
  SV.copyUid = function () { if (SV.state) { CL.copy(SV.state.uid); toast('✅ 회원번호가 복사됐습니다'); } };
  SV.pickNumbers = function (coin) {
    try { g.selectedCoin = coin; g.selectBuyCoin(coin); } catch (e) {}
    g.doTransfer();
    var n = Math.min(10, (openIssued(SV.state)[coin] || 1));
    toast('🎟️ ' + coin + ' 응모권 ' + n + '장 — 장수를 선택하고 번호를 고르세요');
  };

  /* 간단한 입력 시트 (prompt()는 일부 앱 내 브라우저에서 막혀 있어 쓰지 않는다) */
  function sheet(title, bodyHtml, fields, okText) {
    return new Promise(function (res) {
      var ov = $('svSheet'); if (ov) ov.parentNode.removeChild(ov);
      ov = d.createElement('div'); ov.id = 'svSheet';
      ov.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.72);display:flex;align-items:flex-end;justify-content:center';
      var IN = 'width:100%;box-sizing:border-box;padding:13px;margin-top:6px;border-radius:11px;border:1.5px solid rgba(255,200,0,.4);background:rgba(255,255,255,.07);color:#fff;font-size:16px;outline:none';
      var h = '<div style="width:100%;max-width:520px;background:#16203f;border-radius:18px 18px 0 0;padding:18px 16px 22px;color:#fff;max-height:86vh;overflow-y:auto"><div style="font-size:16px;font-weight:900;color:#ffd700;margin-bottom:6px">' + esc(title) + '</div><div style="font-size:12.5px;line-height:1.65;color:rgba(255,255,255,.7)">' + bodyHtml + '</div>';
      fields.forEach(function (f) { h += '<div style="font-size:12px;color:rgba(255,255,255,.55);margin-top:12px;font-weight:700">' + esc(f.label) + '</div><input id="svf_' + f.id + '" style="' + IN + '" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="' + (f.inputmode || 'text') + '" placeholder="' + esc(f.placeholder || '') + '" value="' + esc(f.value == null ? '' : f.value) + '">'; });
      h += '<div style="display:flex;gap:8px;margin-top:16px"><button id="svSheetNo" style="flex:1;padding:13px;border-radius:12px;border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.07);color:#fff;font-weight:800;font-size:14px;cursor:pointer">취소</button>' +
           '<button id="svSheetOk" style="flex:2;padding:13px;border-radius:12px;border:none;background:linear-gradient(135deg,#c8920a,#ffd700);color:#000;font-weight:900;font-size:14px;cursor:pointer">' + esc(okText || '확인') + '</button></div></div>';
      ov.innerHTML = h; d.body.appendChild(ov);
      var done = function (v) { try { ov.parentNode.removeChild(ov); } catch (e) {} res(v); };
      $('svSheetNo').onclick = function () { done(null); };
      $('svSheetOk').onclick = function () { var o = {}; fields.forEach(function (f) { o[f.id] = String($('svf_' + f.id).value || '').trim(); }); done(o); };
    });
  }
  function findPayout(id) { return SV.state ? SV.state.payouts.filter(function (p) { return p.id === id; })[0] : null; }
  SV.claim = function (id) {
    var p = findPayout(id); if (!p) return Promise.resolve();
    var isX = p.coin === 'XRP', fields = [{ id: 'address', label: '받을 ' + p.coin + ' 주소', value: p.payoutAddress || '', placeholder: isX ? 'r로 시작하는 주소' : '0x로 시작하는 주소 (Optimism)' }];
    if (isX) fields.push({ id: 'tag', label: '데스티네이션 태그 (거래소 주소라면 필수)', inputmode: 'numeric', placeholder: '개인 지갑이면 비워 두세요' });
    return sheet('당첨금 청구 — ' + p.coin + ' ' + p.amount + '개', '제' + p.round + '회 ' + p.rank + '등 당첨금을 받을 주소를 확인하세요. <b style="color:#fbbf24">주소가 틀리면 되찾을 수 없습니다.</b>' + (isX ? '' : '<br>반드시 <b>Optimism 네트워크</b> 주소여야 합니다.'), fields, '청구하기')
      .then(function (v) {
        if (!v) return;
        if (!v.address) { toast('⚠️ 받을 주소를 입력하세요'); return; }
        return CL.call('user', 'claimPayout', { serial: p.serial, address: v.address, tag: v.tag || undefined })
          .then(function () { toast('📥 청구가 접수됐습니다 — 확인 후 지급됩니다'); return SV.sync(); }, function (e) { toast('⚠️ ' + CL.errMsg(e)); });
      });
  };
  SV.vaultClaim = function (id) {
    var p = findPayout(id), from; if (!p) return Promise.resolve();
    if (!CL.wallet.has()) { toast('🦊 메타마스크 앱의 브라우저에서 열어 주세요'); return Promise.resolve(); }
    return CL.wallet.connect().then(function (a) { from = a; return CL.call('user', 'myVaultProof', { payoutId: id }); })
      .then(function (r) { return CL.wallet.send(from, r.vault, CL.abi.claim(r.round, r.token, r.index, r.account, r.amount, r.proof)); })
      .then(function () { toast('⛓️ 수령 요청을 보냈습니다 — 1~2분 뒤 반영됩니다'); SV._expectDeposit = Date.now() + 5 * 60000; setTimeout(function () { SV.sync(true); }, 45000); })
      .catch(function (e) { toast('⚠️ ' + (/revert|estimate|execution/i.test(String(e && e.message)) ? '아직 수령할 수 없습니다 — 게시 후 12시간이 지나야 하며, 청구 기한 안이어야 합니다' : CL.errMsg(e))); });
  };

  /* 8) 화면 전환 시 최신 상태로 */
  var _switchTop = g.switchTop;
  g.switchTop = function (v) {
    var r = _switchTop ? _switchTop.apply(this, arguments) : undefined;
    if (v === 'my' && CL.user) SV.sync(true);
    if (v === 'qr') renderBuyPanel();
    return r;
  };

  /* 9) 시작 */
  ready(function () {
    patchLoginModal(); renderDepositQr(); renderBuyPanel();
    var wi = $('winCheckInput'); if (wi) wi.placeholder = '시리얼 번호 (예: W-AB12-CD34-EF56)';
    CL.init().then(function () { return CL.call('public', 'state'); }).then(applyPublicConfig)
      .catch(function (e) { toast('⚠️ 서버 연결 실패 — ' + CL.errMsg(e)); });
  });
})(window);
