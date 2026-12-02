// Tách 1 vé thành các chặng cần check-in: chiều đi (+ chiều về nếu vé khứ hồi).
// Dùng chung cho trang Sắp bay và badge menu, để mọi chỗ nhắc check-in đếm giống nhau.
import { normalizeYmd } from './format';

/** Vé đã huỷ thì không cần nhắc check-in. */
const isCancelledTicket = (d) => d?.status === 'cancelled';

/**
 * Chặng bay của 1 vé.
 * @returns {{ key: string, leg: 'outbound'|'return', date: string, checkedIn: boolean, roundTrip: boolean, debt: object }[]}
 */
export function flightLegs(d) {
  if (!d || isCancelledTicket(d)) return [];
  const out = [];
  const dep = normalizeYmd(d.flight_date);
  const ret = normalizeYmd(d.return_date);
  const roundTrip = !!ret;
  if (dep) out.push({ key: `${d.id}-outbound`, leg: 'outbound', date: dep, checkedIn: !!d.checked_in, roundTrip, debt: d });
  if (ret) out.push({ key: `${d.id}-return`, leg: 'return', date: ret, checkedIn: !!d.checked_in_return, roundTrip, debt: d });
  return out;
}

/** Số chặng bay đúng ngày `ymd` chưa check-in (badge menu "Sắp bay"). */
export function pendingCheckinsOn(debts, ymd) {
  let n = 0;
  for (const d of debts || []) {
    for (const l of flightLegs(d)) if (l.date === ymd && !l.checkedIn) n += 1;
  }
  return n;
}

/**
 * Chặng chiều về đoán từ hành trình: 'SGN-HAN' → 'HAN-SGN', 'HAN-PQC-HAN' → 'PQC-HAN'.
 * Không đoán chắc được (nhiều chặng, ghi tự do) → trả '' để giao diện hiện nguyên hành trình.
 */
export function returnRoute(route) {
  const parts = String(route || '').trim().toUpperCase().split(/\s*(?:-|–|—|>|\/|\s)\s*/).filter(Boolean);
  if (parts.length === 2) return `${parts[1]}-${parts[0]}`;
  if (parts.length === 3 && parts[0] === parts[2]) return `${parts[1]}-${parts[2]}`;
  return '';
}

/** Chặng chiều đi: 'HAN-PQC-HAN' → 'HAN-PQC'; còn lại giữ nguyên hành trình. */
export function outboundRoute(route) {
  const parts = String(route || '').trim().toUpperCase().split(/\s*(?:-|–|—|>|\/|\s)\s*/).filter(Boolean);
  if (parts.length === 3 && parts[0] === parts[2]) return `${parts[0]}-${parts[1]}`;
  return String(route || '').trim();
}

/** API đánh dấu check-in cho 1 chặng. */
export const checkinPayload = (leg, checkedIn) => (leg === 'return' ? { checkedIn, leg: 'return' } : { checkedIn });
