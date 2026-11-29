// utils/authTokens.js — phát/kiểm token đăng nhập và token mục đích đặc biệt (bước 2FA, thiết bị ghi nhớ).
// Token đăng nhập KHÔNG có `purpose`; middleware/auth.js từ chối mọi token có `purpose`, nên token 2FA
// không thể dùng thay token đăng nhập và ngược lại.
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { resolveFeatures } = require('./features');

const ALG = 'HS256';
const ISSUER = 'qlcn';

/** Token đăng nhập thường. */
function signAccessToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      role: user.role || 'user',
      trialEndsAt: user.trial_ends_at ? new Date(user.trial_ends_at).getTime() : null,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpire, algorithm: ALG }
  );
}

/** Body trả về khi đăng nhập thành công (dùng chung login / 2FA verify / cài 2FA bắt buộc). */
function loginPayload(user) {
  return {
    token: signAccessToken(user),
    username: user.username,
    userId: user.id,
    fullName: user.full_name || null,
    role: user.role || 'user',
    trialEndsAt: user.trial_ends_at || null,
    features: resolveFeatures(user),
    twofaEnabled: !!user.totp_enabled,
    twofaRequired: !!user.twofa_required,
  };
}

const PURPOSE_TTL = { '2fa-login': '5m', '2fa-setup': '15m', '2fa-device': '30d' };

/** Token mục đích đặc biệt, gắn `twofa_version` để vô hiệu khi bật/tắt/reset 2FA. */
function signPurposeToken(user, purpose) {
  return jwt.sign(
    { id: user.id, purpose, v: user.twofa_version || 0 },
    env.jwtSecret,
    { expiresIn: PURPOSE_TTL[purpose], algorithm: ALG, issuer: ISSUER }
  );
}

/**
 * Kiểm token mục đích. Trả payload hoặc null (sai/hết hạn/sai mục đích).
 * @returns {{id:number, purpose:string, v:number}|null}
 */
function verifyPurposeToken(token, purpose) {
  if (!token || typeof token !== 'string') return null;
  try {
    const p = jwt.verify(token, env.jwtSecret, { algorithms: [ALG], issuer: ISSUER });
    if (p.purpose !== purpose || !Number.isInteger(p.id)) return null;
    return p;
  } catch {
    return null;
  }
}

module.exports = { signAccessToken, loginPayload, signPurposeToken, verifyPurposeToken };
