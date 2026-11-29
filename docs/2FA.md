# Xác thực 2 lớp (2FA) — TOTP

Mục tiêu: tăng bảo mật đăng nhập mà **không bắt buộc toàn hệ thống**.
- Mỗi người tự bật/tắt 2FA (công tắc trong **Hồ sơ**).
- Admin / đại lý cấp trên có công tắc **"Bắt buộc 2FA"** cho từng tài khoản trong phạm vi quản lý (trang **Đại lý**).
  Tài khoản bị bắt buộc mà chưa cài → lần đăng nhập kế tiếp phải cài xong mới vào được; không tự tắt được.
- Admin / cấp trên **tắt 2FA giúp** khi cấp dưới mất điện thoại.

Chuẩn: TOTP RFC 6238 (SHA-1, 6 số, 30 giây, chấp nhận lệch ±1 bước), dùng Google Authenticator / Microsoft
Authenticator / Authy. Mã QR tạo ở trình duyệt từ `otpauthUrl` (thư viện `qrcode` đã có) — không gửi khoá ra dịch vụ ngoài.

## Schema (chỉ thêm, `IF NOT EXISTS`)
```sql
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc  TEXT;          -- khoá TOTP đã mã hoá AES-256-GCM
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_enc TEXT;          -- khoá đang cài, chưa xác nhận
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled     BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at  TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step   BIGINT;        -- chống dùng lại cùng 1 mã
ALTER TABLE users ADD COLUMN IF NOT EXISTS twofa_required   BOOLEAN NOT NULL DEFAULT FALSE; -- do admin/cấp trên đặt
ALTER TABLE users ADD COLUMN IF NOT EXISTS twofa_version    INTEGER NOT NULL DEFAULT 0;     -- tăng khi bật/tắt/reset → vô hiệu "thiết bị ghi nhớ"
CREATE TABLE IF NOT EXISTS user_backup_codes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash VARCHAR(128) NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
```
Khoá mã hoá: env `TWOFA_ENC_KEY` (32 byte, hex hoặc base64). Không đặt → suy ra từ `JWT_SECRET` (HKDF). **Đổi `JWT_SECRET`
mà không có `TWOFA_ENC_KEY` sẽ làm mọi khoá 2FA không giải mã được** (admin phải tắt 2FA giúp từng người) → nên đặt
`TWOFA_ENC_KEY` riêng trên Render.

## Token
- Token đăng nhập thường: như cũ (không có `purpose`). Middleware **từ chối** mọi token có `purpose`.
- `challengeToken` (purpose `2fa-login`, 5 phút), `setupToken` (purpose `2fa-setup`, 15 phút): chỉ dùng cho các endpoint 2FA.
- `deviceToken` (purpose `2fa-device`, 30 ngày, gắn `twofa_version`): "Ghi nhớ thiết bị này". FE lưu
  localStorage key `2fa:device:<username viết thường>` và gửi lại trong body `POST /auth/login` (`deviceToken`).

## API
### Đăng nhập — `POST /api/auth/login` `{ username, password, deviceToken? }`
Sau khi đúng mật khẩu (và còn hạn dùng thử):
- `totp_enabled` và `deviceToken` hợp lệ (đúng user, đúng `twofa_version`) → trả như cũ (đăng nhập luôn).
- `totp_enabled` → `200 { twoFactorRequired: true, challengeToken, username }` (CHƯA có `token`).
- `twofa_required` mà chưa bật → `200 { twoFactorSetupRequired: true, setupToken, username }`.
- Còn lại → như cũ: `{ token, username, userId, fullName, role, trialEndsAt, features, twofaEnabled, twofaRequired }`.

### `POST /api/auth/2fa/verify` `{ challengeToken, code, rememberDevice? }`
`code` = 6 số TOTP **hoặc** mã dự phòng (`XXXX-XXXX`, không phân biệt hoa thường, bỏ qua dấu cách/gạch).
Đúng → payload đăng nhập như trên (+ `deviceToken` nếu `rememberDevice`, + `usedBackupCode: true`, `backupCodesRemaining`
nếu dùng mã dự phòng). Sai → `401 { error: 'Mã xác thực không đúng' }`. Mã TOTP đã dùng (cùng bước 30s hoặc cũ hơn) → 401.
challengeToken hết hạn / sai → `401 { error: 'Phiên xác thực đã hết hạn, vui lòng đăng nhập lại', expired: true }`.

### Cài đặt
- `POST /api/auth/2fa/setup` — xác thực bằng Bearer token thường **hoặc** body `{ setupToken }`. Tạo khoá mới (lưu ở
  `totp_pending_enc`) → `{ secret, otpauthUrl, issuer, account }`. Đã bật rồi → 400.
- `POST /api/auth/2fa/enable` `{ code, setupToken? }` — kiểm `code` với khoá đang cài → bật, sinh 10 mã dự phòng →
  `{ enabled: true, backupCodes: [...10 mã, chỉ hiện 1 lần] }`; nếu đi qua `setupToken` thì kèm luôn payload đăng nhập
  (`token`, …) để vào app ngay.
- `GET /api/auth/2fa/status` → `{ enabled, enabledAt, required, backupCodesRemaining }`.
- `POST /api/auth/2fa/disable` `{ password, code }` → tắt (xoá khoá + mã dự phòng, tăng version). Bị bắt buộc →
  `403 { error: 'Quản trị yêu cầu tài khoản này bật 2FA' }`.
- `POST /api/auth/2fa/backup-codes` `{ password, code }` → 10 mã mới (mã cũ hết hiệu lực) `{ backupCodes }`.
- `GET /api/auth/profile` thêm `twofa_enabled`, `twofa_required`.

### Quản lý (trang Đại lý) — người gọi là admin hoặc đại lý có tài khoản đó trong phạm vi, không phải chính mình
- `PUT /api/users/:id/twofa` `{ required: boolean }` → `{ id, username, twofa_required, twofa_enabled }`.
- `POST /api/users/:id/twofa/reset` → tắt 2FA của tài khoản đó (mất điện thoại). Nếu đang "bắt buộc" thì lần
  đăng nhập sau họ phải cài lại. → `{ id, username, twofa_enabled: false }`.
- `GET /api/users` mỗi dòng thêm `twofa_enabled`, `twofa_required`.

Rate limit: các endpoint 2FA không cần đăng nhập (verify, setup/enable bằng setupToken) giới hạn 10 lần / 15 phút / IP.
Audit: bật, tắt, đổi mã dự phòng, đăng nhập bằng mã dự phòng, bắt buộc/bỏ bắt buộc, tắt giúp.

## Frontend
- **Đăng nhập**: bước 2 "Nhập mã 6 số từ app xác thực" (ô 6 số, tự gửi khi đủ 6 số), link "Dùng mã dự phòng",
  ô "Ghi nhớ thiết bị này 30 ngày". Hết hạn phiên → quay về bước mật khẩu.
- **Bắt buộc cài**: màn hình hướng dẫn 3 bước — (1) cài app (Google Authenticator / Microsoft Authenticator),
  (2) quét QR (hoặc nhập khoá thủ công, hiện nhóm 4 ký tự + nút sao chép), (3) nhập mã 6 số → hiện 10 mã dự phòng
  (Sao chép / Tải .txt / In), tích "Tôi đã lưu mã dự phòng" mới cho "Vào ứng dụng".
- **Hồ sơ**: thẻ "Bảo mật · Xác thực 2 lớp": `Switch` bật/tắt (bật → modal cài 3 bước như trên; tắt → modal nhập mật
  khẩu + mã). Bị bắt buộc → switch khoá, badge "Quản trị yêu cầu". Hiện số mã dự phòng còn lại + nút "Tạo mã dự phòng mới".
- **Đại lý**: cột "2FA": badge Đã bật / Chưa bật; `Switch` "Bắt buộc" (người quản lý, không phải dòng của chính mình);
  menu thao tác "Tắt 2FA giúp (mất điện thoại)" khi tài khoản đang bật.
- **Hướng dẫn**: chủ đề `2fa` + mục FAQ "Mất điện thoại / đổi điện thoại".
