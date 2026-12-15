#!/usr/bin/env node
/**
 * 번역 검증기 — node i18n/check.js [언어코드…]   (없으면 langs/ 전부)
 *  ✖ 오류(실패): 열쇠 누락·남는 열쇠, 자리표시 {n} 개수/종류 불일치, 번역문에 한글 잔존, 빈 번역(긴 문구)
 *  ⚠ 경고: 원문 대비 지나치게 긴 번역(버튼 넘침 위험), 원문과 똑같은 번역(미번역 의심)
 * 종료 코드: 오류가 있으면 1
 */
'use strict';
const fs = require('fs'), path = require('path');
const I = require('../src/cl-i18n.js');
const src = JSON.parse(fs.readFileSync(path.join(__dirname, 'source.ko.json'), 'utf8'));
const keys = Object.keys(src);
const want = process.argv.slice(2);
const dir = path.join(__dirname, 'langs');
const files = (want.length ? want.map(c => c + '.json') : fs.readdirSync(dir).filter(f => f.endsWith('.json'))).sort();
const ph = (s) => (String(s).match(/\{\d+\}/g) || []).sort().join(',');
const KEEP = /^(COIN LOTTO|WLD|XRP|USDT|QR|CSV|KST|ID|OK|PWA)$/;
let bad = 0;
const rows = [];
for (const f of files) {
  const code = f.replace(/\.json$/, '');
  const p = path.join(dir, f);
  if (!fs.existsSync(p)) { console.log(`✖ ${code}: 파일 없음`); bad++; continue; }
  let j; try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { console.log(`✖ ${code}: JSON 형식 오류 ${e.message}`); bad++; continue; }
  const s = j.strings || {};
  const errs = [], warns = [];
  const missing = keys.filter(k => !Object.prototype.hasOwnProperty.call(s, k));
  const extra = Object.keys(s).filter(k => !Object.prototype.hasOwnProperty.call(src, k));
  if (missing.length) errs.push(`열쇠 누락 ${missing.length}개 (예: ${missing.slice(0, 3).join(' | ')})`);
  if (extra.length) errs.push(`원문에 없는 열쇠 ${extra.length}개 (예: ${extra.slice(0, 3).join(' | ')})`);
  let phBad = [], hangul = [], empty = [], long = [], same = [];
  for (const k of keys) {
    if (!(k in s)) continue;
    const v = s[k];
    if (typeof v !== 'string') { phBad.push(k); continue; }
    if (ph(k) !== ph(v)) phBad.push(k + ' → ' + v);
    if (I.HANGUL.test(v)) hangul.push(k + ' → ' + v);
    const core = k.replace(/\{\d+\}/g, '').replace(/[\s\p{P}\p{S}]/gu, '');
    if (v === '' && core.length > 2) empty.push(k);
    const kl = [...k].length, vl = [...v].length;
    if (kl >= 4 && vl > Math.max(kl * 4.5, kl + 40)) long.push(k);
    if (v === k && I.HANGUL.test(k)) same.push(k);
  }
  if (phBad.length) errs.push(`자리표시 불일치 ${phBad.length}개 (예: ${phBad.slice(0, 2).join(' ‖ ')})`);
  if (hangul.length) errs.push(`한글 잔존 ${hangul.length}개 (예: ${hangul.slice(0, 2).join(' ‖ ')})`);
  if (empty.length) errs.push(`빈 번역 ${empty.length}개 (예: ${empty.slice(0, 3).join(' | ')})`);
  if (long.length) warns.push(`긴 번역 ${long.length}개`);
  if (same.length) warns.push(`미번역 의심 ${same.length}개`);
  const done = keys.length - missing.length;
  rows.push([code, done, errs.length ? '✖' : '✔', warns.join(' · ')]);
  if (errs.length) { bad++; errs.forEach(e => console.log(`✖ ${code}: ${e}`)); }
}
console.log('\n언어   번역/원문   판정  경고');
rows.forEach(r => console.log(`${r[0].padEnd(6)} ${String(r[1]).padStart(5)}/${keys.length}   ${r[2]}    ${r[3]}`));
process.exit(bad ? 1 : 0);
