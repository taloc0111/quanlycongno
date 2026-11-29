import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { CheckCircle2, Copy, Download, ExternalLink, Printer, ShieldCheck } from 'lucide-react';
import { useFeedback } from '../ui/FeedbackContext';
import { Button, ErrorBanner, Skeleton } from '../ui';
import { OtpInput } from './TwoFactorStep';
import { backupCodesText, downloadText, groupSecret, printBackupCodes, twofaApi } from './twofa';

const STORES = [
  { label: 'Google Authenticator (Android)', href: 'https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2' },
  { label: 'Google Authenticator (iPhone)', href: 'https://apps.apple.com/app/google-authenticator/id388497605' },
  { label: 'Microsoft Authenticator (Android)', href: 'https://play.google.com/store/apps/details?id=com.azure.authenticator' },
  { label: 'Microsoft Authenticator (iPhone)', href: 'https://apps.apple.com/app/microsoft-authenticator/id983156458' },
];

function StepTitle({ n, children }) {
  return (
    <h3 className="flex items-center gap-2 font-semibold text-ink">
      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-bold text-white">{n}</span>
      {children}
    </h3>
  );
}

async function copyText(text) {
  await navigator.clipboard.writeText(text);
}

/**
 * Danh sách 10 mã dự phòng + Sao chép / Tải .txt / In + ô "Tôi đã lưu…" bắt buộc trước khi xong.
 * Props: codes, account (tên đăng nhập, in lên file), onDone(), doneLabel.
 */
export function BackupCodesPanel({ codes, account, onDone, doneLabel = 'Hoàn tất' }) {
  const { toast } = useFeedback();
  const [saved, setSaved] = useState(false);
  const text = () => backupCodesText(codes, account);
  const copyAll = async () => {
    try { await copyText(text()); toast.success('Đã sao chép các mã dự phòng'); }
    catch { toast.error('Không sao chép được, hãy tải file .txt'); }
  };
  const download = () => downloadText(`ma-du-phong-2fa${account ? `-${account}` : ''}.txt`, text());
  const print = () => { if (!printBackupCodes(codes, account)) toast.error('Trình duyệt chặn cửa sổ in, hãy tải file .txt'); };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-semibold text-ink">Mã dự phòng</h3>
        <p className="mt-0.5 text-sm text-ink-muted">
          Dùng khi mất / quên điện thoại. Mỗi mã chỉ dùng được <b className="text-ink">1 lần</b> và chỉ hiện <b className="text-ink">lần này</b>.
        </p>
      </div>
      <ul aria-label="Mã dự phòng" className="grid grid-cols-2 gap-2 rounded-xl border border-surface-border bg-surface-muted p-3">
        {codes.map((c) => (
          <li key={c} className="rounded-md bg-surface px-2 py-1.5 text-center font-mono text-[15px] font-semibold tracking-wider text-ink">{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" icon={Copy} onClick={copyAll}>Sao chép tất cả</Button>
        <Button size="sm" variant="secondary" icon={Download} onClick={download}>Tải file .txt</Button>
        <Button size="sm" variant="secondary" icon={Printer} onClick={print}>In</Button>
      </div>
      <label className="flex cursor-pointer items-start gap-2 text-sm text-ink-soft">
        <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-surface-border accent-brand-600" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        Tôi đã lưu các mã dự phòng ở nơi an toàn
      </label>
      <Button block icon={CheckCircle2} disabled={!saved} onClick={onDone}>{doneLabel}</Button>
    </div>
  );
}

/**
 * Cài xác thực 2 lớp 3 bước: cài app → quét QR (hoặc nhập khoá) → nhập mã 6 số → lưu 10 mã dự phòng.
 * Props:
 *   setupToken  — có khi quản trị bắt buộc cài lúc đăng nhập (không có phiên); không có = dùng phiên hiện tại.
 *   onEnabled(result) — ngay khi server bật xong (trước khi lưu mã dự phòng).
 *   onDone(result)    — sau khi bấm Hoàn tất; result = phản hồi /auth/2fa/enable (kèm token nếu qua setupToken).
 *   onCancel()        — hiện nút "Huỷ" ở bước nhập mã.
 *   onExpired(msg)    — setupToken hết hạn.
 *   account, doneLabel.
 */
export default function TwoFactorSetup({ setupToken, onEnabled, onDone, onCancel, onExpired, account, doneLabel = 'Hoàn tất' }) {
  const { toast } = useFeedback();
  const [attempt, setAttempt] = useState(0);
  const [setup, setSetup] = useState(null); // { secret, otpauthUrl, account, qr }
  const [loadError, setLoadError] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [enabling, setEnabling] = useState(false);
  const [result, setResult] = useState(null);
  const reqRef = useRef(null);
  const busy = useRef(false);

  // Gọi /setup đúng 1 lần mỗi lượt (StrictMode chạy effect 2 lần → dùng lại cùng promise,
  // tránh tạo 2 khoá mà hiện khoá cũ).
  useEffect(() => {
    let cancelled = false;
    if (!reqRef.current) {
      reqRef.current = twofaApi.setup(setupToken).then(async (d) => {
        const qr = await QRCode.toDataURL(d.otpauthUrl, { errorCorrectionLevel: 'M', margin: 2, width: 400 }).catch(() => '');
        return { ...d, qr };
      });
    }
    reqRef.current
      .then((d) => { if (!cancelled) setSetup(d); })
      .catch((err) => {
        if (cancelled) return;
        if (setupToken && err.data?.expired) { onExpired?.(err.message); return; }
        setLoadError(err.message || 'Không tạo được mã cài đặt');
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, setupToken]);

  const retry = () => { reqRef.current = null; setLoadError(''); setSetup(null); setAttempt((a) => a + 1); };

  const enable = async (value) => {
    const c = value ?? code;
    if (c.length !== 6 || busy.current) return;
    busy.current = true;
    setEnabling(true);
    setError('');
    try {
      const res = await twofaApi.enable(c, setupToken);
      setResult(res);
      onEnabled?.(res);
    } catch (err) {
      if (setupToken && err.data?.expired) { onExpired?.(err.message); return; }
      setError(err.message || 'Mã không đúng');
      setCode('');
    } finally {
      busy.current = false;
      setEnabling(false);
    }
  };

  const copySecret = async () => {
    try { await copyText(setup.secret.replace(/\s+/g, '')); toast.success('Đã sao chép khoá'); }
    catch { toast.error('Không sao chép được, hãy gõ tay'); }
  };

  if (result) {
    return (
      <BackupCodesPanel
        codes={result.backupCodes || []}
        account={account || setup?.account}
        doneLabel={doneLabel}
        onDone={() => onDone?.(result)}
      />
    );
  }

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <StepTitle n={1}>Cài app Google Authenticator hoặc Microsoft Authenticator</StepTitle>
        <p className="text-sm text-ink-muted">Cài miễn phí trên điện thoại (bỏ qua nếu đã có app xác thực, kể cả Authy).</p>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[13px]">
          {STORES.map((s) => (
            <li key={s.href}>
              <a href={s.href} target="_blank" rel="noreferrer noopener" className="link inline-flex items-center gap-1">
                {s.label} <ExternalLink size={12} />
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <StepTitle n={2}>Quét mã QR</StepTitle>
        <p className="text-sm text-ink-muted">Trong app bấm <b className="text-ink">+</b> → <b className="text-ink">Quét mã QR</b>, đưa camera vào mã dưới đây.</p>
        {loadError ? (
          <ErrorBanner message={loadError} onRetry={retry} />
        ) : !setup ? (
          <div className="flex flex-col items-center gap-2 py-2">
            <Skeleton className="h-48 w-48" />
            <Skeleton className="h-4 w-56" />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            {/* Nền trắng cố định (cả chế độ tối) để app quét được */}
            <div className="rounded-xl border border-surface-border p-2" style={{ backgroundColor: '#ffffff' }}>
              {setup.qr
                ? <img src={setup.qr} alt="Mã QR xác thực 2 lớp" width={192} height={192} className="block h-48 w-48" />
                : <p className="w-48 p-4 text-center text-sm" style={{ color: '#0f172a' }}>Không vẽ được mã QR, hãy nhập khoá bên dưới.</p>}
            </div>
            <div className="w-full rounded-xl bg-surface-muted p-3 text-center">
              <p className="text-xs text-ink-muted">Không quét được? Chọn <b>Nhập khoá thiết lập</b> trong app và gõ khoá:</p>
              <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2">
                <code data-testid="twofa-secret" className="select-all break-all font-mono text-[15px] font-bold tracking-wider text-ink">{groupSecret(setup.secret)}</code>
                <Button size="xs" variant="secondary" icon={Copy} onClick={copySecret}>Sao chép khoá</Button>
              </div>
              {setup.account && <p className="mt-1 text-xs text-ink-faint">Tài khoản: {setup.issuer ? `${setup.issuer} · ` : ''}{setup.account} · loại: theo thời gian</p>}
            </div>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <StepTitle n={3}>Nhập mã 6 số</StepTitle>
        <p className="text-sm text-ink-muted">Nhập mã app đang hiện để xác nhận đã cài đúng.</p>
        <form onSubmit={(e) => { e.preventDefault(); enable(); }} className="space-y-3" noValidate>
          <OtpInput id="twofa-setup-code" label="Mã 6 số từ app" value={code} onChange={setCode} onComplete={enable} disabled={enabling || !setup} autoFocus={false} error={!!error} />
          <ErrorBanner message={error} />
          <div className="flex flex-wrap justify-end gap-2">
            {onCancel && <Button variant="secondary" onClick={onCancel}>Huỷ</Button>}
            <Button type="submit" icon={ShieldCheck} loading={enabling} disabled={!setup || code.length !== 6}>Bật xác thực 2 lớp</Button>
          </div>
        </form>
      </section>
    </div>
  );
}
