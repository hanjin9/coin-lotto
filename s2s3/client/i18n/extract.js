#!/usr/bin/env node
/**
 * 한글 문구 추출기 → i18n/source.ko.json  (번역해야 할 '열쇠' 목록)
 *  1) 화면 HTML 의 글자·속성 (관리자 패널 #v-adm-panel 제외)
 *  2) 화면 스크립트·고객 모듈·서버(고객에게 보이는 안내/오류)의 문자열 — 주석·console 출력·관리자 함수 제외
 *     · HTML 이 든 문자열은 태그를 걷어 글자 조각으로
 *     · 'A' + 값 + 'B' 연결과 `A${값}B` 는 통문장 {0} 열쇠로도 복원
 *  3) i18n/harvest.json (실제 화면을 돌려 모은 문구, 있으면 합침)
 * 정규화 규칙은 화면 번역 층(src/cl-i18n.js)과 같은 함수를 쓴다.
 */
'use strict';
const fs = require('fs'), path = require('path');
const acorn = require('acorn');
const { JSDOM } = require('jsdom');
const I = require('../src/cl-i18n.js');

const C = path.join(__dirname, '..'), SRV = path.join(C, '..', 'server', 'functions', 'src');
const out = new Map();   // key → Set(출처)
const IGNORE = new Set(['일월화수목금토', 'fetch 없음', 'World Chain 꺼짐', 'World Chain 접속 주소 없음']);   /* 번역 층 내부 값(요일 순서표·개발용 오류) — 화면에 안 나옴 */
function add(text, from) {
  String(text).split('\n').forEach(line => {
    if (!I.HANGUL.test(line) || IGNORE.has(line.trim())) return;
    const k = I.norm(line).key;
    if (!k || k.length > 400) return;
    if (!out.has(k)) out.set(k, new Set());
    out.get(k).add(from);
    /* 자리표시 사이 조각도 열쇠로 (화면 번역 층의 조각 대체용) */
    k.split(/\{\d+\}/).forEach(p => { p = p.trim(); if (p && p !== k && I.HANGUL.test(p) && p.length >= 1) { if (!out.has(p)) out.set(p, new Set()); out.get(p).add(from + '·조각'); } });
  });
}
function addHtmlish(s, from) {
  if (!/[<>]/.test(s)) return add(s, from);
  /* 태그 중간에서 잘린 조각 정리: 앞쪽 '…">' 와 뒤쪽 '<…' 를 걷어냄 */
  s = s.replace(/^[^<]*?>/, (m) => (/["';=]/.test(m) ? '' : m)).replace(/<[^>]*$/, '');
  const d = new JSDOM('<body>' + s + '</body>').window.document;
  const w = d.createTreeWalker(d.body, 4);
  for (let n = w.nextNode(); n; n = w.nextNode()) add(n.nodeValue, from);
  d.querySelectorAll('[placeholder],[title],[alt],[aria-label]').forEach(e => ['placeholder', 'title', 'alt', 'aria-label'].forEach(a => e.getAttribute(a) && add(e.getAttribute(a), from)));
}

/* ── JS 문자열 ── */
const SKIP_FN = /^(adm|Adm)|Admin|^showPw|^resetAllPw|^renderAdm|^admLog/;
function walkJs(code, from) {
  let ast;
  try { ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true }); }
  catch (e) { console.warn('  ⚠ 구문 분석 실패(건너뜀):', from, e.message); return; }
  function flat(node) {   /* + 연결을 조각 배열로 */
    if (node.type === 'BinaryExpression' && node.operator === '+') return flat(node.left).concat(flat(node.right));
    if (node.type === 'Literal' && typeof node.value === 'string') return [{ s: node.value }];
    if (node.type === 'TemplateLiteral' && !node.expressions.length) return [{ s: node.quasis[0].value.cooked }];
    return [{ dyn: true }];
  }
  function visit(node, skip, parent) {
    if (!node || typeof node.type !== 'string') return;
    if ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && node.id && SKIP_FN.test(node.id.name)) skip = true;
    if (node.type === 'VariableDeclarator' && node.id && node.id.name && SKIP_FN.test(node.id.name)) skip = true;
    if (node.type === 'Property' && node.key && SKIP_FN.test(node.key.name || '')) skip = true;
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.object.name === 'console') return;
    if (node.type === 'MemberExpression' && node.property && node.property.type === 'Literal') return;   /* obj['키'] */
    if (!skip) {
      if (node.type === 'Literal' && typeof node.value === 'string' && I.HANGUL.test(node.value)) addHtmlish(node.value, from);
      if (node.type === 'TemplateLiteral') {
        node.quasis.forEach(q => q.value.cooked && I.HANGUL.test(q.value.cooked) && addHtmlish(q.value.cooked, from));
        if (node.expressions.length) { const whole = node.quasis.map((q, i) => q.value.cooked + (i < node.expressions.length ? '7' : '')).join(''); if (!/<[a-z]/i.test(whole)) add(whole, from + '·통문장'); }
      }
      if (node.type === 'BinaryExpression' && node.operator === '+' && !(parent && parent.type === 'BinaryExpression' && parent.operator === '+')) {
        const parts = flat(node);
        if (parts.some(p => p.dyn) && parts.some(p => p.s && I.HANGUL.test(p.s))) {
          const whole = parts.map(p => p.dyn ? '7' : p.s).join('');   /* 7 = 숫자 자리 → 정규화하면 {n} */
          if (/<[a-z][^>]*>/i.test(whole)) addHtmlish(whole, from + '·통문장'); else add(whole, from + '·통문장');
        }
      }
    }
    for (const k in node) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc') continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach(c => c && typeof c.type === 'string' && visit(c, skip, node));
      else if (v && typeof v.type === 'string') visit(v, skip, node);
    }
  }
  visit(ast, false, null);
}

/* 1) 화면 HTML */
const base = fs.readFileSync(path.join(C, 'legacy/index.base.html'), 'utf8');
{
  const d = new JSDOM(base).window.document;
  d.querySelectorAll('script,style,#v-adm-panel').forEach(e => e.remove());
  const w = d.createTreeWalker(d.body, 4);
  for (let n = w.nextNode(); n; n = w.nextNode()) add(n.nodeValue, 'html');
  d.querySelectorAll('[placeholder],[title],[alt],[aria-label]').forEach(e => ['placeholder', 'title', 'alt', 'aria-label'].forEach(a => e.getAttribute(a) && add(e.getAttribute(a), 'html@' + a)));
  add(d.title, 'html@title');
  const scripts = [...new JSDOM(base).window.document.querySelectorAll('script:not([src])')].map(s => s.textContent);
  scripts.forEach((s, i) => walkJs(s, 'legacy-js#' + i));
}
/* 2) 고객 모듈 · PWA 설치 안내 · 서버(고객에게 보이는 것) */
for (const f of ['src/cl-user.js', 'src/cl-core.js', 'src/cl-i18n.js', 'pwa/pwa-install.js']) walkJs(fs.readFileSync(path.join(C, f), 'utf8'), f);
for (const f of ['tickets.js', 'deposits.js', 'payouts.js', 'routes.js', 'util.js', 'draw.js', 'rounds.js', 'errors.js', 'chain.js', 'perm.js', 'config.js', 'lease.js'])
  walkJs(fs.readFileSync(path.join(SRV, f), 'utf8'), 'server/' + f);
/* 3) 실제 화면 수집분 */
const hv = path.join(__dirname, 'harvest.json');
if (fs.existsSync(hv)) JSON.parse(fs.readFileSync(hv, 'utf8')).forEach(t => add(t, 'harvest'));

const keys = [...out.keys()].sort((a, b) => a.localeCompare(b, 'ko'));
const src = {}; keys.forEach(k => { src[k] = [...out.get(k)].slice(0, 3).join(' | '); });
fs.writeFileSync(path.join(__dirname, 'source.ko.json'), JSON.stringify(src, null, 1));
const chars = keys.reduce((s, k) => s + k.length, 0);
console.log(`✔ 문구 ${keys.length}개 · ${chars}자 → i18n/source.ko.json`);
