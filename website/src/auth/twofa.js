// auth/twofa.js — xác thực 2 lớp (TOTP): lưu "thiết bị ghi nhớ" + gọi API 2FA. Xem docs/2FA.md.
//
// Không bao giờ console.log khoá bí mật / mã dự phòng.
import { API_URL, ApiError, api, storage } from '../services/client';
import { SESSION_ERROR_CODES, endSession } from '../services/session';

/** Khoá localStorage của deviceToken ("Ghi nhớ thiết bị này 30 ngày"). */
export const deviceKey = (username) => `2fa:device:${String(username || '').trim().toLowerCase()}`;
export const getDeviceToken = (username) => (username ? storage.get(deviceKey(username)) : null);
export const setDeviceToken = (username, token) => { if (username && token) storage.set(deviceKey(username), token); };
export const clearDeviceToken = (username) => { if (username) storage.remove(deviceKey(username)); };

/**
 * POST JSON. auth=true thì gắn Bearer nhưng KHÔNG phát 'auth:logout' khi 401 —
 * các endpoint kiểm mã (enable/disable/backup-codes) trả 401 khi nhập sai mã, không phải hết phiên.
 */
async function postJson(path, body, { auth = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = auth ? storage.get('token') : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new ApiError('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.', 0, {});
  }
  const data = await res.json().catch(() => ({}));
  // Mã sai trả 401 KHÔNG có `code`; chỉ khi server báo lỗi phiên (TOKEN_EXPIRED…) mới đăng xuất.
  if (token && res.status === 401 && SESSION_ERROR_CODES.has(data.code)) endSession(data.code === 'TOKEN_EXPIRED' ? 'expired' : 'invalid');
  if (!res.ok) throw new ApiError(data.error || `Lỗi máy chủ (${res.status})`, res.status, data);
  return data;
}

export const publicPost = (path, body) => postJson(path, body);

export const twofaApi = {
  /** Đăng nhập bước 2: { challengeToken, code, rememberDevice }. */
  verify: (body) => postJson('/auth/2fa/verify', body),
  /** Tạo khoá mới → { secret, otpauthUrl, issuer, account }. Có setupToken (bắt buộc cài lúc đăng nhập) thì gửi trong body. */
  setup: (setupToken) => (setupToken ? postJson('/auth/2fa/setup', { setupToken }) : api.post('/auth/2fa/setup', {})),
  /** Xác nhận mã → { enabled, backupCodes, (+ payload đăng nhập nếu qua setupToken) }. */
  enable: (code, setupToken) => (setupToken
    ? postJson('/auth/2fa/enable', { code, setupToken })
    : postJson('/auth/2fa/enable', { code }, { auth: true })),
  status: () => api.get('/auth/2fa/status'),
  disable: (password, code) => postJson('/auth/2fa/disable', { password, code }, { auth: true }),
  regenerateBackupCodes: (password, code) => postJson('/auth/2fa/backup-codes', { password, code }, { auth: true }),
  // Quản lý (trang Đại lý)
  setRequired: (userId, required) => api.put(`/users/${userId}/twofa`, { required }),
  reset: (userId) => api.post(`/users/${userId}/twofa/reset`, {}),
};

/** Chỉ giữ chữ số, tối đa 6. */
export const onlyDigits = (v, max = 6) => String(v || '').replace(/\D/g, '').slice(0, max);

/** "JBSWY3DPEHPK3PXP" → "JBSW Y3DP EHPK 3PXP". */
export const groupSecret = (secret) => (String(secret || '').replace(/\s+/g, '').match(/.{1,4}/g) || []).join(' ');

/** Nội dung file .txt / bản in danh sách mã dự phòng. */
export function backupCodesText(codes, account) {
  return [
    'Mã dự phòng xác thực 2 lớp — Quản Lý Công Nợ',
    account ? `Tài khoản: ${account}` : null,
    '',
    'Mỗi mã chỉ dùng được 1 lần, khi không có điện thoại.',
    'Giữ ở nơi an toàn, không gửi cho ai.',
    '',
    ...codes.map((c, i) => `${String(i + 1).padStart(2, ' ')}. ${c}`),
    '',
  ].filter((l) => l !== null).join('\n');
}

/** Tải file văn bản về máy. */
export function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Mở cửa sổ in danh sách mã dự phòng. */
export function printBackupCodes(codes, account) {
  const w = window.open('', '_blank', 'width=480,height=640');
  if (!w) return false;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Mã dự phòng 2FA</title>
    <style>body{font-family:system-ui,sans-serif;padding:24px;color:#0f172a}h1{font-size:18px;margin:0 0 4px}
    p{margin:4px 0;font-size:13px}ol{columns:2;font:16px/1.9 ui-monospace,Consolas,monospace;padding-left:28px}</style></head><body>
    <h1>Mã dự phòng xác thực 2 lớp</h1>${account ? `<p>Tài khoản: <b>${esc(account)}</b></p>` : ''}
    <p>Mỗi mã chỉ dùng 1 lần khi không có điện thoại. Giữ ở nơi an toàn.</p>
    <ol>${codes.map((c) => `<li>${esc(c)}</li>`).join('')}</ol>
    <script>window.onload=()=>{window.print();}</script></body></html>`);
  w.document.close();
  return true;
}
