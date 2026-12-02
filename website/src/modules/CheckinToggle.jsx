// Nút check-in trong bảng Công nợ vé. Vé khứ hồi có 2 nút (leg 'outbound' = Đi, 'return' = Về).
import { CheckCircle2, Circle } from 'lucide-react';
import { api } from '../services/client';
import { checkinPayload } from '../utils/flightLegs';

export default function CheckinToggle({ r, ctx, leg, label }) {
  const isReturn = leg === 'return';
  const on = isReturn ? !!r.checked_in_return : !!r.checked_in;
  const which = label ? ` chiều ${label.toLowerCase()}` : '';
  return (
    <button type="button" title={on ? `Đã check-in${which} — bấm để bỏ` : `Chưa check-in${which} — bấm để đánh dấu`}
      aria-label={`${on ? 'Bỏ đánh dấu' : 'Đánh dấu'} check-in${which}`} disabled={r.user_id !== ctx.currentUserId}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await api.put(`/debts/${r.id}/checkin`, checkinPayload(leg, !on));
          ctx.reload();
          window.dispatchEvent(new CustomEvent('data:debts-changed'));
        } catch (err) { ctx.toast.error(err.message); }
      }}
      className={`inline-flex items-center gap-0.5 ${on ? 'text-success-600' : 'text-ink-faint hover:text-ink'} disabled:cursor-default`}>
      {on ? <CheckCircle2 size={18} /> : <Circle size={18} />}
      {label && <span className="text-[11px] font-semibold">{label}</span>}
    </button>
  );
}
