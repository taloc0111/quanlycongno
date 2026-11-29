// utils/totp.js — TOTP (RFC 6238) + mã hoá khoá + mã dự phòng cho xác thực 2 lớp.
// Không phụ thuộc thư viện ngoài: HMAC-SHA1, base32 RFC 4648, AES-256-GCM đều từ `crypto` của Node.
const crypto = require('crypto');

const PERIOD = 30;   // giây / bước
const DIGITS = 6;
const WINDOW = 1;    // chấp nhận lệch ±1 bước (đồng hồ điện thoại lệch tối đa ~30s)

// ---------------------------------------------------------------------------
// Base32 (RFC 4648, không padding) — định dạng khoá mà app Authenticator dùng.
// ---------------------------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error('Khoá base32 không hợp lệ');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Khoá ngẫu nhiên 160 bit (khuyến nghị RFC 4226) dạng base32. */
function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

// ---------------------------------------------------------------------------
// HOTP / TOTP
// ---------------------------------------------------------------------------
function hotp(secretBuf, counter, digits = DIGITS, algo = 'sha1') {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac(algo, secretBuf).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** Bước thời gian hiện tại (số nguyên). */
const currentStep = (nowMs = Date.now()) => Math.floor(nowMs / 1000 / PERIOD);

/** Mã TOTP tại 1 thời điểm (dùng cho test). */
function totp(secretB32, nowMs = Date.now(), opts = {}) {
  return hotp(base32Decode(secretB32), currentStep(nowMs), opts.digits || DIGITS, opts.algo || 'sha1');
}

/**
 * Kiểm mã TOTP. Trả về bước khớp (số) hoặc null.
 * `lastStep` = bước đã dùng lần trước → mọi bước ≤ lastStep bị từ chối (chống dùng lại 1 mã).
 */
function verifyTotp(secretB32, code, { nowMs = Date.now(), lastStep = null } = {}) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const key = base32Decode(secretB32);
  const step = currentStep(nowMs);
  for (let d = -WINDOW; d <= WINDOW; d += 1) {
    const s = step + d;
    if (lastStep !== null && lastStep !== undefined && s <= Number(lastStep)) continue;
    const expected = hotp(key, s);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return s;
  }
  return null;
}

/** URL otpauth:// để app Authenticator quét (QR tạo ở trình duyệt). */
function otpauthUrl({ secret, account, issuer }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(PERIOD) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

// ---------------------------------------------------------------------------
// Mã hoá khoá TOTP khi lưu DB (AES-256-GCM). Khoá: TWOFA_ENC_KEY, hoặc suy ra từ JWT_SECRET.
// ---------------------------------------------------------------------------
let cachedKey = null;
function encKey() {
  if (cachedKey) return cachedKey;
  const raw = process.env.TWOFA_ENC_KEY;
  if (raw) {
    const buf = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (buf.length !== 32) throw new Error('TWOFA_ENC_KEY phải là 32 byte (64 ký tự hex hoặc base64)');
    cachedKey = buf;
  } else {
    if (!process.env.JWT_SECRET) throw new Error('Thiếu JWT_SECRET để suy ra khoá mã hoá 2FA');
    cachedKey = Buffer.from(crypto.hkdfSync('sha256', process.env.JWT_SECRET, 'qlcn-2fa', 'totp-secret-v1', 32));
  }
  return cachedKey;
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

function decryptSecret(blob) {
  const parts = String(blob || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Khoá 2FA đã lưu không đúng định dạng');
  const [, iv, tag, ct] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// Mã dự phòng: 10 mã dạng XXXX-XXXX (bảng chữ bỏ ký tự dễ nhầm 0/O/1/I/L), lưu dạng băm.
// ---------------------------------------------------------------------------
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateBackupCodes(n = 10) {
  const codes = [];
  for (let i = 0; i < n; i += 1) {
    let s = '';
    for (let j = 0; j < 8; j += 1) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    codes.push(`${s.slice(0, 4)}-${s.slice(4)}`);
  }
  return codes;
}

/** Chuẩn hoá mã người dùng nhập: bỏ cách/gạch, viết hoa. */
const normalizeBackupCode = (code) => String(code || '').toUpperCase().replace(/[\s-]/g, '');

/** Băm mã dự phòng (gắn user id để 2 người trùng mã không trùng hash). */
const hashBackupCode = (userId, code) => crypto.createHash('sha256').update(`${userId}:${normalizeBackupCode(code)}`).digest('hex');

/** Trông giống mã dự phòng (8 ký tự hợp lệ) chứ không phải mã 6 số. */
const looksLikeBackupCode = (code) => /^[A-Z0-9]{8}$/.test(normalizeBackupCode(code));

module.exports = {
  PERIOD, DIGITS,
  base32Encode, base32Decode, generateSecret, hotp, totp, currentStep, verifyTotp, otpauthUrl,
  encryptSecret, decryptSecret,
  generateBackupCodes, normalizeBackupCode, hashBackupCode, looksLikeBackupCode,
  _resetKeyCache: () => { cachedKey = null; },
};
