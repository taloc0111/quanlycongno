// controllers/twofaController.js — xác thực 2 lớp (TOTP) theo docs/2FA.md.
// Mặc định TẮT. Người dùng tự bật/tắt; admin / đại lý cấp trên có thể BẮT BUỘC cho từng tài khoản
// hoặc tắt giúp khi mất điện thoại.
const bcrypt = require('bcryptjs');
const pool = require('../config/database');
const logger = require('../config/logger');
const { logAudit } = require('../utils/audit');
const v = require('../utils/validate');
const totp = require('../utils/totp');
const { loginPayload, signPurposeToken, verifyPurposeToken } = require('../utils/authTokens');
const { authenticateToken } = require('../middleware/auth');

const ISSUER = process.env.TWOFA_ISSUER || 'QuanLyCongNo';
const canManage = (role) => role === 'admin' || role === 'agency';

const USER_COLS = `id, username, full_name, email, role, parent_id, trial_ends_at, features, password_hash,
  totp_secret_enc, totp_pending_enc, totp_enabled, totp_enabled_at, totp_last_step, twofa_required, twofa_version`;

const loadUser = async (client, id, lock = false) => (
  await client.query(`SELECT ${USER_COLS} FROM users WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])
).rows[0] || null;

const bad = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });
const EXPIRED = { error: 'Phiên xác thực đã hết hạn, vui lòng đăng nhập lại', expired: true };

/**
 * Kiểm 1 mã (TOTP 6 số hoặc mã dự phòng) cho user đã bật 2FA, trong transaction đã khoá dòng user.
 * Đúng thì ghi nhận (chống dùng lại TOTP / đánh dấu mã dự phòng đã dùng).
 * @returns {Promise<{ok:boolean, usedBackupCode?:boolean, backupCodesRemaining?:number, broken?:boolean}>}
 */
async function consumeCode(client, user, rawCode) {
  const code = String(rawCode || '').trim();
  if (/^\d{6}$/.test(code.replace(/\s+/g, ''))) {
    let secret;
    try { secret = totp.decryptSecret(user.totp_secret_enc); } catch (e) {
      logger.error(`2FA: không giải mã được khoá của user ${user.id}:`, e.message);
      return { ok: false, broken: true };
    }
    const step = totp.verifyTotp(secret, code, { lastStep: user.totp_last_step });
    if (step === null) return { ok: false };
    await client.query('UPDATE users SET totp_last_step = $2 WHERE id = $1', [user.id, step]);
    return { ok: true };
  }
  if (totp.looksLikeBackupCode(code)) {
    const hit = await client.query(
      `UPDATE user_backup_codes SET used_at = CURRENT_TIMESTAMP
        WHERE id = (SELECT id FROM user_backup_codes WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL LIMIT 1)
        RETURNING id`,
      [user.id, totp.hashBackupCode(user.id, code)]
    );
    if (!hit.rows.length) return { ok: false };
    const left = await client.query('SELECT COUNT(*)::int n FROM user_backup_codes WHERE user_id = $1 AND used_at IS NULL', [user.id]);
    return { ok: true, usedBackupCode: true, backupCodesRemaining: left.rows[0].n };
  }
  return { ok: false };
}

/** Thay toàn bộ mã dự phòng, trả về mã gốc (chỉ hiện 1 lần). */
async function replaceBackupCodes(client, userId) {
  const codes = totp.generateBackupCodes(10);
  await client.query('DELETE FROM user_backup_codes WHERE user_id = $1', [userId]);
  for (const c of codes) {
    await client.query('INSERT INTO user_backup_codes (user_id, code_hash) VALUES ($1, $2)', [userId, totp.hashBackupCode(userId, c)]);
  }
  return codes;
}

/**
 * Gọi từ POST /auth/login sau khi đúng mật khẩu. Trả null nếu được vào luôn, hoặc body bước 2FA.
 */
function loginGate(user, deviceToken) {
  if (user.totp_enabled) {
    const dev = verifyPurposeToken(deviceToken, '2fa-device');
    if (dev && dev.id === user.id && dev.v === (user.twofa_version || 0)) return null;
    return { twoFactorRequired: true, challengeToken: signPurposeToken(user, '2fa-login'), username: user.username };
  }
  if (user.twofa_required) {
    return { twoFactorSetupRequired: true, setupToken: signPurposeToken(user, '2fa-setup'), username: user.username };
  }
  return null;
}

// ---------------------------------------------------------------------------
// POST /auth/2fa/verify { challengeToken, code, rememberDevice }
// ---------------------------------------------------------------------------
const verifyLogin = async (req, res) => {
  const ch = verifyPurposeToken(req.body.challengeToken, '2fa-login');
  if (!ch) return res.status(401).json(EXPIRED);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await loadUser(client, ch.id, true);
    if (!user || !user.totp_enabled || ch.v !== (user.twofa_version || 0)) {
      await client.query('ROLLBACK');
      return res.status(401).json(EXPIRED);
    }
    if (user.trial_ends_at && new Date(user.trial_ends_at).getTime() < Date.now()) {
      await client.query('ROLLBACK');
      return bad(res, 403, 'Tài khoản dùng thử đã hết hạn (14 ngày). Vui lòng liên hệ để nâng cấp.', { trialExpired: true });
    }
    const r = await consumeCode(client, user, req.body.code);
    if (!r.ok) {
      await client.query('ROLLBACK');
      if (r.broken) return bad(res, 409, 'Không đọc được khoá xác thực 2 lớp. Nhờ quản trị viên tắt 2FA giúp rồi cài lại.');
      logger.warn('2FA: mã sai cho user', user.username);
      return bad(res, 401, 'Mã xác thực không đúng');
    }
    await client.query('COMMIT');
    const body = loginPayload(user);
    if (req.body.rememberDevice === true || req.body.rememberDevice === 'true') body.deviceToken = signPurposeToken(user, '2fa-device');
    if (r.usedBackupCode) {
      body.usedBackupCode = true;
      body.backupCodesRemaining = r.backupCodesRemaining;
    }
    logAudit(null, {
      action: 'login', entity: 'user', entityId: user.id, userId: user.id, username: user.username,
      summary: `Đăng nhập ${user.username} (2FA${r.usedBackupCode ? ', dùng mã dự phòng' : ''})`,
    });
    res.json(body);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    logger.error('2FA verify error:', error.message);
    bad(res, 500, 'Xác thực thất bại');
  } finally {
    client.release();
  }
};

/**
 * Xác định user cho setup/enable: body.setupToken (đăng nhập bị bắt buộc cài) hoặc Bearer token thường.
 * Trả { userId, viaSetupToken } hoặc đã trả lỗi (null).
 */
async function resolveSetupActor(req, res) {
  if (req.body.setupToken) {
    const st = verifyPurposeToken(req.body.setupToken, '2fa-setup');
    if (!st) { res.status(401).json(EXPIRED); return null; }
    return { userId: st.id, viaSetupToken: true, v: st.v };
  }
  // Không có setupToken → bắt buộc đăng nhập bình thường.
  const result = await new Promise((resolve) => {
    authenticateToken(req, res, (err) => resolve(err ? 'error' : 'ok'))
      .then(() => resolve(req.user ? 'ok' : 'denied'))
      .catch(() => resolve('error'));
  });
  if (result === 'error') { if (!res.headersSent) bad(res, 500, 'Xác thực thất bại'); return null; }
  if (result !== 'ok' || !req.user) return null; // authenticateToken đã trả 401/403
  return { userId: req.user.id, viaSetupToken: false };
}

// ---------------------------------------------------------------------------
// POST /auth/2fa/setup — tạo khoá mới (chưa bật tới khi nhập đúng mã).
// ---------------------------------------------------------------------------
const setup = async (req, res) => {
  const actor = await resolveSetupActor(req, res);
  if (!actor) return;
  try {
    const user = await loadUser(pool, actor.userId);
    if (!user || (actor.viaSetupToken && actor.v !== (user.twofa_version || 0))) return res.status(401).json(EXPIRED);
    if (user.totp_enabled) return bad(res, 400, 'Xác thực 2 lớp đang bật rồi');
    const secret = totp.generateSecret();
    await pool.query('UPDATE users SET totp_pending_enc = $2 WHERE id = $1', [user.id, totp.encryptSecret(secret)]);
    res.json({ secret, otpauthUrl: totp.otpauthUrl({ secret, account: user.username, issuer: ISSUER }), issuer: ISSUER, account: user.username });
  } catch (error) {
    logger.error('2FA setup error:', error.message);
    bad(res, 500, 'Không tạo được khoá xác thực');
  }
};

// ---------------------------------------------------------------------------
// POST /auth/2fa/enable { code, setupToken? }
// ---------------------------------------------------------------------------
const enable = async (req, res) => {
  const actor = await resolveSetupActor(req, res);
  if (!actor) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await loadUser(client, actor.userId, true);
    if (!user || (actor.viaSetupToken && actor.v !== (user.twofa_version || 0))) {
      await client.query('ROLLBACK');
      return res.status(401).json(EXPIRED);
    }
    if (user.totp_enabled) { await client.query('ROLLBACK'); return bad(res, 400, 'Xác thực 2 lớp đang bật rồi'); }
    if (!user.totp_pending_enc) { await client.query('ROLLBACK'); return bad(res, 400, 'Chưa tạo khoá. Hãy bắt đầu lại bước quét mã QR.'); }
    const secret = totp.decryptSecret(user.totp_pending_enc);
    const step = totp.verifyTotp(secret, req.body.code);
    if (step === null) { await client.query('ROLLBACK'); return bad(res, 400, 'Mã không đúng. Kiểm tra lại mã 6 số trên app (giờ điện thoại phải để tự động).'); }
    const upd = await client.query(
      `UPDATE users SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL, totp_enabled = TRUE,
              totp_enabled_at = CURRENT_TIMESTAMP, totp_last_step = $2, twofa_version = twofa_version + 1
        WHERE id = $1 RETURNING ${USER_COLS}`,
      [user.id, step]
    );
    const codes = await replaceBackupCodes(client, user.id);
    await client.query('COMMIT');
    const fresh = upd.rows[0];
    logAudit(actor.viaSetupToken ? null : req, {
      action: 'security', entity: 'user', entityId: user.id, userId: user.id, username: user.username,
      summary: `Bật xác thực 2 lớp cho ${user.username}`,
    });
    const body = { enabled: true, backupCodes: codes };
    if (actor.viaSetupToken) Object.assign(body, loginPayload(fresh));
    res.json(body);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    logger.error('2FA enable error:', error.message);
    bad(res, 500, 'Bật xác thực 2 lớp thất bại');
  } finally {
    client.release();
  }
};

// ---------------------------------------------------------------------------
// GET /auth/2fa/status
// ---------------------------------------------------------------------------
const status = async (req, res) => {
  try {
    const u = await loadUser(pool, req.user.id);
    const left = await pool.query('SELECT COUNT(*)::int n FROM user_backup_codes WHERE user_id = $1 AND used_at IS NULL', [req.user.id]);
    res.json({ enabled: !!u.totp_enabled, enabledAt: u.totp_enabled_at, required: !!u.twofa_required, backupCodesRemaining: u.totp_enabled ? left.rows[0].n : 0 });
  } catch (error) {
    logger.error('2FA status error:', error.message);
    bad(res, 500, 'Không đọc được trạng thái 2FA');
  }
};

/** Kiểm mật khẩu + mã (dùng cho tắt 2FA và tạo lại mã dự phòng). */
async function checkPasswordAndCode(client, user, body) {
  const password = v.str(body.password, { required: true, label: 'Mật khẩu', trim: false });
  if (!(await bcrypt.compare(password, user.password_hash))) return { status: 401, error: 'Mật khẩu không đúng' };
  const r = await consumeCode(client, user, body.code);
  if (!r.ok) return { status: 401, error: r.broken ? 'Không đọc được khoá 2FA, nhờ quản trị viên tắt giúp' : 'Mã xác thực không đúng' };
  return null;
}

// ---------------------------------------------------------------------------
// POST /auth/2fa/disable { password, code }
// ---------------------------------------------------------------------------
const disable = async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await loadUser(client, req.user.id, true);
    if (!user.totp_enabled) { await client.query('ROLLBACK'); return bad(res, 400, 'Xác thực 2 lớp chưa bật'); }
    if (user.twofa_required) { await client.query('ROLLBACK'); return bad(res, 403, 'Quản trị yêu cầu tài khoản này bật 2FA'); }
    const err = await checkPasswordAndCode(client, user, req.body);
    if (err) { await client.query('ROLLBACK'); return bad(res, err.status, err.error); }
    await client.query(
      `UPDATE users SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_enabled = FALSE, totp_enabled_at = NULL,
              totp_last_step = NULL, twofa_version = twofa_version + 1 WHERE id = $1`,
      [user.id]
    );
    await client.query('DELETE FROM user_backup_codes WHERE user_id = $1', [user.id]);
    await client.query('COMMIT');
    logAudit(req, { action: 'security', entity: 'user', entityId: user.id, summary: `Tắt xác thực 2 lớp của ${user.username}` });
    res.json({ enabled: false });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error instanceof v.ValidationError) return bad(res, 400, error.message);
    logger.error('2FA disable error:', error.message);
    bad(res, 500, 'Tắt xác thực 2 lớp thất bại');
  } finally {
    client.release();
  }
};

// ---------------------------------------------------------------------------
// POST /auth/2fa/backup-codes { password, code }
// ---------------------------------------------------------------------------
const regenerateBackupCodes = async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await loadUser(client, req.user.id, true);
    if (!user.totp_enabled) { await client.query('ROLLBACK'); return bad(res, 400, 'Xác thực 2 lớp chưa bật'); }
    const err = await checkPasswordAndCode(client, user, req.body);
    if (err) { await client.query('ROLLBACK'); return bad(res, err.status, err.error); }
    const codes = await replaceBackupCodes(client, user.id);
    await client.query('COMMIT');
    logAudit(req, { action: 'security', entity: 'user', entityId: user.id, summary: `Tạo lại mã dự phòng 2FA cho ${user.username}` });
    res.json({ backupCodes: codes });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error instanceof v.ValidationError) return bad(res, 400, error.message);
    logger.error('2FA backup codes error:', error.message);
    bad(res, 500, 'Tạo mã dự phòng thất bại');
  } finally {
    client.release();
  }
};

// ---------------------------------------------------------------------------
// Quản lý (trang Đại lý): PUT /users/:id/twofa { required }, POST /users/:id/twofa/reset
// ---------------------------------------------------------------------------
function managedTarget(req, res) {
  if (!canManage(req.scope.role)) { bad(res, 403, 'Không có quyền'); return null; }
  const id = v.idParam(req.params.id);
  if (id === req.user.id) { bad(res, 400, 'Dùng trang Hồ sơ để đổi cài đặt 2FA của bạn'); return null; }
  if (!req.scope.userIds.includes(id)) { bad(res, 404, 'User not found'); return null; }
  return id;
}

const setRequired = async (req, res) => {
  const id = managedTarget(req, res);
  if (id === null) return;
  const required = v.bool(req.body.required, { label: 'Bắt buộc 2FA' });
  if (required === null) throw new v.ValidationError('Thiếu giá trị Bắt buộc 2FA (true/false)');
  try {
    const r = await pool.query(
      'UPDATE users SET twofa_required = $2 WHERE id = $1 RETURNING id, username, twofa_required, totp_enabled AS twofa_enabled',
      [id, required]
    );
    if (!r.rows.length) return bad(res, 404, 'User not found');
    logAudit(req, { action: 'security', entity: 'user', entityId: id, summary: `${required ? 'Bắt buộc' : 'Bỏ bắt buộc'} 2FA cho ${r.rows[0].username}` });
    res.json(r.rows[0]);
  } catch (error) {
    logger.error('2FA set required error:', error.message);
    bad(res, 500, 'Cập nhật thất bại');
  }
};

const resetForUser = async (req, res) => {
  const id = managedTarget(req, res);
  if (id === null) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `UPDATE users SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_enabled = FALSE, totp_enabled_at = NULL,
              totp_last_step = NULL, twofa_version = twofa_version + 1
        WHERE id = $1 RETURNING id, username, twofa_required`,
      [id]
    );
    if (!r.rows.length) { await client.query('ROLLBACK'); return bad(res, 404, 'User not found'); }
    await client.query('DELETE FROM user_backup_codes WHERE user_id = $1', [id]);
    await client.query('COMMIT');
    logAudit(req, { action: 'security', entity: 'user', entityId: id, summary: `Tắt 2FA giúp ${r.rows[0].username} (mất điện thoại)` });
    res.json({ id, username: r.rows[0].username, twofa_enabled: false, twofa_required: r.rows[0].twofa_required });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    logger.error('2FA reset error:', error.message);
    bad(res, 500, 'Tắt 2FA thất bại');
  } finally {
    client.release();
  }
};

module.exports = { loginGate, verifyLogin, setup, enable, status, disable, regenerateBackupCodes, setRequired, resetForUser };
