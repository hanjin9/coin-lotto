'use strict';
/** 주기 작업 중복 실행 방지용 임대 잠금. 함수가 죽어도 ttl 뒤에 자동으로 풀린다. */
const crypto = require('crypto');
async function withLease(ctx, name, ttlMs, fn) {
  const ref = ctx.db.ref('cl/state/locks/' + name), me = crypto.randomBytes(8).toString('hex'), now = ctx.now();
  const got = await ref.transaction(cur => (cur && cur.until > now) ? undefined : { owner: me, until: now + ttlMs });
  if (!got.committed) return { skipped: 'busy' };
  try { return await fn(); }
  finally { await ref.transaction(cur => (cur && cur.owner === me) ? null : undefined); }
}
module.exports = { withLease };
