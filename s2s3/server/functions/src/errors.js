'use strict';
/** 호출자에게 그대로 전달해도 안전한 오류. code는 Firebase HttpsError 코드 체계를 따른다. */
class AppError extends Error {
  constructor(code, message, details) { super(message); this.name = 'AppError'; this.code = code; this.details = details || null; }
}
const bad = (m, d) => new AppError('invalid-argument', m, d);
const denied = (m) => new AppError('permission-denied', m);
const precond = (m, d) => new AppError('failed-precondition', m, d);
const notFound = (m) => new AppError('not-found', m);
const exists = (m) => new AppError('already-exists', m);
module.exports = { AppError, bad, denied, precond, notFound, exists };
