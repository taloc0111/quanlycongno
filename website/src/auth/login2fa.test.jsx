import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LoginPage from './LoginPage';
import { useAuth } from './AuthContext';
import { mockApi } from '../test/mockApi';
import { storage } from '../services/client';
import { renderWithApp } from '../modules/money/testUtils';

const SESSION = { token: 'T-OK', username: 'loc', userId: 5, fullName: 'Lộc', role: 'user', features: {}, twofaEnabled: true, twofaRequired: false };
const PROFILE = { id: 5, username: 'loc', full_name: 'Lộc', role: 'user', features: {}, twofa_enabled: true, twofa_required: false };
const CODES = ['AAAA-1111', 'BBBB-2222', 'CCCC-3333', 'DDDD-4444', 'EEEE-5555', 'FFFF-6666', 'GGGG-7777', 'HHHH-8888', 'JJJJ-9999', 'KKKK-0000'];

/** Như AppLauncher: chưa đăng nhập → LoginPage, đăng nhập rồi → "APP". */
function Harness() {
  const { isAuthenticated, user } = useAuth();
  return isAuthenticated ? <p>APP {user?.username} {user?.twofaEnabled ? '2fa-on' : '2fa-off'}</p> : <LoginPage />;
}

async function enterPassword(username = 'Loc', password = 'secret') {
  await userEvent.type(screen.getByLabelText(/Tên đăng nhập/), username);
  await userEvent.type(screen.getByLabelText(/^Mật khẩu/), password);
  await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
}

const loginCall = (calls) => calls.filter((c) => c.path === '/auth/login').at(-1);

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
});

describe('Đăng nhập 2 lớp', () => {
  it('password → 2FA step → 6 digits auto-verify, stores device token and session', async () => {
    const { calls } = mockApi({
      'POST /auth/login': { twoFactorRequired: true, challengeToken: 'ch-1', username: 'loc' },
      'POST /auth/2fa/verify': { ...SESSION, deviceToken: 'DEV-1' },
      'GET /auth/profile': PROFILE,
    });
    renderWithApp(<Harness />);
    await enterPassword();
    expect(loginCall(calls).body).toEqual({ username: 'Loc', password: 'secret' });

    const input = await screen.findByLabelText('Mã xác thực 6 số');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(screen.getByLabelText('Ghi nhớ thiết bị này 30 ngày')).toBeChecked();
    await userEvent.type(input, '12a3456');

    await waitFor(() => expect(calls.some((c) => c.path === '/auth/2fa/verify')).toBe(true));
    expect(calls.find((c) => c.path === '/auth/2fa/verify').body).toEqual({ challengeToken: 'ch-1', code: '123456', rememberDevice: true });
    expect(await screen.findByText(/APP loc 2fa-on/)).toBeInTheDocument();
    expect(storage.get('2fa:device:loc')).toBe('DEV-1');
    expect(storage.get('token')).toBe('T-OK');
    expect(storage.getJSON('authUser')).toMatchObject({ username: 'loc', twofaEnabled: true });
  });

  it('sends the remembered device token on the next login', async () => {
    storage.set('2fa:device:loc', 'DEV-1');
    const { calls } = mockApi({ 'POST /auth/login': SESSION, 'GET /auth/profile': PROFILE });
    renderWithApp(<Harness />);
    await enterPassword('LOC');
    expect(await screen.findByText(/APP loc/)).toBeInTheDocument();
    expect(loginCall(calls).body).toEqual({ username: 'LOC', password: 'secret', deviceToken: 'DEV-1' });
  });

  it('clears an invalidated device token when the server still asks for a code', async () => {
    storage.set('2fa:device:loc', 'OLD');
    mockApi({ 'POST /auth/login': { twoFactorRequired: true, challengeToken: 'ch-2', username: 'loc' } });
    renderWithApp(<Harness />);
    await enterPassword();
    await screen.findByLabelText('Mã xác thực 6 số');
    expect(storage.get('2fa:device:loc')).toBeNull();
  });

  it('backup code path, without remembering the device', async () => {
    const { calls } = mockApi({
      'POST /auth/login': { twoFactorRequired: true, challengeToken: 'ch-3', username: 'loc' },
      'POST /auth/2fa/verify': { ...SESSION, usedBackupCode: true, backupCodesRemaining: 3 },
      'GET /auth/profile': PROFILE,
    });
    renderWithApp(<Harness />);
    await enterPassword();
    await screen.findByLabelText('Mã xác thực 6 số');
    await userEvent.click(screen.getByRole('button', { name: 'Dùng mã dự phòng' }));
    await userEvent.click(screen.getByLabelText('Ghi nhớ thiết bị này 30 ngày'));
    await userEvent.type(screen.getByLabelText('Mã dự phòng'), 'abcd-efgh');
    await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));

    await waitFor(() => expect(calls.some((c) => c.path === '/auth/2fa/verify')).toBe(true));
    expect(calls.find((c) => c.path === '/auth/2fa/verify').body).toEqual({ challengeToken: 'ch-3', code: 'ABCD-EFGH', rememberDevice: false });
    expect(await screen.findByText(/còn 3 mã/)).toBeInTheDocument();
    expect(storage.get('2fa:device:loc')).toBeNull();
  });

  it('shows the error on a wrong code and stays on the code step', async () => {
    mockApi({
      'POST /auth/login': { twoFactorRequired: true, challengeToken: 'ch-4', username: 'loc' },
      'POST /auth/2fa/verify': { status: 401, body: { error: 'Mã xác thực không đúng' } },
    });
    renderWithApp(<Harness />);
    await enterPassword();
    await userEvent.type(await screen.findByLabelText('Mã xác thực 6 số'), '000000');
    expect(await screen.findByText('Mã xác thực không đúng')).toBeInTheDocument();
    expect(screen.getByLabelText('Mã xác thực 6 số')).toHaveValue('');
    expect(storage.get('token')).toBeNull();
  });

  it('expired challenge → back to the password step with a toast', async () => {
    mockApi({
      'POST /auth/login': { twoFactorRequired: true, challengeToken: 'ch-5', username: 'loc' },
      'POST /auth/2fa/verify': { status: 401, body: { error: 'Phiên xác thực đã hết hạn, vui lòng đăng nhập lại', expired: true } },
    });
    renderWithApp(<Harness />);
    await enterPassword();
    await userEvent.type(await screen.findByLabelText('Mã xác thực 6 số'), '123456');
    expect(await screen.findByText('Phiên xác thực đã hết hạn, vui lòng đăng nhập lại')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Mật khẩu/)).toHaveValue('');
    expect(screen.queryByLabelText('Mã xác thực 6 số')).not.toBeInTheDocument();
  });

  it('"Quay lại" returns to the password step', async () => {
    mockApi({ 'POST /auth/login': { twoFactorRequired: true, challengeToken: 'ch-6', username: 'loc' } });
    renderWithApp(<Harness />);
    await enterPassword();
    await screen.findByLabelText('Mã xác thực 6 số');
    await userEvent.click(screen.getByRole('button', { name: /Quay lại/ }));
    expect(screen.getByRole('button', { name: 'Đăng nhập' })).toBeInTheDocument();
  });

  it('forced setup: QR + code → backup codes → "Vào ứng dụng" logs in', async () => {
    const { calls } = mockApi({
      'POST /auth/login': { twoFactorSetupRequired: true, setupToken: 'st-1', username: 'loc' },
      'POST /auth/2fa/setup': { secret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/QLCN:loc?secret=JBSWY3DPEHPK3PXP&issuer=QLCN', issuer: 'QLCN', account: 'loc' },
      'POST /auth/2fa/enable': { enabled: true, backupCodes: CODES, ...SESSION, token: 'T-SETUP' },
      'GET /auth/profile': PROFILE,
    });
    renderWithApp(<Harness />);
    await enterPassword();
    expect(await screen.findByText(/Quản trị viên yêu cầu tài khoản của bạn bật xác thực 2 lớp/)).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'Mã QR xác thực 2 lớp' })).toBeInTheDocument();
    const setupCall = calls.find((c) => c.path === '/auth/2fa/setup');
    expect(setupCall.body).toEqual({ setupToken: 'st-1' });

    await userEvent.type(screen.getByLabelText('Mã 6 số từ app'), '654321');
    await waitFor(() => expect(calls.some((c) => c.path === '/auth/2fa/enable')).toBe(true));
    expect(calls.find((c) => c.path === '/auth/2fa/enable').body).toEqual({ code: '654321', setupToken: 'st-1' });

    const done = await screen.findByRole('button', { name: /Vào ứng dụng/ });
    expect(done).toBeDisabled();
    expect(storage.get('token')).toBeNull(); // chưa vào app khi chưa xác nhận đã lưu mã
    await userEvent.click(screen.getByLabelText('Tôi đã lưu các mã dự phòng ở nơi an toàn'));
    await userEvent.click(done);
    expect(await screen.findByText(/APP loc 2fa-on/)).toBeInTheDocument();
    expect(storage.get('token')).toBe('T-SETUP');
  });

  it('forced setup with an expired setup token → back to password', async () => {
    mockApi({
      'POST /auth/login': { twoFactorSetupRequired: true, setupToken: 'st-x', username: 'loc' },
      'POST /auth/2fa/setup': { status: 401, body: { error: 'Phiên cài đặt đã hết hạn', expired: true } },
    });
    renderWithApp(<Harness />);
    await enterPassword();
    expect(await screen.findByText('Phiên cài đặt đã hết hạn')).toBeInTheDocument();
    const form = screen.getByRole('button', { name: 'Đăng nhập' }).closest('form');
    expect(within(form).getByLabelText(/^Mật khẩu/)).toHaveValue('');
  });
});
