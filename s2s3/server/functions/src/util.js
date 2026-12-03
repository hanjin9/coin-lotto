'use strict';
const crypto = require('crypto');
const { getAddress } = require('ethers');
const { bad } = require('./errors');

/** EVM 주소 검증·정규화(소문자). 대소문자 혼용이면 EIP-55 체크섬까지 검사한다. */
function normEvm(a) {
  if (typeof a !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(a)) throw bad('EVM 주소 형식이 올바르지 않습니다');
  try { return getAddress(a).toLowerCase(); } catch (e) { throw bad('EVM 주소 체크섬이 올바르지 않습니다 — 오타를 확인하세요'); }
}

/** XRP 클래식 주소(r...) 검증 — base58check 체크섬까지 확인해 오타로 인한 오송금을 막는다. */
const XRP_ALPHA = 'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz';
function isXrpAddress(a) {
  if (typeof a !== 'string' || !/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(a)) return false;
  let n = 0n;
  for (const ch of a) { const i = XRP_ALPHA.indexOf(ch); if (i < 0) return false; n = n * 58n + BigInt(i); }
  let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex;
  let bytes = Buffer.from(hex, 'hex');
  let lead = 0; for (const ch of a) { if (ch === XRP_ALPHA[0]) lead++; else break; }
  bytes = Buffer.concat([Buffer.alloc(lead), bytes]);
  if (bytes.length !== 25 || bytes[0] !== 0x00) return false;
  const body = bytes.subarray(0, 21), sum = bytes.subarray(21);
  const h = crypto.createHash('sha256').update(crypto.createHash('sha256').update(body).digest()).digest();
  return h.subarray(0, 4).equals(sum);
}
function normXrp(a) { if (!isXrpAddress(a)) throw bad('XRP 주소가 올바르지 않습니다 (r로 시작하는 클래식 주소, 체크섬 포함)'); return a; }

/** 최소단위 → {장수, 잔여} */
function splitUnits(atomic, decimals) {
  const unit = 10n ** BigInt(decimals);
  const a = BigInt(atomic);
  if (a < 0n) throw new Error('음수 금액');
  const t = a / unit;
  if (t > 1000000000n) throw new Error('비정상적으로 큰 금액');
  return { tickets: Number(t), remainderAtomic: (a % unit).toString() };
}
/** 코인 수량(정수 또는 소수 문자열, 예: 2 · "0.525") → 체인 최소단위 문자열. 정확한 정수 연산, 반올림 없음. */
function toAtomic(amount, decimals) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(amount).trim());
  if (!m) throw new Error('수량 형식 오류: ' + amount);
  const fp = (m[2] || '').replace(/0+$/, '');
  if (fp.length > decimals) throw new Error('토큰 자릿수(' + decimals + ')보다 정밀한 수량: ' + amount);
  return (BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((fp || '0').padEnd(decimals, '0'))).toString();
}

/** 시리얼 — HMAC으로 결정적 생성(재시도해도 같은 값), 솔트 없이는 추측 불가. 혼동 문자(I L O U) 제외. */
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const COIN_PREFIX = { WLD: 'W', XRP: 'X', USDT: 'U' };
function serialFor(salt, entryId, coin) {
  if (!salt || String(salt).length < 16) throw new Error('SERIAL_SALT가 설정되지 않았습니다 (16자 이상)');
  const h = crypto.createHmac('sha256', String(salt)).update(String(entryId)).digest();
  let bits = 0n; for (let i = 0; i < 8; i++) bits = (bits << 8n) | BigInt(h[i]);
  let s = ''; for (let i = 0; i < 12; i++) { s = B32[Number(bits & 31n)] + s; bits >>= 5n; }
  return (COIN_PREFIX[coin] || 'C') + '-' + s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12);
}
function normSerial(s) {
  if (typeof s !== 'string') throw bad('시리얼 형식이 올바르지 않습니다');
  const t = s.trim().toUpperCase();
  if (!/^[WXUC]-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(t)) throw bad('시리얼 형식이 올바르지 않습니다');
  return t;
}
function sha256Hex(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function safeKey(s) { if (typeof s !== 'string' || !s || /[.#$\[\]\/]/.test(s) || s.length > 200) throw bad('식별자 형식이 올바르지 않습니다'); return s; }
function csvCell(v) { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }
function toCsv(rows) { return '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'); }
module.exports = { normEvm, isXrpAddress, normXrp, splitUnits, toAtomic, serialFor, normSerial, sha256Hex, safeKey, csvCell, toCsv, COIN_PREFIX };
