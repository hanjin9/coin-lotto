/* COIN LOTTO 다국어 층 (2026-12-04, 한국어 + 20개 언어)
 *
 * 설계: 기존 화면 코드(index.base.html)를 뜯어고치지 않는다. 화면에 '표시된' 한글 문구를 사전과
 * 정확히 맞춰 보고, 일치할 때만 번역문으로 바꿔 끼운다.
 *  - 한글이 없는 글자(지갑 주소·금액·응모 번호·코인 이름)는 사전에 맞을 수 없으므로 구조적으로 건드리지 않는다.
 *  - 숫자·주소처럼 바뀌는 부분은 {0} {1} 자리표시로 바꿔 맞추고, 번역문에 원래 값을 그대로 다시 넣는다.
 *  - 원문은 기억해 두므로 언어를 바꾸거나 한국어로 돌아가도 정확히 복원된다.
 *  - 관리자 패널(#v-adm-panel)·입력칸 값·translate="no" 영역은 번역하지 않는다.
 *  - 빠진 문구는 영어 → 한국어 원문 순으로 대체한다.
 * 이 파일은 node 에서도 불러 쓴다(문구 추출기·검증기가 같은 정규화 규칙을 쓰도록).
 */
(function (root) {
  'use strict';
  var HANGUL = /[가-힣ㄱ-ㆎ]/;
  /* 숫자가 하나라도 들어간 덩어리(금액·회차·주소·시리얼·전화번호·시각)는 자리표시로 */
  var TOK = /[A-Za-z0-9_.,:@+\-\/#%]*\d[A-Za-z0-9_.,:@+\-\/#%]*/g;

  function norm(text) {
    var vals = [];
    var t = String(text).replace(/\s+/g, ' ').trim();
    var key = t.replace(TOK, function (m) { vals.push(m); return '{' + (vals.length - 1) + '}'; });
    return { key: key, vals: vals };
  }
  function fill(tpl, vals) { return tpl.replace(/\{(\d+)\}/g, function (m, i) { return vals[+i] != null ? vals[+i] : m; }); }

  /* 언어 목록 — code: 사전 파일 이름, dir: 글쓰기 방향 */
  var LANGS = [
    { code: 'ko', name: '한국어' }, { code: 'en', name: 'English' }, { code: 'ja', name: '日本語' },
    { code: 'zh-CN', name: '简体中文' }, { code: 'zh-TW', name: '繁體中文' }, { code: 'es', name: 'Español' },
    { code: 'pt', name: 'Português' }, { code: 'fr', name: 'Français' }, { code: 'de', name: 'Deutsch' },
    { code: 'it', name: 'Italiano' }, { code: 'nl', name: 'Nederlands' }, { code: 'pl', name: 'Polski' },
    { code: 'tr', name: 'Türkçe' }, { code: 'sv', name: 'Svenska' }, { code: 'cs', name: 'Čeština' },
    { code: 'el', name: 'Ελληνικά' }, { code: 'vi', name: 'Tiếng Việt' }, { code: 'th', name: 'ไทย' },
    { code: 'id', name: 'Bahasa Indonesia' }, { code: 'fil', name: 'Filipino' }, { code: 'sw', name: 'Kiswahili' }
  ];
  var CODES = LANGS.map(function (l) { return l.code; });

  /* 국가 선택 → 언어 (기존 설정 화면의 국기 격자를 대체). cc = 전화 국가번호 표시용 */
  var COUNTRIES = [
    ['🇰🇷', '한국', 'ko', 82], ['🇺🇸', '미국', 'en', 1], ['🇬🇧', '영국', 'en', 44], ['🇨🇦', '캐나다', 'en', 1], ['🇦🇺', '호주', 'en', 61],
    ['🇳🇿', '뉴질랜드', 'en', 64], ['🇮🇪', '아일랜드', 'en', 353], ['🇿🇦', '남아공', 'en', 27], ['🇯🇵', '일본', 'ja', 81],
    ['🇨🇳', '중국', 'zh-CN', 86], ['🇹🇼', '대만', 'zh-TW', 886], ['🇪🇸', '스페인', 'es', 34], ['🇲🇽', '멕시코', 'es', 52],
    ['🇨🇱', '칠레', 'es', 56], ['🇨🇴', '콜롬비아', 'es', 57], ['🇧🇷', '브라질', 'pt', 55], ['🇵🇹', '포르투갈', 'pt', 351],
    ['🇫🇷', '프랑스', 'fr', 33], ['🇧🇪', '벨기에', 'fr', 32], ['🇩🇪', '독일', 'de', 49], ['🇦🇹', '오스트리아', 'de', 43],
    ['🇨🇭', '스위스', 'de', 41], ['🇮🇹', '이탈리아', 'it', 39], ['🇳🇱', '네덜란드', 'nl', 31], ['🇵🇱', '폴란드', 'pl', 48],
    ['🇹🇷', '튀르키예', 'tr', 90], ['🇸🇪', '스웨덴', 'sv', 46], ['🇨🇿', '체코', 'cs', 420], ['🇬🇷', '그리스', 'el', 30],
    ['🇻🇳', '베트남', 'vi', 84], ['🇹🇭', '태국', 'th', 66], ['🇮🇩', '인도네시아', 'id', 62], ['🇵🇭', '필리핀', 'fil', 63],
    ['🇰🇪', '케냐', 'sw', 254], ['🇹🇿', '탄자니아', 'sw', 255]
  ].map(function (r) { return { flag: r[0], country: r[1], lang: r[2], cc: r[3] }; });

  function pickLang(list) {
    for (var i = 0; i < (list || []).length; i++) {
      var l = String(list[i] || '').toLowerCase();
      if (!l) continue;
      if (l.indexOf('zh') === 0) return /tw|hk|mo|hant/.test(l) ? 'zh-TW' : 'zh-CN';
      if (l.indexOf('tl') === 0 || l.indexOf('fil') === 0) return 'fil';
      var base = l.split('-')[0];
      if (base === 'nb' || base === 'no' || base === 'da') continue;   /* 준비 안 된 언어는 건너뛰고 다음 후보 */
      if (CODES.indexOf(base) >= 0) return base;
    }
    return null;
  }

  var api = { norm: norm, fill: fill, HANGUL: HANGUL, LANGS: LANGS, CODES: CODES, COUNTRIES: COUNTRIES, pickLang: pickLang };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }

  /* ───────────── 브라우저 전용 ───────────── */
  var doc = root.document;
  var dict = null, fallback = null, lang = 'ko';
  var origText = new WeakMap(), origAttr = new WeakMap();
  var ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  var busy = false;

  function lookup(key) {
    if (dict && Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
    if (fallback && Object.prototype.hasOwnProperty.call(fallback, key)) return fallback[key];
    return null;
  }
  /* 날짜·요일·시각은 사전이 아니라 그 언어의 표준 형식(Intl)으로 — '월'(월/월요일)·'일'(일/일요일) 같은 한 글자 조각의 뜻 혼동을 피한다 */
  var WD = '일월화수목금토';
  function intl(opts, y, m, d, h, mi) {
    try { return new Intl.DateTimeFormat(lang, Object.assign({ timeZone: 'UTC' }, opts)).format(new Date(Date.UTC(y, m, d, h || 0, mi || 0))); }
    catch (e) { return null; }
  }
  function wdName(ch, style) { return intl({ weekday: style }, 2026, 11, 6 + WD.indexOf(ch)) || ch; }   /* 2026-12-06 = 일요일 */
  function localizeDates(t) {
    var Y = 2026;
    t = t.replace(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일(?:\s*\(?([일월화수목금토])(?:요일)?\)?)?/g, function (m, y, mo, d, w) {
      return intl(w ? { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' } : { year: 'numeric', month: 'long', day: 'numeric' }, +y, +mo - 1, +d) || m; });
    t = t.replace(/(\d{1,2})월\s*(\d{1,2})일(?:\s*\(?([일월화수목금토])(?:요일)?\)?)?/g, function (m, mo, d, w) {
      return intl(w ? { month: 'long', day: 'numeric', weekday: 'short' } : { month: 'long', day: 'numeric' }, Y, +mo - 1, +d) || m; });
    t = t.replace(/\(([일월화수목금토])\)/g, function (m, w) { return '(' + wdName(w, 'short') + ')'; });
    t = t.replace(/([일월화수목금토])요일/g, function (m, w) { return wdName(w, 'long'); });
    t = t.replace(/(오전|오후)\s*(\d{1,2})(?::(\d{2})|시(?:\s*(\d{1,2})분)?)/g, function (m, ap, h, mi, mi2) {
      var hh = (+h % 12) + (ap === '오후' ? 12 : 0); return intl({ hour: 'numeric', minute: '2-digit' }, Y, 0, 1, hh, +(mi || mi2 || 0)) || m; });
    t = t.replace(/(\d{1,2})시\s*(\d{1,2})분/g, function (m, h, mi) { return intl({ hour: 'numeric', minute: '2-digit' }, Y, 0, 1, +h, +mi) || m; });
    return t;
  }

  /* 한 덩어리 번역: 통째로 → 날짜·시각 현지화 후 다시 → 자리표시 사이의 한글 조각별로 */
  function tr(text, depth) {
    if (lang === 'ko' || !HANGUL.test(text)) return text;
    var lead = /^\s*/.exec(text)[0], trail = /\s*$/.exec(text)[0];
    var n = norm(text), hit = lookup(n.key);
    if (hit != null) return lead + fill(hit, n.vals) + trail;
    if (!depth) { var ld = localizeDates(text); if (ld !== text) return tr(ld, 1); }
    var parts = n.key.split(/(\{\d+\})/), changed = false;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!HANGUL.test(p)) continue;
      var pl = /^\s*/.exec(p)[0], pt = /\s*$/.exec(p)[0], h = lookup(p.trim());
      if (h != null) { parts[i] = pl + h + pt; changed = true; }
    }
    if (!changed && n.key.indexOf('\n') < 0) {
      /* 문장 단위(마침표·느낌표 뒤)로 나눠 한 번 더 */
      var segs = n.key.split(/(?<=[.!?。])\s+/);
      if (segs.length > 1) { var out = segs.map(function (s) { var h2 = lookup(s); if (h2 != null) changed = true; return h2 != null ? h2 : s; }); if (changed) return lead + fill(out.join(' '), n.vals) + trail; }
    }
    return changed ? lead + fill(parts.join(''), n.vals) + trail : text;
  }
  function trMulti(s) { return s == null ? s : String(s).split('\n').map(tr).join('\n'); }

  function skip(el) {
    for (var e = el; e && e !== doc.body; e = e.parentNode) {
      if (e.nodeType !== 1) continue;
      var t = e.tagName;
      if (t === 'SCRIPT' || t === 'STYLE' || t === 'TEXTAREA' || t === 'NOSCRIPT' || t === 'CODE') return true;
      if (e.id === 'v-adm-panel' || e.getAttribute('translate') === 'no' || e.isContentEditable) return true;
    }
    return false;
  }
  function doText(node) {
    var cur = node.nodeValue;
    var o = origText.get(node);
    if (o == null || (cur !== o.shown && cur !== o.src)) { o = { src: cur, shown: cur }; origText.set(node, o); }   /* 앱이 새 글자를 넣었으면 그게 새 원문 */
    if (!HANGUL.test(o.src)) return;
    var want = lang === 'ko' ? o.src : tr(o.src);
    if (node.nodeValue !== want) node.nodeValue = want;
    o.shown = want;
  }
  function doAttrs(el) {
    var m = origAttr.get(el);
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i], cur = el.getAttribute(a);
      if (cur == null) continue;
      m = m || {}; var o = m[a];
      if (!o || (cur !== o.shown && cur !== o.src)) o = m[a] = { src: cur, shown: cur };
      if (!HANGUL.test(o.src)) continue;
      var want = lang === 'ko' ? o.src : tr(o.src);
      if (cur !== want) el.setAttribute(a, want);
      o.shown = want;
    }
    if (m) origAttr.set(el, m);
  }
  function walk(rootNode) {
    if (!rootNode) return;
    if (rootNode.nodeType === 3) { if (!skip(rootNode.parentNode)) doText(rootNode); return; }
    if (rootNode.nodeType !== 1 || skip(rootNode)) return;
    var w = doc.createTreeWalker(rootNode, 5 /* 요소+글자 */, {
      acceptNode: function (n) { if (n.nodeType === 1) return skip(n) ? 2 /* REJECT: 하위 전체 제외 */ : 1; return 1; }
    });
    doAttrs(rootNode);
    for (var n = w.nextNode(); n; n = w.nextNode()) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
  }
  /* 긴 언어에서 위쪽 탭 이름이 칸을 넘치면 맞을 때까지 글자를 줄인다 (한국어는 원래 디자인 그대로) */
  function fitTabs() {
    var els = doc.querySelectorAll('.top-tab .tab-txt');
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      e.style.fontSize = ''; e.style.whiteSpace = ''; e.style.letterSpacing = '';
      if (lang === 'ko') continue;
      e.style.whiteSpace = 'nowrap';
      var box = e.parentNode, avail = box.clientWidth - 8, size = parseFloat(root.getComputedStyle(e).fontSize) || 16;
      if (!avail || avail <= 0) continue;
      while (e.scrollWidth > avail && size > 9) { size -= 0.5; e.style.fontSize = size + 'px'; }
      if (e.scrollWidth > avail) e.style.letterSpacing = '-0.5px';
    }
  }
  function applyAll() {
    busy = true;
    try {
      walk(doc.body);
      try { fitTabs(); } catch (e) {}
      if (!api._title) api._title = doc.title;
      doc.title = lang === 'ko' ? api._title : tr(api._title);
      doc.documentElement.setAttribute('lang', lang);
    } finally { busy = false; }
  }

  var mo = new root.MutationObserver(function (recs) {
    if (busy) return;
    busy = true;
    try {
      for (var i = 0; i < recs.length; i++) {
        var r = recs[i];
        if (r.type === 'characterData') { if (!skip(r.target.parentNode)) doText(r.target); }
        else if (r.type === 'attributes') { if (!skip(r.target)) doAttrs(r.target); }
        else for (var j = 0; j < r.addedNodes.length; j++) walk(r.addedNodes[j]);
      }
    } finally { busy = false; }
  });

  /* 알림창도 번역 (토스트는 화면 글자라 위에서 처리됨) */
  ['alert', 'confirm', 'prompt'].forEach(function (k) {
    var f = root[k]; if (typeof f !== 'function') return;
    root[k] = function (msg, def) { return f.call(root, trMulti(msg), def); };
  });

  function store(code) { try { localStorage.setItem('cl_lang', code); localStorage.setItem('wld_lang', code); } catch (e) {} }
  function stored() { try { return localStorage.getItem('cl_lang'); } catch (e) { return null; } }
  function load(code) {
    if (typeof root.fetch !== 'function') return Promise.reject(new Error('fetch 없음'));
    return root.fetch('./i18n/' + code + '.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (j) { return j.strings || {}; });
  }
  function setLang(code, opt) {
    if (CODES.indexOf(code) < 0) code = 'en';
    var p = code === 'ko' ? Promise.resolve([null, null])
      : Promise.all([load(code), code === 'en' ? Promise.resolve(null) : load('en').catch(function () { return null; })]);
    return p.then(function (d) {
      dict = d[0]; fallback = d[1]; lang = code;
      if (!opt || opt.save !== false) store(code);
      applyAll();
      doc.documentElement.classList.remove('cl-i18n-loading');
      try { root.currentLang = code; if (typeof root.buildLangGrid === 'function') root.buildLangGrid(); } catch (e) {}
      return code;
    }).catch(function (e) {
      doc.documentElement.classList.remove('cl-i18n-loading');
      try { console.warn('[i18n] 사전을 불러오지 못했습니다:', code, e && e.message); } catch (_) {}
      return lang;
    });
  }

  /* 기존 설정 화면의 언어 격자를 '국가 선택 → 언어'로 교체 */
  root.buildLangGrid = function () {
    var grid = doc.getElementById('langGrid'); if (!grid) return;
    grid.setAttribute('translate', 'no');   /* 언어 이름은 늘 자기 언어로 */
    var nameOf = {}; LANGS.forEach(function (l) { nameOf[l.code] = l.name; });
    grid.innerHTML = COUNTRIES.map(function (c, i) {
      var firstOfLang = COUNTRIES.map(function (x) { return x.lang; }).indexOf(c.lang) === i;
      var on = c.lang === lang && (root.__clCountry != null ? root.__clCountry === i : firstOfLang);
      return '<div class="lang-btn' + (on ? ' active' : '') + '" onclick="selectLang(' + i + ')">'
        + '<span class="lang-flag">' + c.flag + '</span><span>' + nameOf[c.lang] + '</span>'
        + '<span style="font-size:9px;color:rgba(255,255,255,.35)">+' + c.cc + ' ' + (lang === 'ko' ? c.country : tr(c.country)) + '</span></div>';
    }).join('');
  };
  root.selectLang = function (i) {
    var c = typeof i === 'number' ? COUNTRIES[i] : COUNTRIES.filter(function (x) { return x.lang === i; })[0];
    if (!c) return;
    root.__clCountry = typeof i === 'number' ? i : null;
    setLang(c.lang).then(function () {
      try { if (typeof root.showToast === 'function') root.showToast('✅ ' + (LANGS.filter(function (l) { return l.code === c.lang; })[0] || {}).name); } catch (e) {}
    });
  };

  api.setLang = setLang; api.tr = function (t) { return tr(t); }; api.localizeDates = localizeDates; api.lang = function () { return lang; }; api.apply = applyAll;
  root.CLI18N = api;

  /* 시작: 저장된 선택 → 폰 언어 → 한국어(한국어 폰) / 영어(그 밖) */
  var first = stored() || pickLang(root.navigator && (root.navigator.languages || [root.navigator.language])) || 'en';
  if (CODES.indexOf(first) < 0) first = 'en';
  function start() {
    mo.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    if (first !== 'ko') setLang(first, { save: !!stored() }); else applyAll();
  }
  if (first !== 'ko') { doc.documentElement.classList.add('cl-i18n-loading'); setTimeout(function () { doc.documentElement.classList.remove('cl-i18n-loading'); }, 2500); }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
  root.addEventListener && root.addEventListener('resize', function () { try { fitTabs(); } catch (e) {} });
})(typeof window !== 'undefined' ? window : this);
