// test/session.test.js — lỗi xác thực theo RFC 6750: 401 + WWW-Authenticate + code máy đọc được.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const h = require('./helpers');

let U;
before(async () => {
  await h.start();
  U = await h.seedUsers();
});
after(() => h.stop());

const get = (headers) => fetch(`${h.baseUrl()}/api/debts`, { headers });

test('không có token → 401 TOKEN_MISSING + WWW-Authenticate', async () => {
  const r = await get({});
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'), 'Bearer realm="api"');
  assert.equal((await r.json()).code, 'TOKEN_MISSING');
});

test('token hết hạn → 401 TOKEN_EXPIRED (không còn 403)', async () => {
  const expired = jwt.sign({ id: U.child.id, username: 'child', role: 'user' }, process.env.JWT_SECRET, { expiresIn: -10 });
  const r = await get({ Authorization: `Bearer ${expired}` });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /error="invalid_token", error_description="TOKEN_EXPIRED"/);
  const body = await r.json();
  assert.equal(body.code, 'TOKEN_EXPIRED');
  assert.match(body.error, /hết hạn/);
});

test('token sai chữ ký / rác / sai thuật toán / có purpose → 401 TOKEN_INVALID', async () => {
  const wrongKey = jwt.sign({ id: U.child.id }, 'khoa-khac-hoan-toan-1234567890abcdef', { expiresIn: '1h' });
  const noneAlg = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ id: U.child.id })).toString('base64url')}.`;
  const hs512 = jwt.sign({ id: U.child.id }, process.env.JWT_SECRET, { expiresIn: '1h', algorithm: 'HS512' });
  const purpose = jwt.sign({ id: U.child.id, purpose: '2fa-login' }, process.env.JWT_SECRET, { expiresIn: '5m' });
  for (const t of [wrongKey, 'abc.def.ghi', noneAlg, hs512, purpose]) {
    const r = await get({ Authorization: `Bearer ${t}` });
    assert.equal(r.status, 401, `token ${t.slice(0, 20)}…`);
    assert.equal((await r.json()).code, 'TOKEN_INVALID');
  }
});

test('"bearer" viết thường vẫn nhận; tài khoản đã xoá → 401 ACCOUNT_NOT_FOUND', async () => {
  assert.equal((await get({ Authorization: `bearer ${U.child.token}` })).status, 200);
  const ghost = jwt.sign({ id: 999999, username: 'ghost', role: 'user' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const r = await get({ Authorization: `Bearer ${ghost}` });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).code, 'ACCOUNT_NOT_FOUND');
});

test('token đăng nhập phát ra dùng HS256 và vẫn hợp lệ', async () => {
  const r = await h.api().post('/api/auth/login', { username: 'child', password: h.TEST_PASSWORD });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(Buffer.from(r.body.token.split('.')[0], 'base64url')).alg, 'HS256');
  assert.equal((await get({ Authorization: `Bearer ${r.body.token}` })).status, 200);
});
