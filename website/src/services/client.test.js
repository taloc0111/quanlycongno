import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, qs, ApiError, storage } from './client';
import { _resetSessionForTest, tokenExpiry, isTokenExpired, startSessionWatch } from './session';
import { mockApi } from '../test/mockApi';

// JWT giả (không cần chữ ký — client chỉ đọc `exp`).
const b64url = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwtWithExp = (expSec) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ id: 1, exp: expSec })}.sig`;
const inSeconds = (s) => Math.floor(Date.now() / 1000) + s;

function listen(name) {
  const fn = vi.fn();
  window.addEventListener(name, fn);
  return { fn, off: () => window.removeEventListener(name, fn) };
}

beforeEach(() => { localStorage.clear(); _resetSessionForTest(); });
afterEach(() => { vi.useRealTimers(); });

describe('client', () => {
  it('qs drops empty and "all" values', () => {
    expect(qs({ agencyId: '', month: 'all', q: 'x', n: 0 })).toBe('?q=x&n=0');
    expect(qs({})).toBe('');
  });

  it('adds bearer token and parses JSON', async () => {
    storage.set('token', 'abc');
    const { calls, fetch } = mockApi({ 'GET /debts': [{ id: 1 }] });
    const data = await api.get('/debts');
    expect(data).toEqual([{ id: 1 }]);
    expect(calls[0].path).toBe('/debts');
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer abc');
  });

  it('dispatches auth:feature-disabled on 403 featureDisabled', async () => {
    storage.set('token', 'abc');
    mockApi({ 'GET /ticket-watches': { status: 403, body: { error: 'Chưa bật', featureDisabled: 'fareWatch' } } });
    const l = listen('auth:feature-disabled');
    await expect(api.get('/ticket-watches')).rejects.toBeInstanceOf(ApiError);
    expect(l.fn.mock.calls[0][0].detail).toBe('fareWatch');
    l.off();
  });

  it('wraps network failures in a friendly message', async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(api.post('/x', {})).rejects.toMatchObject({ status: 0, message: expect.stringContaining('Không kết nối') });
  });
});

describe('phiên đăng nhập hết hạn → bắt đăng nhập lại', () => {
  it('401 TOKEN_EXPIRED: xoá phiên, phát auth:logout + thông báo "hết hạn"', async () => {
    storage.set('token', 'abc');
    storage.set('authUser', '{"id":1}');
    mockApi({ 'GET /stats': { status: 401, body: { error: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại', code: 'TOKEN_EXPIRED' } } });
    const logout = listen('auth:logout');
    const toast = listen('app:toast');
    await expect(api.get('/stats')).rejects.toMatchObject({ status: 401 });
    expect(logout.fn).toHaveBeenCalledTimes(1);
    expect(logout.fn.mock.calls[0][0].detail.reason).toBe('expired');
    expect(toast.fn.mock.calls[0][0].detail).toMatchObject({ type: 'warning', message: expect.stringMatching(/hết hạn/) });
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('authUser')).toBeNull();
    logout.off(); toast.off();
  });

  it('backend cũ trả 403 "Invalid or expired token" (đúng lỗi trong ảnh) cũng đăng xuất', async () => {
    storage.set('token', 'abc');
    mockApi({ 'GET /stats': { status: 403, body: { error: 'Invalid or expired token' } } });
    const logout = listen('auth:logout');
    await expect(api.get('/stats')).rejects.toBeInstanceOf(ApiError);
    expect(logout.fn).toHaveBeenCalledTimes(1);
    logout.off();
  });

  it('nhiều request cùng bị 401 → chỉ 1 lần đăng xuất, 1 thông báo', async () => {
    storage.set('token', 'abc');
    mockApi({ 'GET /a': { status: 401, body: { code: 'TOKEN_INVALID', error: 'x' } }, 'GET /b': { status: 401, body: { code: 'TOKEN_INVALID', error: 'x' } } });
    const logout = listen('auth:logout');
    const toast = listen('app:toast');
    await Promise.allSettled([api.get('/a'), api.get('/b'), api.get('/a')]);
    expect(logout.fn).toHaveBeenCalledTimes(1);
    expect(toast.fn).toHaveBeenCalledTimes(1);
    logout.off(); toast.off();
  });

  it('401 không phải lỗi phiên (vd sai mật khẩu hiện tại) → KHÔNG đăng xuất', async () => {
    storage.set('token', 'abc');
    mockApi({ 'PUT /auth/password': { status: 401, body: { error: 'Mật khẩu hiện tại không đúng' } } });
    const logout = listen('auth:logout');
    await expect(api.put('/auth/password', {})).rejects.toMatchObject({ status: 401, message: 'Mật khẩu hiện tại không đúng' });
    expect(logout.fn).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBe('abc');
    logout.off();
  });

  it('request không kèm token (vd bước đăng nhập) bị 401 → không phát đăng xuất', async () => {
    mockApi({ 'POST /auth/2fa/verify': { status: 401, body: { error: 'Mã xác thực không đúng' } } });
    const logout = listen('auth:logout');
    await expect(api.post('/auth/2fa/verify', {})).rejects.toMatchObject({ status: 401 });
    expect(logout.fn).not.toHaveBeenCalled();
    logout.off();
  });

  it('token đã hết hạn ở máy → không gọi API, đăng xuất ngay', async () => {
    localStorage.setItem('token', jwtWithExp(inSeconds(-60)));
    const { fetch } = mockApi({ 'GET /stats': {} });
    const logout = listen('auth:logout');
    await expect(api.get('/stats')).rejects.toMatchObject({ status: 401, data: { code: 'TOKEN_EXPIRED' } });
    expect(fetch).not.toHaveBeenCalled();
    expect(logout.fn).toHaveBeenCalledTimes(1);
    logout.off();
  });

  it('tự đăng xuất đúng lúc token hết hạn dù không bấm gì', () => {
    vi.useFakeTimers();
    const logout = listen('auth:logout');
    storage.set('token', jwtWithExp(inSeconds(65))); // hẹn giờ theo exp (trừ 5s dự phòng)
    vi.advanceTimersByTime(55_000);
    expect(logout.fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(logout.fn).toHaveBeenCalledTimes(1);
    expect(logout.fn.mock.calls[0][0].detail.reason).toBe('expired');
    logout.off();
  });

  it('đọc exp từ JWT; token không có exp coi như còn hạn (server quyết)', () => {
    const t = jwtWithExp(inSeconds(3600));
    expect(tokenExpiry(t)).toBeGreaterThan(Date.now());
    expect(isTokenExpired(t)).toBe(false);
    expect(isTokenExpired(jwtWithExp(inSeconds(2)))).toBe(true); // trong 5s dự phòng
    expect(isTokenExpired('abc')).toBe(false);
    expect(tokenExpiry('not.a.jwt')).toBeNull();
  });

  it('đăng xuất ở tab khác → tab này cũng thoát', () => {
    startSessionWatch();
    localStorage.setItem('token', 'abc');
    const logout = listen('auth:logout');
    window.dispatchEvent(new StorageEvent('storage', { key: 'token', oldValue: 'abc', newValue: null }));
    expect(logout.fn).toHaveBeenCalledTimes(1);
    expect(logout.fn.mock.calls[0][0].detail.reason).toBe('other-tab');
    logout.off();
  });
});
