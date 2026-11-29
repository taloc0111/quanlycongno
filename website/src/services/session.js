// services/session.js — vòng đời phiên đăng nhập phía trình duyệt.
//
// - Tự đăng xuất đúng lúc token hết hạn (đọc `exp` trong JWT), kể cả khi tab đang để yên
//   (kiểm lại ngay khi tab hiện lại, vì trình duyệt làm chậm timer ở tab nền).
// - Kiểm hạn trước khi gọi API: token đã hết hạn thì không gửi request vô ích.
// - Đồng bộ nhiều tab: đăng xuất ở 1 tab → các tab khác cũng thoát; đăng nhập ở tab khác → tải lại.
// - Gộp nhiều lỗi 401 cùng lúc thành 1 lần đăng xuất + 1 thông báo.
// Đăng xuất được báo qua sự kiện 'auth:logout' (AuthContext lắng nghe) và 'app:toast' (FeedbackProvider).
// URL hash được giữ nguyên → đăng nhập lại là về đúng trang đang xem.

const TOKEN_KEY = 'token';
const SESSION_KEYS = ['token', 'currentUser', 'authUser'];
const CLOCK_SKEW_MS = 5000;           // coi như hết hạn sớm 5s để tránh gửi request sát giờ
const MAX_TIMEOUT_MS = 2 ** 31 - 1;   // giới hạn của setTimeout

/** Mã lỗi backend nghĩa là "phiên không còn dùng được" (middleware/auth.js). */
export const SESSION_ERROR_CODES = new Set(['TOKEN_MISSING', 'TOKEN_EXPIRED', 'TOKEN_INVALID', 'ACCOUNT_NOT_FOUND']);

const MESSAGES = {
  expired: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.',
  invalid: 'Phiên đăng nhập không còn hợp lệ, vui lòng đăng nhập lại.',
  'other-tab': 'Bạn đã đăng xuất ở một tab khác.',
};

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  remove(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

/** Thời điểm hết hạn (epoch ms) đọc từ JWT, null nếu không đọc được / không có exp. */
export function tokenExpiry(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')));
    return Number.isFinite(json.exp) ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Token đã (hoặc sắp, trong vài giây) hết hạn. Token không có exp → coi như còn hạn (server quyết). */
export function isTokenExpired(token, now = Date.now()) {
  const exp = tokenExpiry(token);
  return exp !== null && exp - CLOCK_SKEW_MS <= now;
}

let timer = null;
let ended = false; // đã kết thúc phiên hiện tại (chống lặp khi nhiều request cùng 401); reset khi có token mới

/**
 * Kết thúc phiên: xoá token, báo AuthContext đăng xuất, hiện thông báo. Gọi nhiều lần chỉ chạy 1 lần.
 * @param {'expired'|'invalid'|'other-tab'} reason
 */
export function endSession(reason = 'invalid', message) {
  if (ended) return;
  ended = true;
  clearTimer();
  SESSION_KEYS.forEach((k) => ls.remove(k));
  window.dispatchEvent(new CustomEvent('auth:logout', { detail: { reason } }));
  const text = message || MESSAGES[reason] || MESSAGES.invalid;
  window.dispatchEvent(new CustomEvent('app:toast', { detail: { type: reason === 'other-tab' ? 'info' : 'warning', message: text } }));
}

function clearTimer() {
  if (timer) { clearTimeout(timer); timer = null; }
}

/** Lên lịch tự đăng xuất đúng lúc token hiện tại hết hạn. Gọi lại mỗi khi token đổi. */
export function scheduleExpiry() {
  clearTimer();
  const token = ls.get(TOKEN_KEY);
  if (!token) return;
  ended = false; // có token (mới) → phiên mới, cho phép xử lý hết hạn lại
  const exp = tokenExpiry(token);
  if (exp === null) return;
  const delay = exp - CLOCK_SKEW_MS - Date.now();
  if (delay <= 0) { endSession('expired'); return; }
  timer = setTimeout(() => { if (ls.get(TOKEN_KEY) === token) endSession('expired'); else scheduleExpiry(); }, Math.min(delay, MAX_TIMEOUT_MS));
}

/** Kiểm ngay (dùng khi tab hiện lại). */
export function checkNow() {
  const token = ls.get(TOKEN_KEY);
  if (token && isTokenExpired(token)) endSession('expired');
}

let started = false;
/** Gắn các listener 1 lần cho cả app. */
export function startSessionWatch() {
  if (started || typeof window === 'undefined') return;
  started = true;
  scheduleExpiry();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkNow(); });
  window.addEventListener('focus', checkNow);
  // Tab khác đổi token: đăng xuất → thoát theo; đăng nhập (token mới) → tải lại để dùng đúng phiên.
  window.addEventListener('storage', (e) => {
    if (e.key !== TOKEN_KEY && e.key !== null) return;
    if (e.key === null || e.newValue === null) {
      if (e.oldValue || e.key === null) endSession('other-tab');
    } else if (e.newValue !== e.oldValue) {
      window.location.reload();
    }
  });
}

/** Cho test: đặt lại trạng thái module. */
export function _resetSessionForTest() {
  clearTimer();
  ended = false;
}
