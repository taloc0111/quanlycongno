// routes/auth.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const { login, register, getProfile, updateProfile, changePassword, forgotPassword, resetPassword } = require('../controllers/authController');
const { authenticateToken } = require('../middleware/auth');
const twofa = require('../controllers/twofaController');

const router = express.Router();

// Xác thực 2 lớp (docs/2FA.md): verify/setup/enable dùng được khi CHƯA có phiên (challenge/setup token)
// nên giới hạn tần suất chặt: 10 lần / 15 phút / IP (TWOFA_RATE_MAX để chỉnh, vd trong test).
const twofaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.TWOFA_RATE_MAX) || 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Quá nhiều lần nhập mã. Vui lòng đợi 15 phút.' },
});

// Chống brute-force: tối đa 10 lần thử đăng nhập / 15 phút / IP.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Quá nhiều lần thử. Vui lòng đợi 15 phút.' },
});

router.post('/login', authLimiter, login);
router.post('/register', authLimiter, register);
router.post('/forgot-password', authLimiter, forgotPassword);
router.post('/reset-password', authLimiter, resetPassword);
router.post('/2fa/verify', twofaLimiter, twofa.verifyLogin);
router.post('/2fa/setup', twofaLimiter, twofa.setup);
router.post('/2fa/enable', twofaLimiter, twofa.enable);
router.get('/2fa/status', authenticateToken, twofa.status);
router.post('/2fa/disable', twofaLimiter, authenticateToken, twofa.disable);
router.post('/2fa/backup-codes', twofaLimiter, authenticateToken, twofa.regenerateBackupCodes);

router.get('/profile', authenticateToken, getProfile);
router.put('/profile', authenticateToken, updateProfile);
router.put('/password', authenticateToken, changePassword);

module.exports = router;
