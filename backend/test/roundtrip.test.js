// test/roundtrip.test.js — vé khứ hồi: ngày về + check-in chiều về riêng, Dashboard nhắc cả chiều về.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { todayLocal, addDays } = require('../utils/dates');

const today = todayLocal();
const tomorrow = addDays(today, 1);

let U;
before(async () => {
  await h.start();
  U = await h.seedUsers();
});
after(() => h.stop());

const body = (over = {}) => ({
  customerName: 'Khách Khứ Hồi', phoneNumber: '0901000001', ticketCode: 'RT001', airline: 'Vietjet Air', route: 'SGN-HAN',
  flightDate: '2026-12-20', issueDate: '2026-12-01', ticketAmount: 3000000, costAmount: 2600000, ...over,
});

test('tạo vé có ngày về; sửa không gửi returnDate thì giữ; xoá ngày về thì bỏ check-in chiều về', async () => {
  const api = h.api(U.child.token);
  const c = await api.post('/api/debts', body({ returnDate: '2026-12-27' }));
  assert.equal(c.status, 201);
  assert.equal(c.body.return_date, '2026-12-27');
  assert.equal(c.body.checked_in_return, false);

  // Vé một chiều: return_date null
  const one = await api.post('/api/debts', body({ ticketCode: 'OW001' }));
  assert.equal(one.body.return_date, null);

  // Check-in chiều về không đụng chiều đi và ngược lại
  let r = await api.put(`/api/debts/${c.body.id}/checkin`, { checkedIn: true, leg: 'return' });
  assert.equal(r.status, 200);
  assert.equal(r.body.checked_in_return, true);
  assert.equal(r.body.checked_in, false);
  r = await api.put(`/api/debts/${c.body.id}/checkin`, { checkedIn: true }); // client cũ: mặc định chiều đi
  assert.equal(r.body.checked_in, true);
  assert.equal(r.body.checked_in_return, true);

  // Client cũ sửa vé (không có khoá returnDate) → giữ nguyên ngày về + check-in chiều về
  const { returnDate, ...noReturn } = body({ notes: 'sửa' });
  assert.equal(returnDate, undefined);
  r = await api.put(`/api/debts/${c.body.id}`, noReturn);
  assert.equal(r.status, 200);
  assert.equal(r.body.return_date, '2026-12-27');
  assert.equal(r.body.checked_in_return, true);

  // Đổi ngày về → giữ check-in chiều về; xoá ngày về → thành vé một chiều, bỏ check-in chiều về
  r = await api.put(`/api/debts/${c.body.id}`, body({ returnDate: '2026-12-28' }));
  assert.equal(r.body.return_date, '2026-12-28');
  r = await api.put(`/api/debts/${c.body.id}`, body({ returnDate: '' }));
  assert.equal(r.body.return_date, null);
  assert.equal(r.body.checked_in_return, false);
});

test('validation: ngày về trước ngày đi, leg sai, check-in chiều về trên vé một chiều, quyền', async () => {
  const api = h.api(U.child.token);
  let r = await api.post('/api/debts', body({ returnDate: '2026-12-19' }));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Ngày về/);
  r = await api.post('/api/debts', body({ returnDate: '20/12/2026' }));
  assert.equal(r.status, 400);

  const rt = (await api.post('/api/debts', body({ returnDate: '2026-12-22' }))).body;
  // Sửa ngày đi sang sau ngày về đang có (client cũ không gửi returnDate) → 400
  const { returnDate, ...noReturn } = body({ flightDate: '2026-12-23' });
  assert.equal(returnDate, undefined);
  r = await api.put(`/api/debts/${rt.id}`, noReturn);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Ngày về/);

  r = await api.put(`/api/debts/${rt.id}/checkin`, { checkedIn: true, leg: 'back' });
  assert.equal(r.status, 400);

  const ow = (await api.post('/api/debts', body({ ticketCode: 'OW002' }))).body;
  r = await api.put(`/api/debts/${ow.id}/checkin`, { checkedIn: true, leg: 'return' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /không có chiều về/);

  // Người khác / đại lý cha (read-only) không đánh dấu được
  assert.equal((await h.api(U.other.token).put(`/api/debts/${rt.id}/checkin`, { checkedIn: true, leg: 'return' })).status, 404);
  assert.equal((await h.api(U.agency.token).put(`/api/debts/${rt.id}/checkin`, { checkedIn: true, leg: 'return' })).status, 404);
});

test('Dashboard: chiều về bay ngày mai cũng vào "Bay ngày mai" (leg=return, check-in riêng); vé huỷ không nhắc', async () => {
  const api = h.api(U.other.token);
  const before3 = addDays(today, -3);
  const rt = (await api.post('/api/debts', body({ customerName: 'Về Ngày Mai', flightDate: before3, returnDate: tomorrow }))).body;
  const out = (await api.post('/api/debts', body({ customerName: 'Đi Ngày Mai', ticketCode: 'OUT1', flightDate: tomorrow }))).body;
  const cancelled = (await api.post('/api/debts', body({ customerName: 'Đã Huỷ', ticketCode: 'CX1', flightDate: before3, returnDate: tomorrow }))).body;
  await h.pool.query("UPDATE debts SET status = 'cancelled' WHERE id = $1", [cancelled.id]);

  let s = (await api.get('/api/stats')).body;
  const rows = s.todo.flightsTomorrow.map((f) => [f.customer_name, f.leg, f.flight_date, f.checked_in]);
  assert.deepEqual(rows.sort(), [
    ['Về Ngày Mai', 'return', tomorrow, false],
    ['Đi Ngày Mai', 'outbound', tomorrow, false],
  ].sort());

  // Check-in chiều ĐI của vé khứ hồi không làm mất nhắc chiều về
  await api.put(`/api/debts/${rt.id}/checkin`, { checkedIn: true });
  s = (await api.get('/api/stats')).body;
  assert.equal(s.todo.flightsTomorrow.find((f) => f.id === rt.id).checked_in, false);
  // Check-in chiều về → hết nhắc
  await api.put(`/api/debts/${rt.id}/checkin`, { checkedIn: true, leg: 'return' });
  s = (await api.get('/api/stats')).body;
  assert.equal(s.todo.flightsTomorrow.find((f) => f.id === rt.id).checked_in, true);
  assert.equal(s.todo.flightsTomorrow.find((f) => f.id === out.id).checked_in, false);
});

test('đổi vé: đổi ngày về (ghi chú có "ngày về"), ngày về mới trước ngày đi → 400', async () => {
  const api = h.api(U.child.token);
  const d = (await api.post('/api/debts', body({ ticketCode: 'CHG1', returnDate: '2026-12-25' }))).body;
  let r = await api.post(`/api/debts/${d.id}/change`, { newReturnDate: '2026-12-18' });
  assert.equal(r.status, 400);
  r = await api.post(`/api/debts/${d.id}/change`, { newReturnDate: '2026-12-30', changeDate: '2026-12-02' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.return_date, '2026-12-30');
  assert.equal(r.body.flight_date, '2026-12-20');
  assert.match(r.body.notes, /ngày về 25\/12\/2026 → 30\/12\/2026/);
});

test('import: cột Ngày về (dd/mm/yyyy), ngày về trước ngày bay → lỗi dòng', async () => {
  const api = h.api(U.child.token);
  const r = await api.post('/api/debts/import', {
    rows: [
      { customerName: 'Import KH', ticketAmount: '2000000', flightDate: '10/01/2027', returnDate: '15/01/2027' },
      { customerName: 'Import Sai', ticketAmount: '2000000', flightDate: '10/01/2027', returnDate: '05/01/2027' },
      { customerName: 'Import 1 chiều', ticketAmount: '1000000', flightDate: '10/01/2027' },
    ],
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.inserted, 2);
  assert.deepEqual(r.body.errors.map((e) => [e.row, e.message]), [[3, 'Ngày về trước ngày bay']]);
  const rows = (await api.get('/api/debts')).body.filter((d) => d.customer_name.startsWith('Import'));
  assert.equal(rows.find((d) => d.customer_name === 'Import KH').return_date, '2027-01-15');
  assert.equal(rows.find((d) => d.customer_name === 'Import 1 chiều').return_date, null);
});
