import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TwoFactorSetup from './TwoFactorSetup';
import ProfileApp from '../ProfileApp';
import AgencyApp from '../AgencyApp';
import { mockApi } from '../test/mockApi';
import { storage } from '../services/client';
import { ME, renderWithApp, setupSession } from '../modules/money/testUtils';

const CODES = ['AAAA-1111', 'BBBB-2222', 'CCCC-3333', 'DDDD-4444', 'EEEE-5555', 'FFFF-6666', 'GGGG-7777', 'HHHH-8888', 'JJJJ-9999', 'KKKK-0000'];
const SETUP = { secret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/QLCN:me?secret=JBSWY3DPEHPK3PXP&issuer=QLCN', issuer: 'QLCN', account: 'me' };
const PROFILE = { id: 1, username: 'me', full_name: 'Tôi', role: 'agency', features: {} };

beforeEach(() => {
  localStorage.clear();
  setupSession();
});

describe('TwoFactorSetup', () => {
  it('renders the QR + grouped secret, enables with the code, shows 10 codes; Hoàn tất needs the checkbox', async () => {
    const onDone = vi.fn();
    const onEnabled = vi.fn();
    const { calls } = mockApi({
      'POST /auth/2fa/setup': SETUP,
      'POST /auth/2fa/enable': { enabled: true, backupCodes: CODES },
      'GET /auth/profile': PROFILE,
    });
    renderWithApp(<TwoFactorSetup onDone={onDone} onEnabled={onEnabled} />);

    const img = await screen.findByRole('img', { name: 'Mã QR xác thực 2 lớp' });
    expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(screen.getByTestId('twofa-secret')).toHaveTextContent('JBSW Y3DP EHPK 3PXP');
    expect(screen.getByText(/Cài app Google Authenticator hoặc Microsoft Authenticator/)).toBeInTheDocument();
    const setupCall = calls.find((c) => c.path === '/auth/2fa/setup');
    expect(setupCall.body).toEqual({});
    expect(calls.filter((c) => c.path === '/auth/2fa/setup')).toHaveLength(1);

    await userEvent.type(screen.getByLabelText('Mã 6 số từ app'), '123456');
    await waitFor(() => expect(calls.some((c) => c.path === '/auth/2fa/enable')).toBe(true));
    expect(calls.find((c) => c.path === '/auth/2fa/enable').body).toEqual({ code: '123456' });

    const list = await screen.findByRole('list', { name: 'Mã dự phòng' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(within(list).getByText('AAAA-1111')).toBeInTheDocument();
    expect(onEnabled).toHaveBeenCalledTimes(1);

    const done = screen.getByRole('button', { name: /Hoàn tất/ });
    expect(done).toBeDisabled();
    await userEvent.click(screen.getByLabelText('Tôi đã lưu các mã dự phòng ở nơi an toàn'));
    expect(done).toBeEnabled();
    await userEvent.click(done);
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, backupCodes: CODES }));
  });

  it('shows the server error for a wrong code and does not log out', async () => {
    mockApi({
      'POST /auth/2fa/setup': SETUP,
      'POST /auth/2fa/enable': { status: 401, body: { error: 'Mã xác thực không đúng' } },
      'GET /auth/profile': PROFILE,
    });
    renderWithApp(<TwoFactorSetup onDone={() => {}} />);
    await screen.findByRole('img', { name: 'Mã QR xác thực 2 lớp' });
    await userEvent.type(screen.getByLabelText('Mã 6 số từ app'), '000000');
    expect(await screen.findByText('Mã xác thực không đúng')).toBeInTheDocument();
    expect(storage.get('token')).toBe('tok');
  });
});

describe('Hồ sơ · Xác thực 2 lớp', () => {
  it('switch off opens the disable modal and posts { password, code }', async () => {
    const { calls } = mockApi({
      'GET /auth/profile': PROFILE,
      'GET /auth/2fa/status': () => ({ enabled: !calls.some((c) => c.path === '/auth/2fa/disable'), enabledAt: '2026-11-01T00:00:00Z', required: false, backupCodesRemaining: 2 }),
      'POST /auth/2fa/disable': { ok: true },
    });
    storage.set('2fa:device:me', 'DEV');
    renderWithApp(<ProfileApp />);
    expect(await screen.findByText('Còn 2 mã dự phòng')).toBeInTheDocument();
    const sw = screen.getByRole('switch', { name: 'Xác thực 2 lớp' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(sw);

    const dialog = await screen.findByRole('dialog', { name: 'Tắt xác thực 2 lớp' });
    await userEvent.type(within(dialog).getByLabelText(/Mật khẩu hiện tại/), 'pw123456');
    await userEvent.type(within(dialog).getByLabelText(/Mã 6 số từ app/), '123456');
    await userEvent.click(within(dialog).getByRole('button', { name: /Tắt 2FA/ }));

    await waitFor(() => expect(calls.some((c) => c.path === '/auth/2fa/disable')).toBe(true));
    expect(calls.find((c) => c.path === '/auth/2fa/disable').body).toEqual({ password: 'pw123456', code: '123456' });
    expect(await screen.findByText('Đã tắt xác thực 2 lớp')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Xác thực 2 lớp' })).toHaveAttribute('aria-checked', 'false'));
    expect(storage.getJSON('authUser').twofaEnabled).toBe(false);
    expect(storage.get('2fa:device:me')).toBeNull();
  });

  it('required by admin → switch disabled with badge', async () => {
    mockApi({
      'GET /auth/profile': PROFILE,
      'GET /auth/2fa/status': { enabled: true, enabledAt: null, required: true, backupCodesRemaining: 8 },
    });
    renderWithApp(<ProfileApp />);
    expect(await screen.findByText('Quản trị yêu cầu')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Xác thực 2 lớp' })).toBeDisabled();
    expect(screen.getByText('Còn 8 mã dự phòng')).toBeInTheDocument();
  });

  it('switch on opens the setup modal', async () => {
    mockApi({
      'GET /auth/profile': PROFILE,
      'GET /auth/2fa/status': { enabled: false, enabledAt: null, required: false, backupCodesRemaining: 0 },
      'POST /auth/2fa/setup': SETUP,
    });
    renderWithApp(<ProfileApp />);
    const sw = await screen.findByRole('switch', { name: 'Xác thực 2 lớp' });
    await waitFor(() => expect(sw).toBeEnabled());
    await userEvent.click(sw);
    const dialog = await screen.findByRole('dialog', { name: 'Bật xác thực 2 lớp' });
    expect(await within(dialog).findByRole('img', { name: 'Mã QR xác thực 2 lớp' })).toBeInTheDocument();
  });
});

describe('Đại lý · cột 2FA', () => {
  const ROWS = [
    { id: 2, username: 'cap2', full_name: 'Cấp Hai', role: 'user', parent_id: 1, outstanding: '0', trial_ends_at: null, features: {}, twofa_enabled: true, twofa_required: false },
    { id: 3, username: 'moi', full_name: 'Mới', role: 'user', parent_id: 1, outstanding: '0', trial_ends_at: null, features: {}, twofa_enabled: false, twofa_required: true },
  ];
  const table = () => within(screen.getByRole('table'));
  const rowOf = (name) => within(table().getByText(name).closest('tr'));

  it('shows badges and the hint; "Bắt buộc" switch posts { required: true }', async () => {
    const { calls } = mockApi({
      'GET /auth/profile': ME,
      'GET /users': ROWS,
      'PUT /users/:id/twofa': ({ body }) => ({ id: 2, username: 'cap2', twofa_required: body.required, twofa_enabled: true }),
    });
    renderWithApp(<AgencyApp />);
    await screen.findByRole('table');
    expect(await screen.findByText(/Bắt buộc 2FA: tài khoản đó phải cài app xác thực ở lần đăng nhập kế tiếp/)).toBeInTheDocument();
    const row = rowOf('Cấp Hai');
    expect(row.getByText('Đã bật')).toBeInTheDocument();
    expect(rowOf('Mới').getByText('Chưa bật')).toBeInTheDocument();
    expect(rowOf('Mới').getByRole('switch', { name: 'Bắt buộc' })).toHaveAttribute('aria-checked', 'true');

    await userEvent.click(row.getByRole('switch', { name: 'Bắt buộc' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.path === '/users/2/twofa')).toBe(true));
    expect(calls.find((c) => c.path === '/users/2/twofa').body).toEqual({ required: true });
    expect(await screen.findByText('Đã bắt buộc 2FA cho Cấp Hai')).toBeInTheDocument();
    expect(rowOf('Cấp Hai').getByRole('switch', { name: 'Bắt buộc' })).toHaveAttribute('aria-checked', 'true');
  });

  it('rolls back the switch when the server refuses', async () => {
    mockApi({
      'GET /auth/profile': ME,
      'GET /users': ROWS,
      'PUT /users/:id/twofa': { status: 403, body: { error: 'Không có quyền' } },
    });
    renderWithApp(<AgencyApp />);
    await screen.findByRole('table');
    await userEvent.click(rowOf('Cấp Hai').getByRole('switch', { name: 'Bắt buộc' }));
    expect(await screen.findByText('Không có quyền')).toBeInTheDocument();
    await waitFor(() => expect(rowOf('Cấp Hai').getByRole('switch', { name: 'Bắt buộc' })).toHaveAttribute('aria-checked', 'false'));
  });

  it('"Tắt 2FA giúp" posts to /users/:id/twofa/reset after confirm', async () => {
    const { calls } = mockApi({
      'GET /auth/profile': ME,
      'GET /users': ROWS,
      'POST /users/:id/twofa/reset': { id: 2, username: 'cap2', twofa_enabled: false },
    });
    renderWithApp(<AgencyApp />);
    await screen.findByRole('table');
    // Tài khoản chưa bật 2FA thì không có mục này
    await userEvent.click(rowOf('Mới').getByRole('button', { name: 'Thao tác' }));
    expect(screen.queryByRole('button', { name: 'Tắt 2FA giúp (mất điện thoại)' })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    await userEvent.click(rowOf('Cấp Hai').getByRole('button', { name: 'Thao tác' }));
    await userEvent.click(screen.getByRole('button', { name: 'Tắt 2FA giúp (mất điện thoại)' }));
    const dlg = await screen.findByRole('alertdialog');
    expect(dlg).toHaveTextContent('Tắt xác thực 2 lớp của "Cấp Hai"');
    expect(calls.some((c) => c.path === '/users/2/twofa/reset')).toBe(false);
    await userEvent.click(within(dlg).getByRole('button', { name: 'Tắt 2FA' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/users/2/twofa/reset')).toBe(true));
    expect(await screen.findByText('Đã tắt 2FA của Cấp Hai')).toBeInTheDocument();
    expect(rowOf('Cấp Hai').getByText('Chưa bật')).toBeInTheDocument();
  });
});
