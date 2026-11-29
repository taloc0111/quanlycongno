// middleware/auth.js — xác thực JWT rồi nạp user MỚI NHẤT từ DB cho mỗi request.
// Token chỉ dùng để biết "ai"; role / hạn dùng thử / cờ tính năng đọc từ DB để
// thay đổi (khóa tài khoản, bật Canh vé…) có hiệu lực ngay mà không cần đăng nhập lại.
//
// Lỗi xác thực theo RFC 6750: 401 + header WWW-Authenticate + `code` máy đọc được để frontend
// biết phải đăng nhập lại (TOKEN_MISSING | TOKEN_EXPIRED | TOKEN_INVALID | ACCOUNT_NOT_FOUND).
// 403 chỉ dùng cho "đã xác thực nhưng không được phép" (vd hết hạn dùng thử, thiếu quyền).
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const pool = require('../config/database');
const logger = require('../config/logger');
const { resolveFeatures } = require('../utils/features');

// Ghim thuật toán ký: không chấp nhận token ký bằng thuật toán khác (chống tấn công đổi "alg").
const JWT_VERIFY_OPTIONS = { algorithms: ['HS256'] };

const MESSAGES = {
  TOKEN_MISSING: 'Bạn cần đăng nhập để tiếp tục',
  TOKEN_EXPIRED: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại',
  TOKEN_INVALID: 'Phiên đăng nhập không hợp lệ, vui lòng đăng nhập lại',
  ACCOUNT_NOT_FOUND: 'Tài khoản không tồn tại',
};

/** Trả 401 chuẩn RFC 6750. */
function unauthorized(res, code) {
  const challenge = code === 'TOKEN_MISSING'
    ? 'Bearer realm="api"'
    : `Bearer realm="api", error="invalid_token", error_description="${code}"`;
  res.set('WWW-Authenticate', challenge);
  return res.status(401).json({ error: MESSAGES[code], code });
}

/** Lấy token từ header "Authorization: Bearer <token>" (không phân biệt hoa thường chữ Bearer). */
function bearerToken(req) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization || '');
  return m ? m[1] : null;
}

const authenticateToken = async (req, res, next) => {
  const token = bearerToken(req);
  if (!token) return unauthorized(res, 'TOKEN_MISSING');

  let payload;
  try {
    payload = jwt.verify(token, env.jwtSecret, JWT_VERIFY_OPTIONS);
  } catch (err) {
    return unauthorized(res, err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID');
  }
  // Token đặc biệt (vd bước xác thực 2 lớp) mang `purpose` — không được dùng như token đăng nhập.
  if (payload.purpose || !Number.isInteger(payload.id)) return unauthorized(res, 'TOKEN_INVALID');

  try {
    const { rows } = await pool.query(
      'SELECT id, username, role, parent_id, trial_ends_at, features FROM users WHERE id = $1',
      [payload.id]
    );
    const row = rows[0];
    if (!row) return unauthorized(res, 'ACCOUNT_NOT_FOUND');

    // Chặn token còn hạn nhưng tài khoản dùng thử đã hết hạn (theo giá trị DB).
    if (row.trial_ends_at && new Date(row.trial_ends_at).getTime() < Date.now()) {
      return res.status(403).json({ error: 'Tài khoản dùng thử đã hết hạn', trialExpired: true });
    }

    req.user = {
      id: row.id,
      username: row.username,
      role: row.role || 'user',
      parentId: row.parent_id,
      trialEndsAt: row.trial_ends_at,
      features: resolveFeatures(row),
    };
    next();
  } catch (err) {
    logger.error('Auth lookup error:', err.message);
    next(err);
  }
};

module.exports = { authenticateToken, JWT_VERIFY_OPTIONS };
