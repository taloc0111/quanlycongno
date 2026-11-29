import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { twofaApi } from './twofa';
import { _resetSessionForTest } from '../services/session';

const reply = (status, body) => vi.fn(async () => ({ ok: status < 400, status, json: async () => body }));

describe('twofaApi — 401 khi kiểm mã', () => {
  let logout;
  beforeEach(() => {
    _resetSessionForTest();
    localStorage.setItem('token', 'header.eyJleHAiOjk5OTk5OTk5OTl9.sig');
    logout = vi.fn();
    window.addEventListener('auth:logout', logout);
  });
  afterEach(() => {
    window.removeEventListener('auth:logout', logout);
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('mã sai (401 không có code) → báo lỗi, KHÔNG đăng xuất', async () => {
    vi.stubGlobal('fetch', reply(401, { error: 'Mã xác thực không đúng' }));
    await expect(twofaApi.disable('pw', '123456')).rejects.toMatchObject({ status: 401, message: 'Mã xác thực không đúng' });
    expect(logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).not.toBeNull();
  });

  it('phiên hết hạn (401 TOKEN_EXPIRED) → đăng xuất', async () => {
    vi.stubGlobal('fetch', reply(401, { error: 'Phiên đăng nhập đã hết hạn', code: 'TOKEN_EXPIRED' }));
    await expect(twofaApi.regenerateBackupCodes('pw', '123456')).rejects.toMatchObject({ status: 401 });
    expect(logout).toHaveBeenCalledTimes(1);
    expect(logout.mock.calls[0][0].detail.reason).toBe('expired');
    expect(localStorage.getItem('token')).toBeNull();
  });
});
