import { useCallback, useEffect, useState } from 'react';
import { UserCircle, Save, KeyRound, Mail, IdCard, CalendarClock, Users, ShieldCheck, ShieldOff, RefreshCw, HelpCircle } from 'lucide-react';
import { api } from './services/client';
import { useAuth } from './auth/AuthContext';
import { useFeedback } from './ui/FeedbackContext';
import { PasswordInput } from './auth/LoginPage';
import { formatDate } from './utils/format';
import { Button, Field, Input, Card, Badge, PageHeader, Skeleton, ErrorBanner, Switch, Modal } from './ui';
import TwoFactorSetup, { BackupCodesPanel } from './auth/TwoFactorSetup';
import { clearDeviceToken, twofaApi } from './auth/twofa';

const ROLE_LABEL = { admin: 'Quản trị viên', agency: 'Đại lý cấp 1', user: 'Đại lý / Nhân viên' };
const ROLE_TONE = { admin: 'purple', agency: 'brand', user: 'gray' };

export default function ProfileApp() {
  const { user, updateUser, trialDaysLeft } = useAuth();
  const { toast } = useFeedback();
  const [profile, setProfile] = useState({ fullName: '', email: '', username: '', role: '', parentId: null, trialEndsAt: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pwd, setPwd] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [changing, setChanging] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const p = await api.get('/auth/profile');
      setProfile({
        fullName: p.full_name || '', email: p.email || '', username: p.username, role: p.role,
        parentId: p.parent_id ?? null, trialEndsAt: p.trial_ends_at ?? null,
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const saveProfile = async (e) => {
    e?.preventDefault();
    setSaving(true);
    try {
      const updated = await api.put('/auth/profile', { fullName: profile.fullName, email: profile.email });
      updateUser({ fullName: updated.full_name, email: updated.email });
      toast.success('Đã lưu thông tin');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const changePassword = async (e) => {
    e?.preventDefault();
    if (!pwd.currentPassword) { toast.error('Nhập mật khẩu hiện tại'); return; }
    if (pwd.newPassword.length < 6) { toast.error('Mật khẩu mới phải có ít nhất 6 ký tự'); return; }
    if (pwd.newPassword !== pwd.confirm) { toast.error('Mật khẩu mới không khớp'); return; }
    setChanging(true);
    try {
      await api.put('/auth/password', { currentPassword: pwd.currentPassword, newPassword: pwd.newPassword });
      setPwd({ currentPassword: '', newPassword: '', confirm: '' });
      toast.success('Đổi mật khẩu thành công');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setChanging(false);
    }
  };

  const initial = (profile.fullName || profile.username || user?.username || '?').trim().charAt(0).toUpperCase();
  const mismatch = pwd.confirm && pwd.confirm !== pwd.newPassword;
  const trialLabel = profile.trialEndsAt
    ? (trialDaysLeft !== null && trialDaysLeft > 0 ? `Dùng thử · còn ${trialDaysLeft} ngày (đến ${formatDate(profile.trialEndsAt)})` : `Dùng thử · hết hạn ${formatDate(profile.trialEndsAt)}`)
    : 'Tài khoản chính thức';

  return (
    <div className="max-w-5xl">
      <PageHeader icon={UserCircle} title="Hồ sơ của tôi" description="Thông tin tài khoản và bảo mật." />
      <ErrorBanner message={error} onRetry={load} />

      <div className={`grid grid-cols-1 lg:grid-cols-2 gap-4 ${error ? 'mt-4' : ''}`}>
        {/* Thông tin */}
        <Card>
          {loading ? (
            <div className="space-y-4">
              <div className="flex items-center gap-4">
                <Skeleton className="h-16 w-16 rounded-full" />
                <div className="space-y-2"><Skeleton className="h-5 w-32" /><Skeleton className="h-4 w-24" /></div>
              </div>
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : (
            <form onSubmit={saveProfile} className="space-y-4">
              <div className="flex items-center gap-4">
                <span className="inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-400 to-brand-600 text-2xl font-bold text-white shadow">
                  {initial}
                </span>
                <div className="min-w-0">
                  <p className="text-lg font-bold text-ink truncate">{profile.fullName || profile.username}</p>
                  <p className="text-sm text-ink-muted">@{profile.username}</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <Badge tone={ROLE_TONE[profile.role] || 'gray'} dot>{ROLE_LABEL[profile.role] || profile.role}</Badge>
                    {profile.parentId && <Badge tone="outline" icon={Users}>Thuộc đại lý #{profile.parentId}</Badge>}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 rounded-xl bg-surface-muted px-3 py-2 text-sm text-ink-soft">
                <CalendarClock size={15} className="shrink-0 text-ink-faint" />
                <span>{trialLabel}</span>
              </div>

              <Field label="Họ và tên" htmlFor="pf-name">
                <div className="relative">
                  <IdCard size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
                  <Input id="pf-name" className="pl-9" value={profile.fullName} onChange={(e) => setProfile({ ...profile, fullName: e.target.value })} placeholder="Nguyễn Văn A" autoComplete="name" />
                </div>
              </Field>
              <Field label="Email" hint="Dùng để khôi phục mật khẩu" htmlFor="pf-email">
                <div className="relative">
                  <Mail size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
                  <Input id="pf-email" type="email" className="pl-9" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} placeholder="email@cua-ban.com" autoComplete="email" />
                </div>
              </Field>
              <div className="flex justify-end">
                <Button type="submit" icon={Save} loading={saving}>Lưu thông tin</Button>
              </div>
            </form>
          )}
        </Card>

        {/* Đổi mật khẩu */}
        <Card>
          <form onSubmit={changePassword} className="space-y-4">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><KeyRound size={18} /></span>
              <div>
                <h3 className="font-bold text-ink">Đổi mật khẩu</h3>
                <p className="text-xs text-ink-muted">Nên dùng mật khẩu dài, khó đoán.</p>
              </div>
            </div>
            {/* Trình duyệt cần username ẩn để lưu mật khẩu đúng tài khoản */}
            <input type="text" name="username" value={profile.username || ''} autoComplete="username" readOnly hidden />
            <Field label="Mật khẩu hiện tại" required htmlFor="pf-cur">
              <PasswordInput id="pf-cur" value={pwd.currentPassword} onChange={(e) => setPwd({ ...pwd, currentPassword: e.target.value })} autoComplete="current-password" />
            </Field>
            <Field label="Mật khẩu mới" required hint="Ít nhất 6 ký tự" htmlFor="pf-new">
              <PasswordInput id="pf-new" value={pwd.newPassword} onChange={(e) => setPwd({ ...pwd, newPassword: e.target.value })} autoComplete="new-password" />
            </Field>
            <Field label="Nhập lại mật khẩu mới" required htmlFor="pf-confirm" error={mismatch ? 'Mật khẩu mới không khớp' : undefined}>
              <PasswordInput id="pf-confirm" value={pwd.confirm} onChange={(e) => setPwd({ ...pwd, confirm: e.target.value })} autoComplete="new-password" error={!!mismatch} />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" variant="secondary" icon={KeyRound} loading={changing} disabled={!pwd.currentPassword || !pwd.newPassword || !pwd.confirm}>Đổi mật khẩu</Button>
            </div>
          </form>
        </Card>

        {/* Bảo mật · Xác thực 2 lớp */}
        <TwoFactorCard username={profile.username || user?.username} />
      </div>
    </div>
  );
}

/** Ô nhập mã xác thực cho các thao tác nhạy cảm: 6 số từ app hoặc mã dự phòng. */
function CodeField({ id, value, onChange }) {
  return (
    <Field label="Mã 6 số từ app (hoặc mã dự phòng)" required htmlFor={id} hint="Mất điện thoại thì nhập 1 mã dự phòng dạng XXXX-XXXX.">
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={20}
        placeholder="123456"
        className="font-mono tracking-widest"
      />
    </Field>
  );
}

/** Thẻ "Bảo mật · Xác thực 2 lớp": bật/tắt, số mã dự phòng còn lại, tạo mã mới. */
function TwoFactorCard({ username }) {
  const { updateUser } = useAuth();
  const { toast } = useFeedback();
  const [status, setStatus] = useState(null); // { enabled, enabledAt, required, backupCodesRemaining }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modal, setModal] = useState(null); // 'enable' | 'disable' | 'codes'
  const [form, setForm] = useState({ password: '', code: '' });
  const [busy, setBusy] = useState(false);
  const [newCodes, setNewCodes] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setStatus(await twofaApi.status()); }
    catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const open = (m) => { setForm({ password: '', code: '' }); setNewCodes(null); setModal(m); };
  const close = () => { setModal(null); setNewCodes(null); setForm({ password: '', code: '' }); };

  const onEnabled = () => {
    // Server đã bật: cập nhật ngay, kể cả khi người dùng đóng modal trước khi bấm Hoàn tất.
    setStatus((s) => ({ ...(s || {}), enabled: true, backupCodesRemaining: 10 }));
    updateUser({ twofaEnabled: true });
  };
  const onSetupDone = () => {
    close();
    toast.success('Đã bật xác thực 2 lớp');
    load();
  };

  const canSubmit = !!form.password && !!form.code.trim();

  const disable = async (e) => {
    e?.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    try {
      await twofaApi.disable(form.password, form.code.trim());
      clearDeviceToken(username);
      updateUser({ twofaEnabled: false });
      close();
      toast.success('Đã tắt xác thực 2 lớp');
      load();
    } catch (err) { toast.error(err.message); }
    finally { setBusy(false); }
  };

  const regenerate = async (e) => {
    e?.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    try {
      const res = await twofaApi.regenerateBackupCodes(form.password, form.code.trim());
      setNewCodes(res.backupCodes || []);
      setStatus((s) => ({ ...(s || {}), backupCodesRemaining: (res.backupCodes || []).length }));
    } catch (err) { toast.error(err.message); }
    finally { setBusy(false); }
  };

  const enabled = !!status?.enabled;
  const required = !!status?.required;
  const remaining = status?.backupCodesRemaining ?? 0;

  return (
    <Card className="lg:col-span-2">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3 min-w-0">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><ShieldCheck size={18} /></span>
          <div className="min-w-0">
            <h3 className="font-bold text-ink">Bảo mật · Xác thực 2 lớp</h3>
            <p className="text-xs text-ink-muted">
              Khi đăng nhập, ngoài mật khẩu cần thêm mã 6 số từ app Google / Microsoft Authenticator trên điện thoại.{' '}
              <button type="button" className="link inline-flex items-center gap-0.5" onClick={() => { window.location.hash = '#help/2fa'; }}>
                <HelpCircle size={12} /> Xem hướng dẫn
              </button>
            </p>
          </div>
        </div>
        {loading ? (
          <Skeleton className="h-6 w-40" />
        ) : !error && (
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            {required && <Badge tone="purple" icon={ShieldCheck}>Quản trị yêu cầu</Badge>}
            <Switch label="Xác thực 2 lớp" checked={enabled} disabled={required && enabled} onChange={(on) => open(on ? 'enable' : 'disable')} />
          </div>
        )}
      </div>

      {error && <div className="mt-3"><ErrorBanner message={error} onRetry={load} /></div>}

      {!loading && !error && (
        <div className="mt-4 space-y-3">
          {required && enabled && (
            <p className="text-xs text-ink-faint">Quản trị viên / đại lý cấp trên yêu cầu tài khoản này luôn bật 2FA nên bạn không tự tắt được. Mất điện thoại thì nhờ họ tắt giúp.</p>
          )}
          {enabled ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-muted px-3 py-2 text-sm">
              <Badge tone="success" dot>Đang bật</Badge>
              {status?.enabledAt && <span className="text-xs text-ink-faint">từ {formatDate(status.enabledAt)}</span>}
              <Badge tone={remaining <= 3 ? 'warning' : 'gray'}>Còn {remaining} mã dự phòng</Badge>
              <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => open('codes')} className="sm:ml-auto">Tạo mã dự phòng mới</Button>
            </div>
          ) : (
            <p className="rounded-xl bg-surface-muted px-3 py-2 text-sm text-ink-muted">
              <Badge tone="gray" dot>Chưa bật</Badge>{' '}Bật để người có mật khẩu của bạn cũng không vào được nếu không có điện thoại.
            </p>
          )}
          {enabled && remaining <= 3 && (
            <p className="text-xs text-warning-700">Sắp hết mã dự phòng: bấm <b>Tạo mã dự phòng mới</b> và lưu lại.</p>
          )}
        </div>
      )}

      {/* Bật: cài 3 bước */}
      <Modal open={modal === 'enable'} onClose={close} static icon={ShieldCheck} title="Bật xác thực 2 lớp" size="md">
        {modal === 'enable' && (
          <TwoFactorSetup account={username} onEnabled={onEnabled} onDone={onSetupDone} onCancel={close} />
        )}
      </Modal>

      {/* Tắt */}
      <Modal
        open={modal === 'disable'}
        onClose={close}
        icon={ShieldOff}
        title="Tắt xác thực 2 lớp"
        size="sm"
        footer={(
          <>
            <Button variant="secondary" onClick={close}>Huỷ</Button>
            <Button variant="danger" icon={ShieldOff} loading={busy} disabled={!canSubmit} onClick={disable}>Tắt 2FA</Button>
          </>
        )}
      >
        <form onSubmit={disable} className="space-y-3.5">
          <p className="text-sm text-ink-muted">Sau khi tắt, đăng nhập chỉ cần mật khẩu. Các mã dự phòng và thiết bị đã ghi nhớ hết hiệu lực.</p>
          <input type="text" name="username" value={username || ''} autoComplete="username" readOnly hidden />
          <Field label="Mật khẩu hiện tại" required htmlFor="tf-off-pw">
            <PasswordInput id="tf-off-pw" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} autoComplete="current-password" />
          </Field>
          <CodeField id="tf-off-code" value={form.code} onChange={(v) => setForm((f) => ({ ...f, code: v }))} />
          <button type="submit" className="hidden" aria-hidden />
        </form>
      </Modal>

      {/* Tạo mã dự phòng mới */}
      <Modal
        open={modal === 'codes'}
        onClose={close}
        static={!!newCodes}
        icon={KeyRound}
        title="Tạo mã dự phòng mới"
        size="sm"
        footer={newCodes ? null : (
          <>
            <Button variant="secondary" onClick={close}>Huỷ</Button>
            <Button icon={RefreshCw} loading={busy} disabled={!canSubmit} onClick={regenerate}>Tạo mã mới</Button>
          </>
        )}
      >
        {newCodes ? (
          <BackupCodesPanel codes={newCodes} account={username} onDone={() => { close(); toast.success('Đã tạo 10 mã dự phòng mới'); load(); }} />
        ) : (
          <form onSubmit={regenerate} className="space-y-3.5">
            <p className="text-sm text-ink-muted">Tạo 10 mã mới. <b className="text-ink">Các mã cũ sẽ hết hiệu lực.</b></p>
            <input type="text" name="username" value={username || ''} autoComplete="username" readOnly hidden />
            <Field label="Mật khẩu hiện tại" required htmlFor="tf-bc-pw">
              <PasswordInput id="tf-bc-pw" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} autoComplete="current-password" />
            </Field>
            <CodeField id="tf-bc-code" value={form.code} onChange={(v) => setForm((f) => ({ ...f, code: v }))} />
            <button type="submit" className="hidden" aria-hidden />
          </form>
        )}
      </Modal>
    </Card>
  );
}
