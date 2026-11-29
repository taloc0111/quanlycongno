// controllers/authController.js
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const pool = require('../config/database');
const env = require('../config/env');
const logger = require('../config/logger');
const { sendMail } = require('../config/email');
const { resolveFeatures } = require('../utils/features');
const { logAudit } = require('../utils/audit');
const v = require('../utils/validate');
const { loginPayload } = require('../utils/authTokens');
const { loginGate } = require('./twofaController');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      role: user.role || 'user',
      // Mốc hết hạn dùng thử (epoch ms) nhúng vào token để middleware chặn không cần query DB.
      trialEndsAt: user.trial_ends_at ? new Date(user.trial_ends_at).getTime() : null,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpire, algorithm: 'HS256' }
  );
}

const login = async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
    const user = result.rows[0];

    // So sánh kể cả khi không tìm thấy user để tránh lộ thông tin qua thời gian phản hồi.
    const hash = user ? user.password_hash : '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinv';
    const passwordMatch = await bcrypt.compare(password, hash);

    if (!user || !passwordMatch) {
      logger.warn('Login thất bại cho username:', username);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Chặn tài khoản dùng thử đã hết hạn (trial_ends_at != null và đã qua).
    if (user.trial_ends_at && new Date(user.trial_ends_at).getTime() < Date.now()) {
      return res.status(403).json({
        error: 'Tài khoản dùng thử đã hết hạn (14 ngày). Vui lòng liên hệ để nâng cấp.',
        trialExpired: true,
      });
    }

    // Xác thực 2 lớp: đã bật → cần mã (trừ thiết bị đã ghi nhớ); bị bắt buộc mà chưa bật → phải cài trước.
    const gate = loginGate(user, req.body.deviceToken);
    if (gate) return res.json(gate);

    logAudit(null, { action: 'login', entity: 'user', entityId: user.id, summary: `Đăng nhập ${user.username}`, userId: user.id, username: user.username });
    res.json(loginPayload(user));
  } catch (error) {
    logger.error('Login error:', error.message);
    res.status(500).json({ error: 'Login failed' });
  }
};

const register = async (req, res) => {
  try {
    const username = v.str(req.body.username, { max: 50, required: true, label: 'Tên đăng nhập' });
    if (username.length < 3) throw new v.ValidationError('Tên đăng nhập phải có ít nhất 3 ký tự');
    const password = v.str(req.body.password, { required: true, label: 'Mật khẩu', trim: false });
    if (password.length < 6) throw new v.ValidationError('Mật khẩu phải có ít nhất 6 ký tự');
    const fullName = v.str(req.body.fullName, { max: 255, label: 'Họ tên' });
    const email = v.str(req.body.email, { max: 255, label: 'Email' });

    const hashed = await bcrypt.hash(password, 10);
    // Tài khoản mới = dùng thử 14 ngày kể từ lúc đăng ký.
    const result = await pool.query(
      `INSERT INTO users (username, password_hash, full_name, email, trial_ends_at)
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP + INTERVAL '14 days')
       RETURNING id, username, full_name, role, trial_ends_at, features`,
      [username, hashed, fullName, email]
    );

    const user = result.rows[0];
    const token = signToken(user);
    logAudit(null, { action: 'create', entity: 'user', entityId: user.id, summary: `Đăng ký tài khoản ${user.username}`, userId: user.id, username: user.username });
    res.status(201).json({
      token,
      username: user.username,
      userId: user.id,
      fullName: user.full_name,
      role: user.role,
      trialEndsAt: user.trial_ends_at || null,
      features: resolveFeatures(user),
    });
  } catch (error) {
    if (error instanceof v.ValidationError) return res.status(400).json({ error: error.message });
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Username đã tồn tại' });
    }
    logger.error('Register error:', error.message);
    res.status(500).json({ error: 'Register failed' });
  }
};

const getProfile = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, username, full_name, email, role, parent_id, trial_ends_at, created_at, features,
              totp_enabled AS twofa_enabled, twofa_required FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    const row = result.rows[0];
    res.json({ ...row, features: resolveFeatures(row) });
  } catch (error) {
    logger.error('Get profile error:', error.message);
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
};

// Cập nhật hồ sơ của chính mình (họ tên, email).
const updateProfile = async (req, res) => {
  try {
    const fullName = v.str(req.body.fullName, { max: 255, label: 'Họ tên' });
    const email = v.str(req.body.email, { max: 255, label: 'Email' });
    const result = await pool.query(
      `UPDATE users SET full_name = $2, email = $3 WHERE id = $1
       RETURNING id, username, full_name, email, role, features`,
      [req.user.id, fullName, email]
    );
    const row = result.rows[0];
    res.json({ ...row, features: resolveFeatures(row) });
  } catch (error) {
    if (error instanceof v.ValidationError) return res.status(400).json({ error: error.message });
    logger.error('Update profile error:', error.message);
    res.status(500).json({ error: 'Failed to update profile' });
  }
};

// Đổi mật khẩu — yêu cầu mật khẩu hiện tại.
const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Cần nhập mật khẩu hiện tại và mật khẩu mới' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự' });
    }
    const result = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    const user = result.rows[0];
    const ok = user && (await bcrypt.compare(currentPassword, user.password_hash));
    if (!ok) {
      return res.status(401).json({ error: 'Mật khẩu hiện tại không đúng' });
    }
    const hashed = await bcrypt.hash(newPassword, 10);
    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [req.user.id, hashed]);
    res.json({ message: 'Đổi mật khẩu thành công' });
  } catch (error) {
    logger.error('Change password error:', error.message);
    res.status(500).json({ error: 'Failed to change password' });
  }
};

// Quên mật khẩu: nhận email → tạo token reset (hết hạn 1h) → gửi link qua email.
// Luôn trả về thông báo chung để không lộ email nào có tồn tại.
const forgotPassword = async (req, res) => {
  const generic = { message: 'Nếu email tồn tại, chúng tôi đã gửi link đặt lại mật khẩu.' };
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Vui lòng nhập email' });

    // Email không UNIQUE trong users. Nếu nhiều tài khoản dùng chung email: chọn tài khoản
    // TẠO GẦN NHẤT (thường là tài khoản đang dùng) và ghi warn để admin rà soát — không gửi
    // nhiều link trong 1 email để tránh nhầm lẫn/lộ danh sách tài khoản.
    const found = await pool.query(
      'SELECT id, username FROM users WHERE email = $1 ORDER BY created_at DESC, id DESC',
      [email.trim()]
    );
    const user = found.rows[0];
    if (!user) return res.json(generic); // không lộ
    if (found.rows.length > 1) {
      logger.warn(`forgotPassword: email dùng chung bởi ${found.rows.length} tài khoản, chọn #${user.id} (${user.username})`);
    }

    const token = crypto.randomBytes(32).toString('hex');
    await pool.query(
      `INSERT INTO password_resets (user_id, token_hash, expires_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')`,
      [user.id, sha256(token)]
    );

    const link = `${env.appUrl}/?reset=${token}`;
    const html = `
      <p>Xin chào ${user.username},</p>
      <p>Bạn (hoặc ai đó) đã yêu cầu đặt lại mật khẩu. Bấm vào link dưới đây (hiệu lực trong 1 giờ):</p>
      <p><a href="${link}">${link}</a></p>
      <p>Nếu không phải bạn, hãy bỏ qua email này.</p>`;

    // Trả lời NGAY, không chờ SMTP (gửi email chạy nền cho nhanh).
    res.json(generic);
    sendMail({ to: email.trim(), subject: 'Đặt lại mật khẩu', html, text: link })
      .then((sent) => { if (!sent) logger.info(`[DEV] Link đặt lại mật khẩu cho ${email}: ${link}`); })
      .catch((mailErr) => {
        logger.error('Gửi email reset thất bại:', mailErr.message);
        logger.info(`[Fallback] Link đặt lại mật khẩu cho ${email}: ${link}`);
      });
    return;
  } catch (error) {
    logger.error('Forgot password error:', error.message);
    res.json(generic); // vẫn trả chung, tránh lộ lỗi
  }
};

// Đặt lại mật khẩu bằng token: kiểm tra token còn hạn + chưa dùng → đổi mật khẩu.
const resetPassword = async (req, res) => {
  try {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) return res.status(400).json({ error: 'Thiếu token hoặc mật khẩu mới' });
    if (newPassword.length < 6) return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự' });

    const found = await pool.query(
      `SELECT id, user_id FROM password_resets
       WHERE token_hash = $1 AND used = FALSE AND expires_at > CURRENT_TIMESTAMP
       ORDER BY id DESC LIMIT 1`,
      [sha256(token)]
    );
    const row = found.rows[0];
    if (!row) return res.status(400).json({ error: 'Link không hợp lệ hoặc đã hết hạn' });

    const hashed = await bcrypt.hash(newPassword, 10);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [row.user_id, hashed]);
      await client.query('UPDATE password_resets SET used = TRUE WHERE id = $1', [row.id]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    res.json({ message: 'Đổi mật khẩu thành công. Vui lòng đăng nhập lại.' });
  } catch (error) {
    logger.error('Reset password error:', error.message);
    res.status(500).json({ error: 'Đặt lại mật khẩu thất bại' });
  }
};

module.exports = { login, register, getProfile, updateProfile, changePassword, forgotPassword, resetPassword };
