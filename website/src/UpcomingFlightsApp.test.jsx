import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FeedbackProvider } from './ui/FeedbackContext';
import UpcomingFlightsApp from './UpcomingFlightsApp';
import { mockApi } from './test/mockApi';
import { storage } from './services/client';
import { today, addDays } from './utils/format';

const D = (n) => addDays(today(), n);
const DEBTS = [
  // Khứ hồi: chiều đi đã qua, chiều về bay ngày mai
  { id: 1, user_id: 1, customer_name: 'Khách Về', route: 'SGN-HAN', airline: 'Vietjet Air', ticket_code: 'RT1', flight_date: D(-3), return_date: D(1), checked_in: true, checked_in_return: false },
  // Khứ hồi: cả 2 chiều trong 7 ngày
  { id: 2, user_id: 1, customer_name: 'Khách Hai Chiều', route: 'HAN-PQC-HAN', ticket_code: 'RT2', flight_date: D(2), return_date: D(5), checked_in: false, checked_in_return: false },
  // Một chiều
  { id: 3, user_id: 1, customer_name: 'Khách Một Chiều', route: 'DAD-SGN', ticket_code: 'OW1', flight_date: D(1), return_date: null, checked_in: false },
  // Vé huỷ: không nhắc
  { id: 4, user_id: 1, customer_name: 'Khách Huỷ', route: 'SGN-HAN', flight_date: D(1), return_date: D(3), status: 'cancelled' },
];

beforeEach(() => storage.set('token', 'tok'));

const setup = () => {
  const api = mockApi({
    'GET /debts': DEBTS,
    'GET /airlines': [],
    'PUT /debts/:id/checkin': ({ body }) => ({ ok: true, ...body }),
  });
  render(<FeedbackProvider><UpcomingFlightsApp /></FeedbackProvider>);
  return api;
};

/** Thẻ chuyến bay chứa tên khách + nhãn chiều (nếu có). */
const card = (name, leg) => screen.getAllByText(name)
  .map((el) => el.closest('.card'))
  .find((c) => !leg || within(c).queryByText(leg));

describe('Sắp bay — vé khứ hồi', () => {
  it('chiều về hiện như 1 chuyến riêng (chặng đảo), vé huỷ không hiện, đếm cả chiều về', async () => {
    setup();
    await screen.findAllByText('Khách Về');
    // Khách Về: chỉ chiều về trong khoảng 7 ngày, chặng đảo SGN-HAN → HAN-SGN
    const ve = card('Khách Về', 'Chiều về');
    expect(ve).toBeTruthy();
    expect(within(ve).getByText('HAN-SGN')).toBeInTheDocument();
    expect(within(ve).getByRole('switch', { name: 'Đã check-in chiều về' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText('Khách Huỷ')).toBeNull();

    // Khách Hai Chiều: 2 thẻ, chặng đi HAN-PQC, chặng về PQC-HAN
    expect(within(card('Khách Hai Chiều', 'Chiều đi')).getByText('HAN-PQC')).toBeInTheDocument();
    expect(within(card('Khách Hai Chiều', 'Chiều về')).getByText('PQC-HAN')).toBeInTheDocument();
    // Vé một chiều: không có nhãn chiều
    expect(within(card('Khách Một Chiều')).queryByText(/Chiều (đi|về)/)).toBeNull();

    // 4 chuyến (về KH1, đi + về KH2, KH3), tất cả chưa check-in
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '4 chuyến · 4 chưa check-in')).toBeInTheDocument();
  });

  it('gạt check-in chiều về gửi leg=return và chỉ đổi đúng chiều đó', async () => {
    const { calls } = setup();
    await screen.findAllByText('Khách Hai Chiều');
    const back = card('Khách Hai Chiều', 'Chiều về');
    await userEvent.click(within(back).getByRole('switch', { name: 'Đã check-in chiều về' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeTruthy());
    const put = calls.find((c) => c.method === 'PUT');
    expect(put.path).toBe('/debts/2/checkin');
    expect(put.body).toEqual({ checkedIn: true, leg: 'return' });
    // Chiều đi của cùng vé vẫn chưa check-in
    expect(within(card('Khách Hai Chiều', 'Chiều đi')).getByRole('switch', { name: 'Đã check-in chiều đi' })).toHaveAttribute('aria-checked', 'false');
    expect(within(card('Khách Hai Chiều', 'Chiều về')).getByRole('switch', { name: 'Đã check-in chiều về' })).toHaveAttribute('aria-checked', 'true');
  });

  it('vé một chiều: check-in gửi body cũ (không có leg)', async () => {
    const { calls } = setup();
    await screen.findByText('Khách Một Chiều');
    await userEvent.click(within(card('Khách Một Chiều')).getByRole('switch', { name: 'Đã check-in' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ checkedIn: true }));
  });
});
