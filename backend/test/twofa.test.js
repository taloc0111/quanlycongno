// test/twofa.test.js — xác thực 2 lớp (docs/2FA.md): TOTP, mã dự phòng, ghi nhớ thiết bị, bắt buộc theo từng đại lý.
process.env.TWOFA_RATE_MAX = '1000'; // phải đặt trước khi helpers nạp routes

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const h = require('./helpers');
const totp = require('../utils/totp');

let U;
const PERIOD_MS = 30 * 1000;

before(async () => {
  await h.start();
  U = await h.seedUsers();
});
after(h.stop);

/** Cho phép dùng lại "bước" TOTP hiện tại (giả lập thời gian đã trôi qua) để test không phải chờ 30 giây. */
const forgetLastStep = (id) => h.pool.query('UPDATE users SET totp_last_step = NULL WHERE id = $1', [id]);
const login = (user, extra = {}) => h.api().post('/api/auth/login', { username: user.username, password: user.password, ...extra });

/** Bật 2FA cho user qua API (đã đăng nhập). Trả { secret, backupCodes }. */
async function enableFor(user) {
  const s = await h.api(user.token).post('/api/auth/2fa/setup', {});
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const e = await h.api(user.token).post('/api/auth/2fa/enable', { code: totp.totp(s.body.secret) });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  await forgetLastStep(user.id);
  return { secret: s.body.secret, backupCodes: e.body.backupCodes };
}

test('mặc định 2FA tắt: login như cũ, payload có twofaEnabled=false', async () => {
  const r = await login(U.other);
  assert.equal(r.status, 200);
  assert.ok(r.body.token);
  assert.equal(r.body.twofaEnabled, false);
  assert.equal(r.body.twofaRequired, false);
  const st = await h.api(U.other.token).get('/api/auth/2fa/status');
  assert.deepEqual({ ...st.body, enabledAt: undefined }, { enabled: false, enabledAt: undefined, required: false, backupCodesRemaining: 0 });
});

test('setup: trả secret + otpauth URL, khoá lưu mã hoá (không lưu plaintext)', async () => {
  const r = await h.api(U.child.token).post('/api/auth/2fa/setup', {});
  assert.equal(r.status, 200);
  assert.match(r.body.secret, /^[A-Z2-7]{32}$/);
  assert.match(r.body.otpauthUrl, /^otpauth:\/\/totp\//);
  assert.ok(r.body.otpauthUrl.includes(`secret=${r.body.secret}`));
  const row = (await h.pool.query('SELECT totp_pending_enc, totp_enabled FROM users WHERE id = $1', [U.child.id])).rows[0];
  assert.equal(row.totp_enabled, false);
  assert.ok(row.totp_pending_enc.startsWith('v1:'));
  assert.ok(!row.totp_pending_enc.includes(r.body.secret));
  // enable với mã sai → 400, vẫn chưa bật
  const bad = await h.api(U.child.token).post('/api/auth/2fa/enable', { code: '000000' === totp.totp(r.body.secret) ? '111111' : '000000' });
  assert.equal(bad.status, 400);
  // không token → 401
  assert.equal((await h.api().post('/api/auth/2fa/setup', {})).status, 401);
});

test('bật 2FA → login cần mã; mã đúng mới ra token; chống dùng lại cùng mã', async () => {
  const { secret, backupCodes } = await enableFor(U.child);
  assert.equal(backupCodes.length, 10);
  assert.ok(backupCodes.every((c) => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c)));

  const r = await login(U.child);
  assert.equal(r.status, 200);
  assert.equal(r.body.twoFactorRequired, true);
  assert.equal(r.body.token, undefined, 'chưa qua bước 2 thì không được có token');
  const challenge = r.body.challengeToken;

  // challenge token KHÔNG dùng được như token đăng nhập
  const asBearer = await h.api(challenge).get('/api/debts');
  assert.equal(asBearer.status, 401);
  assert.equal(asBearer.body.code, 'TOKEN_INVALID');

  const wrong = await h.api().post('/api/auth/2fa/verify', { challengeToken: challenge, code: '12345' });
  assert.equal(wrong.status, 401);

  const code = totp.totp(secret);
  const ok = await h.api().post('/api/auth/2fa/verify', { challengeToken: challenge, code });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.token);
  assert.equal(ok.body.twofaEnabled, true);
  assert.equal(ok.body.deviceToken, undefined);
  assert.equal((await h.api(ok.body.token).get('/api/debts')).status, 200);

  // cùng mã dùng lại (replay) → bị từ chối
  const replay = await h.api().post('/api/auth/2fa/verify', { challengeToken: challenge, code });
  assert.equal(replay.status, 401);
});

test('challenge token sai/hết hạn/sai mục đích → 401 expired', async () => {
  const expired = jwt.sign({ id: U.child.id, purpose: '2fa-login', v: 1 }, process.env.JWT_SECRET, { algorithm: 'HS256', issuer: 'qlcn', expiresIn: -10 });
  const r1 = await h.api().post('/api/auth/2fa/verify', { challengeToken: expired, code: '123456' });
  assert.equal(r1.status, 401);
  assert.equal(r1.body.expired, true);
  const wrongPurpose = jwt.sign({ id: U.child.id, purpose: '2fa-device', v: 1 }, process.env.JWT_SECRET, { algorithm: 'HS256', issuer: 'qlcn', expiresIn: '5m' });
  assert.equal((await h.api().post('/api/auth/2fa/verify', { challengeToken: wrongPurpose, code: '123456' })).status, 401);
  assert.equal((await h.api().post('/api/auth/2fa/verify', { challengeToken: U.child.token, code: '123456' })).status, 401);
});

test('mã dự phòng: dùng 1 lần, báo số còn lại; ghi nhớ thiết bị bỏ qua bước 2', async () => {
  const row = (await h.pool.query('SELECT twofa_version FROM users WHERE id = $1', [U.child.id])).rows[0];
  const challenge = (await login(U.child)).body.challengeToken;
  // Lấy lại mã dự phòng: tạo lại qua API (cần mật khẩu + mã)
  const secretEnc = (await h.pool.query('SELECT totp_secret_enc FROM users WHERE id = $1', [U.child.id])).rows[0].totp_secret_enc;
  const secret = totp.decryptSecret(secretEnc);
  await forgetLastStep(U.child.id);
  const regen = await h.api(U.child.token).post('/api/auth/2fa/backup-codes', { password: U.child.password, code: totp.totp(secret) });
  assert.equal(regen.status, 200, JSON.stringify(regen.body));
  const codes = regen.body.backupCodes;

  const ok = await h.api().post('/api/auth/2fa/verify', { challengeToken: challenge, code: codes[0].toLowerCase().replace('-', ' '), rememberDevice: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.usedBackupCode, true);
  assert.equal(ok.body.backupCodesRemaining, 9);
  assert.ok(ok.body.deviceToken);

  // mã dự phòng đã dùng → không dùng lại được
  const again = await h.api().post('/api/auth/2fa/verify', { challengeToken: challenge, code: codes[0] });
  assert.equal(again.status, 401);

  // thiết bị đã ghi nhớ → login ra token luôn
  const remembered = await login(U.child, { deviceToken: ok.body.deviceToken });
  assert.ok(remembered.body.token, JSON.stringify(remembered.body));
  // device token của user khác không có tác dụng
  const foreign = await login(U.child, { deviceToken: jwt.sign({ id: U.other.id, purpose: '2fa-device', v: row.twofa_version }, process.env.JWT_SECRET, { algorithm: 'HS256', issuer: 'qlcn', expiresIn: '1d' }) });
  assert.equal(foreign.body.twoFactorRequired, true);

  const st = await h.api(U.child.token).get('/api/auth/2fa/status');
  assert.equal(st.body.enabled, true);
  assert.equal(st.body.backupCodesRemaining, 9);
  ok.body.deviceToken && (U.child.deviceToken = ok.body.deviceToken);
});

test('tắt 2FA: cần mật khẩu + mã; xong thì thiết bị ghi nhớ hết hiệu lực', async () => {
  const secret = totp.decryptSecret((await h.pool.query('SELECT totp_secret_enc FROM users WHERE id = $1', [U.child.id])).rows[0].totp_secret_enc);
  await forgetLastStep(U.child.id);
  const wrongPw = await h.api(U.child.token).post('/api/auth/2fa/disable', { password: `${U.child.password}x`, code: totp.totp(secret) });
  assert.equal(wrongPw.status, 401);
  const wrongCode = await h.api(U.child.token).post('/api/auth/2fa/disable', { password: U.child.password, code: '000001' });
  assert.equal(wrongCode.status, 401);
  const ok = await h.api(U.child.token).post('/api/auth/2fa/disable', { password: U.child.password, code: totp.totp(secret) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const row = (await h.pool.query('SELECT totp_enabled, totp_secret_enc FROM users WHERE id = $1', [U.child.id])).rows[0];
  assert.equal(row.totp_enabled, false);
  assert.equal(row.totp_secret_enc, null);
  assert.equal((await h.pool.query('SELECT COUNT(*)::int n FROM user_backup_codes WHERE user_id = $1', [U.child.id])).rows[0].n, 0);

  // bật lại với khoá mới → device token cũ (version cũ) không còn bỏ qua được bước 2
  await enableFor(U.child);
  const r = await login(U.child, { deviceToken: U.child.deviceToken });
  assert.equal(r.body.twoFactorRequired, true);
});

test('bắt buộc 2FA theo từng tài khoản: chỉ admin / đại lý cấp trên, trong phạm vi quản lý', async () => {
  // user thường không có quyền
  assert.equal((await h.api(U.child.token).put(`/api/users/${U.other.id}/twofa`, { required: true })).status, 403);
  // đại lý không đụng được user ngoài phạm vi
  assert.equal((await h.api(U.agency.token).put(`/api/users/${U.other.id}/twofa`, { required: true })).status, 404);
  // không tự đổi cho chính mình ở đây
  assert.equal((await h.api(U.admin.token).put(`/api/users/${U.admin.id}/twofa`, { required: true })).status, 400);
  // thiếu / sai giá trị
  assert.equal((await h.api(U.admin.token).put(`/api/users/${U.other.id}/twofa`, {})).status, 400);
  assert.equal((await h.api(U.admin.token).put(`/api/users/${U.other.id}/twofa`, { required: 'maybe' })).status, 400);

  const r = await h.api(U.admin.token).put(`/api/users/${U.other.id}/twofa`, { required: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { id: U.other.id, username: 'other', twofa_required: true, twofa_enabled: false });

  // danh sách đại lý thấy cột 2FA
  const list = await h.api(U.admin.token).get('/api/users');
  const other = list.body.find((u) => u.id === U.other.id);
  assert.equal(other.twofa_required, true);
  assert.equal(other.twofa_enabled, false);

  // ghi audit
  const audit = await h.waitFor(async () => (await h.pool.query(`SELECT * FROM audit_logs WHERE action = 'security' AND entity_id = $1`, [U.other.id])).rows[0]);
  assert.match(audit.summary, /Bắt buộc 2FA/);

  // đại lý cấp trên bật/tắt được cho user con
  const byParent = await h.api(U.agency.token).put(`/api/users/${U.child.id}/twofa`, { required: true });
  assert.equal(byParent.status, 200);
  assert.equal(byParent.body.twofa_enabled, true);
});

test('bị bắt buộc mà chưa bật: login phải cài 2FA bằng setupToken rồi mới vào được', async () => {
  const r = await login(U.other);
  assert.equal(r.status, 200);
  assert.equal(r.body.twoFactorSetupRequired, true);
  assert.equal(r.body.token, undefined);
  const setupToken = r.body.setupToken;
  assert.equal((await h.api(setupToken).get('/api/debts')).status, 401, 'setup token không phải token đăng nhập');

  const s = await h.api().post('/api/auth/2fa/setup', { setupToken });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const e = await h.api().post('/api/auth/2fa/enable', { setupToken, code: totp.totp(s.body.secret) });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.enabled, true);
  assert.equal(e.body.backupCodes.length, 10);
  assert.ok(e.body.token, 'bật xong qua setupToken thì đăng nhập luôn');
  assert.equal(e.body.twofaEnabled, true);
  assert.equal(e.body.twofaRequired, true);
  assert.equal((await h.api(e.body.token).get('/api/debts')).status, 200);

  // setupToken đã hết hiệu lực sau khi bật (version tăng)
  const reuse = await h.api().post('/api/auth/2fa/setup', { setupToken });
  assert.equal(reuse.status, 401);
  assert.equal(reuse.body.expired, true);

  // bị bắt buộc → không tự tắt được
  await forgetLastStep(U.other.id);
  const dis = await h.api(U.other.token).post('/api/auth/2fa/disable', { password: U.other.password, code: totp.totp(s.body.secret) });
  assert.equal(dis.status, 403);
});

test('setupToken hết hạn → 401 expired:true', async () => {
  const expired = jwt.sign({ id: U.other.id, purpose: '2fa-setup', v: 0 }, process.env.JWT_SECRET, { algorithm: 'HS256', issuer: 'qlcn', expiresIn: -5 });
  const r = await h.api().post('/api/auth/2fa/enable', { setupToken: expired, code: '123456' });
  assert.equal(r.status, 401);
  assert.equal(r.body.expired, true);
});

test('tắt 2FA giúp (mất điện thoại): admin/đại lý cấp trên; user đăng nhập lại không cần mã', async () => {
  // bỏ bắt buộc trước để sau khi reset user vào thẳng được
  assert.equal((await h.api(U.agency.token).put(`/api/users/${U.child.id}/twofa`, { required: false })).status, 200);
  assert.equal((await h.api(U.child.token).post(`/api/users/${U.other.id}/twofa/reset`)).status, 403);
  assert.equal((await h.api(U.agency.token).post(`/api/users/${U.other.id}/twofa/reset`)).status, 404);

  const r = await h.api(U.agency.token).post(`/api/users/${U.child.id}/twofa/reset`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { id: U.child.id, username: 'child', twofa_enabled: false, twofa_required: false });
  const l = await login(U.child);
  assert.ok(l.body.token);
  assert.equal(l.body.twofaEnabled, false);

  // reset user vẫn bị bắt buộc → lần login sau phải cài lại
  const r2 = await h.api(U.admin.token).post(`/api/users/${U.other.id}/twofa/reset`);
  assert.equal(r2.status, 200);
  assert.equal(r2.body.twofa_required, true);
  const l2 = await login(U.other);
  assert.equal(l2.body.twoFactorSetupRequired, true);
});

test('hồ sơ trả trạng thái 2FA', async () => {
  const p = await h.api(U.other.token).get('/api/auth/profile');
  assert.equal(p.status, 200);
  assert.equal(p.body.twofa_enabled, false);
  assert.equal(p.body.twofa_required, true);
});
