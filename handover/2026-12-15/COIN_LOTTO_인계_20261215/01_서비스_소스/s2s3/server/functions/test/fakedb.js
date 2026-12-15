'use strict';
/**
 * 테스트용 인메모리 Realtime Database — firebase-admin의 사용 부분집합을 흉내 낸다.
 * RTDB의 실제 동작을 따른다: null·빈 객체는 저장되지 않고, 값은 깊은 복사로 격리된다.
 */
function clone(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }
function prune(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'object') return v;
  if (Array.isArray(v)) { const a = v.map(prune); return a.length ? a : null; }
  const o = {}; let n = 0;
  for (const k of Object.keys(v)) { const c = prune(v[k]); if (c !== null) { o[k] = c; n++; } }
  return n ? o : null;
}
const split = (p) => String(p || '').split('/').filter(Boolean);
function checkKey(k) { if (/[.#$\[\]]/.test(k)) throw new Error('RTDB 키에 쓸 수 없는 문자: ' + k); }

class FakeDb {
  constructor() { this.root = {}; this.writes = 0; this._push = 0; }
  _get(parts) { let n = this.root; for (const k of parts) { if (n === null || typeof n !== 'object' || !(k in n)) return null; n = n[k]; } return n; }
  _set(parts, value) {
    parts.forEach(checkKey); this.writes++;
    value = prune(clone(value));
    if (!parts.length) { this.root = value || {}; return; }
    if (value === null) {
      const stack = []; let n = this.root;
      for (const k of parts.slice(0, -1)) { if (!n || typeof n !== 'object' || !(k in n)) return; stack.push([n, k]); n = n[k]; }
      if (n && typeof n === 'object') delete n[parts[parts.length - 1]];
      for (let i = stack.length - 1; i >= 0; i--) { const [par, k] = stack[i]; if (par[k] && typeof par[k] === 'object' && !Object.keys(par[k]).length) delete par[k]; else break; }
      return;
    }
    let n = this.root;
    for (const k of parts.slice(0, -1)) { if (!n[k] || typeof n[k] !== 'object') n[k] = {}; n = n[k]; }
    n[parts[parts.length - 1]] = value;
  }
  ref(path) { return new FakeRef(this, split(path)); }
  dump(path) { return clone(this._get(split(path))); }
}
class Snap {
  constructor(key, v) { this.key = key; this._v = clone(v); }
  exists() { return this._v !== null; }
  val() { return clone(this._v); }
}
class FakeQuery {
  constructor(ref, child, eq, limit) { this.ref = ref; this.c = child; this.eq = eq; this.lim = limit; }
  equalTo(v) { return new FakeQuery(this.ref, this.c, v, this.lim); }
  limitToFirst(n) { return new FakeQuery(this.ref, this.c, this.eq, n); }
  async get() {
    const all = this.ref.db._get(this.ref.parts) || {}; const out = {}; let n = 0;
    for (const k of Object.keys(all).sort()) {
      const v = all[k]; const cv = v && typeof v === 'object' ? (this.c in v ? v[this.c] : null) : null;
      if (this.eq !== undefined && cv !== this.eq) continue;
      out[k] = v; if (this.lim && ++n >= this.lim) break;
    }
    return new Snap(this.ref.key, Object.keys(out).length ? out : null);
  }
}
class FakeRef {
  constructor(db, parts) { this.db = db; this.parts = parts; this.key = parts.length ? parts[parts.length - 1] : null; }
  child(p) { return new FakeRef(this.db, this.parts.concat(split(p))); }
  async get() { return new Snap(this.key, this.db._get(this.parts)); }
  async once() { return this.get(); }
  async set(v) { this.db._set(this.parts, v); }
  async remove() { this.db._set(this.parts, null); }
  async update(obj) {
    // RTDB와 같이 다중 경로 갱신은 원자적: 전부 검증 후 한 번에 반영
    const ops = Object.keys(obj).map(k => [this.parts.concat(split(k)), obj[k]]);
    ops.forEach(([p]) => p.forEach(checkKey));
    for (let i = 0; i < ops.length; i++) for (let j = 0; j < ops.length; j++) {
      if (i !== j && ops[i][0].length < ops[j][0].length && ops[i][0].every((s, x) => s === ops[j][0][x])) throw new Error('다중 경로 갱신에 상·하위 경로가 함께 있습니다: ' + ops[i][0].join('/'));
    }
    ops.forEach(([p, v]) => this.db._set(p, v));
  }
  push() { const k = '-N' + String(++this.db._push).padStart(8, '0'); return new FakeRef(this.db, this.parts.concat([k])); }
  async transaction(fn) {
    const cur = clone(this.db._get(this.parts));
    const next = fn(cur);
    if (next === undefined) return { committed: false, snapshot: new Snap(this.key, cur) };
    this.db._set(this.parts, next);
    return { committed: true, snapshot: new Snap(this.key, this.db._get(this.parts)) };
  }
  orderByChild(c) { return new FakeQuery(this, c, undefined, 0); }
}
module.exports = { FakeDb };
