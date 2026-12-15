/* COIN LOTTO PWA — 서비스 워커 등록 + 홈 화면 설치 안내 (고객·관리자 공용)
 * 빌드가 window.CL_PWA = { app: 'user' | 'admin' } 를 앞에 넣는다.
 * - 안드로이드·PC 크롬/엣지/삼성 인터넷: 브라우저가 설치 가능하다고 알려 주면 하단에 '앱 설치' 버튼을 띄운다.
 * - 아이폰·아이패드 사파리: 설치 버튼이 없으므로 '공유 → 홈 화면에 추가' 안내를 한 번 보여 준다.
 * - 이미 앱으로 실행 중이거나, 닫기를 누른 뒤 14일 동안은 띄우지 않는다.
 */
(function () {
  'use strict';
  var P = window.CL_PWA || { app: 'user' };
  var isAdmin = P.app === 'admin';
  var KEY = 'cl_pwa_dismiss_' + (isAdmin ? 'admin' : 'user');

  if ('serviceWorker' in navigator && /^https:|^http:\/\/(localhost|127\.0\.0\.1)/.test(location.href)) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(function (e) { try { console.warn('[PWA] 서비스 워커 등록 실패', e && e.message); } catch (_) {} });
    });
  }

  function standalone() {
    try { return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch (e) { return false; }
  }
  function dismissedRecently() {
    try { var t = Number(localStorage.getItem(KEY) || 0); return t && Date.now() - t < 14 * 86400000; } catch (e) { return false; }
  }
  function remember() { try { localStorage.setItem(KEY, String(Date.now())); } catch (e) {} }

  var bar = null;
  function show(html, onInstall) {
    if (bar || standalone() || dismissedRecently()) return;
    bar = document.createElement('div');
    bar.id = 'clPwaBar';
    bar.setAttribute('role', 'dialog');
    bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(46px + env(safe-area-inset-bottom,0px));z-index:2147483000;' +
      'width:min(92vw,420px);box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:11px 12px;border-radius:14px;' +
      'background:rgba(20,16,6,.96);border:1px solid rgba(255,215,0,.45);box-shadow:0 10px 30px rgba(0,0,0,.6);' +
      'font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif;color:#fff;font-size:13px;line-height:1.45';
    bar.innerHTML = '<img src="./icons/' + (isAdmin ? 'icon-admin-192.png' : 'icon-192.png') + '" alt="" style="width:40px;height:40px;border-radius:10px;flex:none">' +
      '<div style="flex:1;min-width:0">' + html + '</div>' +
      (onInstall ? '<button type="button" data-act="install" style="flex:none;border:0;border-radius:10px;padding:9px 12px;background:linear-gradient(135deg,#ffd700,#ff9a00);color:#1a1406;font-weight:900;font-size:13px">설치</button>' : '') +
      '<button type="button" data-act="close" aria-label="닫기" style="flex:none;border:0;background:none;color:rgba(255,255,255,.6);font-size:20px;padding:2px 6px">×</button>';
    bar.addEventListener('click', function (e) {
      var act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'close') { remember(); hide(); }
      else if (act === 'install' && onInstall) onInstall();
    });
    (document.body || document.documentElement).appendChild(bar);
  }
  function hide() { if (bar && bar.parentNode) bar.parentNode.removeChild(bar); bar = null; }

  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferred = e;
    show('<b style="color:#ffd700">' + (isAdmin ? 'COIN LOTTO 관리자' : 'COIN LOTTO') + ' 앱 설치</b><br>홈 화면에서 바로 열 수 있습니다.', function () {
      if (!deferred) return;
      deferred.prompt();
      Promise.resolve(deferred.userChoice).then(function (c) { if (!c || c.outcome !== 'accepted') remember(); deferred = null; hide(); });
    });
  });
  window.addEventListener('appinstalled', function () { hide(); });

  var ua = navigator.userAgent || '';
  var ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line\//.test(ua);
  if (ios && safari) {
    window.addEventListener('load', function () {
      setTimeout(function () {
        show('<b style="color:#ffd700">홈 화면에 앱으로 추가</b><br>아래 <b>공유</b> 버튼 <span style="font-size:15px">⎙</span> → <b>홈 화면에 추가</b>', null);
      }, 2500);
    });
  }
  window.CLPwa = { show: show, hide: hide, standalone: standalone };
})();
