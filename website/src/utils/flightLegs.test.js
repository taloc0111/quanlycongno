import { describe, it, expect } from 'vitest';
import { flightLegs, pendingCheckinsOn, returnRoute, outboundRoute, checkinPayload } from './flightLegs';

describe('flightLegs', () => {
  it('vé một chiều: 1 chặng', () => {
    const legs = flightLegs({ id: 1, flight_date: '2026-12-20', checked_in: true });
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ key: '1-outbound', leg: 'outbound', date: '2026-12-20', checkedIn: true, roundTrip: false });
  });

  it('vé khứ hồi: 2 chặng, check-in riêng từng chiều', () => {
    const legs = flightLegs({ id: 2, flight_date: '2026-12-20', return_date: '2026-12-27', checked_in: true, checked_in_return: false });
    expect(legs.map((l) => [l.leg, l.date, l.checkedIn, l.roundTrip])).toEqual([
      ['outbound', '2026-12-20', true, true],
      ['return', '2026-12-27', false, true],
    ]);
  });

  it('vé huỷ / không ngày bay: không có chặng nào cần nhắc', () => {
    expect(flightLegs({ id: 3, flight_date: '2026-12-20', return_date: '2026-12-27', status: 'cancelled' })).toEqual([]);
    expect(flightLegs({ id: 4 })).toEqual([]);
    // Chỉ có ngày về (chưa nhập ngày đi) vẫn nhắc chiều về
    expect(flightLegs({ id: 5, return_date: '2026-12-27' }).map((l) => l.leg)).toEqual(['return']);
  });

  it('đếm chặng chưa check-in theo ngày (gồm chiều về)', () => {
    const debts = [
      { id: 1, flight_date: '2026-12-03', checked_in: false },
      { id: 2, flight_date: '2026-11-28', return_date: '2026-12-03', checked_in: true, checked_in_return: false },
      { id: 3, flight_date: '2026-11-28', return_date: '2026-12-03', checked_in_return: true },
      { id: 4, flight_date: '2026-12-03', status: 'cancelled' },
    ];
    expect(pendingCheckinsOn(debts, '2026-12-03')).toBe(2);
  });
});

describe('hành trình chiều về', () => {
  it.each([
    ['SGN-HAN', 'HAN-SGN', 'SGN-HAN'],
    ['sgn - hhp', 'HHP-SGN', 'sgn - hhp'],
    ['DAD SGN', 'SGN-DAD', 'DAD SGN'],
    ['HAN-PQC-HAN', 'PQC-HAN', 'HAN-PQC'],
    ['NGO HAN VINH', '', 'NGO HAN VINH'],
    ['', '', ''],
  ])('%s → về %s, đi %s', (route, back, out) => {
    expect(returnRoute(route)).toBe(back);
    expect(outboundRoute(route)).toBe(out);
  });

  it('payload check-in: chiều đi giữ dạng cũ', () => {
    expect(checkinPayload('outbound', true)).toEqual({ checkedIn: true });
    expect(checkinPayload('return', false)).toEqual({ checkedIn: false, leg: 'return' });
  });
});
