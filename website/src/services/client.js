// services/client.js — fetch wrapper dùng chung cho toàn app.
//
// - Tự gắn Bearer token; token đã hết hạn thì không gửi request mà kết thúc phiên luôn.
// - 401 với mã phiên (TOKEN_EXPIRED/TOKEN_INVALID/…) → kết thúc phiên (services/session.js):
//   đăng xuất, báo "Phiên đăng nhập đã hết hạn", giữ trang đang xem để đăng nhập lại là quay về.
// - 403 kèm trialExpired/featureDisabled → phát sự kiện để UI phản ứng (chặn app, ẩn menu).
// - Lỗi được ném ra dạng Error có `.status` và `.data` để trang hiển thị.
import { endSession, isTokenExpired, scheduleExpiry, SESSION_ERROR_CODES } from './session';

export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

export const storage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* private mode / bị chặn */ }
    if (key === 'token') scheduleExpiry(); // token mới → hẹn giờ tự đăng xuất theo hạn của nó
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  },
  getJSON(key, fallback = null) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  },
  setJSON(key, value) {
    this.set(key, JSON.stringify(value));
  },
};

function authHeaders() {
  const token = storage.get('token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    // Tương thích code cũ đọc err.response.data
    this.response = { status, data };
  }
}

// Backend cũ (trước bản sửa) trả 403 "Invalid or expired token" / 401 không có code khi token hỏng.
const LEGACY_SESSION_ERRORS = /invalid or expired token|access token required|tài khoản không tồn tại/i;

/** Lỗi này có nghĩa phiên đăng nhập không còn dùng được không. */
function isSessionError(status, data, sentToken) {
  if (!sentToken) return false; // request không kèm token (đăng nhập, bước 2FA…) → không phải lỗi phiên
  if (status === 401 && data?.code) return SESSION_ERROR_CODES.has(data.code);
  return (status === 401 || status === 403) && LEGACY_SESSION_ERRORS.test(data?.error || '');
}

async function handle(res, sentToken) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (isSessionError(res.status, data, sentToken)) {
      endSession(data?.code === 'TOKEN_EXPIRED' || /expired|hết hạn/i.test(data?.error || '') ? 'expired' : 'invalid');
    } else if (res.status === 403 && data?.trialExpired) {
      window.dispatchEvent(new CustomEvent('auth:trial-expired'));
    } else if (res.status === 403 && data?.featureDisabled) {
      window.dispatchEvent(new CustomEvent('auth:feature-disabled', { detail: data.featureDisabled }));
    }
    throw new ApiError(data.error || `Lỗi máy chủ (${res.status})`, res.status, data);
  }
  return data;
}

async function request(method, path, body) {
  const token = storage.get('token');
  if (token && isTokenExpired(token)) {
    endSession('expired');
    throw new ApiError('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.', 401, { code: 'TOKEN_EXPIRED' });
  }
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: authHeaders(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.', 0, {});
  }
  return handle(res, !!token);
}

export const apiGet = (path) => request('GET', path);
export const apiSend = (method, path, body) => request(method, path, body);
export const api = {
  get: apiGet,
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  del: (path) => request('DELETE', path),
};

/** Ghép query string, bỏ các giá trị rỗng. */
export const qs = (params = {}) => {
  const p = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '' && v !== 'all') p.append(k, v);
  });
  const s = p.toString();
  return s ? `?${s}` : '';
};
