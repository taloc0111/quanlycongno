import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, KeyRound, ShieldCheck, Smartphone } from 'lucide-react';
import { useAuth } from './AuthContext';
import { useFeedback } from '../ui/FeedbackContext';
import { Button, ErrorBanner, Field, Input } from '../ui';
import { onlyDigits } from './twofa';

/**
 * Ô nhập mã 6 số: bàn phím số trên điện thoại, tự điền từ SMS/app (one-time-code), chữ to giãn cách.
 * onComplete(code) được gọi khi gõ/dán đủ 6 số.
 */
export function OtpInput({ value, onChange, onComplete, disabled, id, autoFocus = true, label = 'Mã xác thực 6 số', error }) {
  const ref = useRef(null);
  useEffect(() => { if (autoFocus && !disabled) ref.current?.focus(); }, [autoFocus, disabled]);
  return (
    <Input
      ref={ref}
      id={id}
      aria-label={label}
      value={value}
      disabled={disabled}
      error={error}
      inputMode="numeric"
      pattern="[0-9]*"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="••••••"
      data-autofocus
      className="h-14 text-center text-2xl font-bold tracking-[0.5em] tabular placeholder:tracking-[0.5em]"
      onChange={(e) => {
        const digits = onlyDigits(e.target.value);
        onChange(digits);
        if (digits.length === 6) onComplete?.(digits);
      }}
    />
  );
}

/**
 * Bước 2 đăng nhập: nhập mã từ app xác thực (hoặc mã dự phòng).
 * Props: challengeToken, username, onBack(), onExpired(message).
 */
export default function TwoFactorStep({ challengeToken, username, onBack, onExpired }) {
  const { verify2fa } = useAuth();
  const { toast } = useFeedback();
  const [useBackup, setUseBackup] = useState(false);
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);

  const submit = async (value) => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setError('');
    try {
      const res = await verify2fa({ challengeToken, code: value, rememberDevice: remember, username });
      if (res.usedBackupCode) {
        const left = res.backupCodesRemaining;
        toast.warning(left != null
          ? `Đã dùng 1 mã dự phòng, còn ${left} mã. Vào Hồ sơ để tạo mã mới khi sắp hết.`
          : 'Đã dùng 1 mã dự phòng. Vào Hồ sơ để tạo mã mới khi sắp hết.');
      }
      // Thành công: phiên đã lưu, AppLauncher tự chuyển vào app.
    } catch (err) {
      if (err.data?.expired) { onExpired?.(err.message); return; }
      setError(err.message || 'Mã xác thực không đúng');
      setCode('');
    } finally {
      busy.current = false;
      setLoading(false);
    }
  };

  const onSubmit = (e) => {
    e.preventDefault();
    if (useBackup) { if (backup.trim()) submit(backup.trim()); }
    else if (code.length === 6) submit(code);
  };

  const toggleBackup = () => { setUseBackup((v) => !v); setError(''); setCode(''); setBackup(''); };

  return (
    <div>
      <div className="mb-5 flex items-start gap-3">
        <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
          {useBackup ? <KeyRound size={22} /> : <Smartphone size={22} />}
        </span>
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-ink">Xác thực 2 lớp</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {useBackup
              ? 'Nhập 1 mã dự phòng (dạng XXXX-XXXX) bạn đã lưu khi bật 2FA. Mỗi mã chỉ dùng được 1 lần.'
              : <>Nhập mã 6 số từ app xác thực (Google / Microsoft Authenticator) cho tài khoản <b className="text-ink">{username}</b>.</>}
          </p>
        </div>
      </div>

      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {useBackup ? (
          <Field label="Mã dự phòng" htmlFor="twofa-backup">
            <Input
              id="twofa-backup"
              value={backup}
              onChange={(e) => setBackup(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={20}
              autoFocus
              className="h-12 text-center font-mono text-lg tracking-widest"
            />
          </Field>
        ) : (
          <OtpInput id="twofa-code" value={code} onChange={setCode} onComplete={submit} disabled={loading} error={!!error} />
        )}

        <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-soft">
          <input type="checkbox" className="h-4 w-4 rounded border-surface-border accent-brand-600" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Ghi nhớ thiết bị này 30 ngày
        </label>

        <ErrorBanner message={error} />

        <Button type="submit" block size="lg" icon={ShieldCheck} loading={loading} disabled={useBackup ? !backup.trim() : code.length !== 6}>
          Xác nhận
        </Button>

        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-ink-muted hover:text-ink">
            <ArrowLeft size={14} /> Quay lại
          </button>
          <button type="button" onClick={toggleBackup} className="link">
            {useBackup ? 'Dùng mã 6 số từ app' : 'Dùng mã dự phòng'}
          </button>
        </div>
        {!useBackup && (
          <p className="text-xs text-ink-faint">Mã báo sai? Kiểm tra giờ trên điện thoại đang để tự động (Cài đặt › Ngày giờ).</p>
        )}
      </form>
    </div>
  );
}
