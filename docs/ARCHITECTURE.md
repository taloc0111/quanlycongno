# Kiến trúc Quản Lý Công Nợ

App gồm 4 phần:

- giao diện React trên **Vercel**;
- API Node/Express trên **Render**;
- cơ sở dữ liệu Postgres trên **Neon**;
- vài dịch vụ ngoài để lấy giá vé và gửi email.

Trình duyệt tải giao diện từ Vercel, sau đó **gọi thẳng** sang API trên Render. Vercel không đứng giữa các lần gọi API.

> Cập nhật 29/11/2026, đọc từ code đã có 2FA (`71f23d1`). Có thay đổi lớn về hạ tầng hay luồng gọi thì sửa file này cùng PR.
> Bản trực quan (có màu, xem được trên điện thoại): https://claude.ai/artifact/CAPp69iW1EyiHZAFx94HqB

## Địa chỉ

| Phần | Địa chỉ | Ghi chú |
|---|---|---|
| Giao diện (Vercel) | https://qlcn.district2.studio | Production Branch = `main`: merge vào `main` là tự lên production |
| API (Render) | https://quanlycongno.onrender.com/api | Tự deploy khi merge vào **`main`**. Kiểm tra: `/api/health` |
| Database (Neon) | PostgreSQL qua `DATABASE_URL` | 28 bảng. Schema tự áp khi backend khởi động |

## Sơ đồ tổng thể

```mermaid
flowchart LR
  subgraph User["Người dùng"]
    B["Trình duyệt<br/>admin · đại lý cấp 1 · cấp 2<br/><i>localStorage: JWT, thiết bị nhớ 2FA, theme</i>"]
    P["Điện thoại<br/>Google / Microsoft Authenticator<br/><i>mã 6 số, không cần mạng</i>"]
  end

  subgraph Vercel["Vercel · Frontend"]
    FE["React 19 SPA · Vite · Tailwind<br/>file tĩnh, chuyển trang bằng hash trên URL<br/><i>env build: VITE_API_URL</i>"]
  end

  subgraph Render["Render · Backend API"]
    API["Express 5<br/>helmet → CORS → rate limit → JWT<br/>→ phạm vi đại lý → cờ tính năng<br/>22 nhóm route /api/*"]
    FW["Vòng Canh vé (fareWatcher)<br/>khi FARE_WATCHER=true"]
  end

  DB[("Neon PostgreSQL<br/>28 bảng")]

  subgraph Ext["Dịch vụ ngoài (HTTPS)"]
    S["SerpApi · Google Flights<br/>250 lượt/tháng"]
    V["Vietnam Airlines public API<br/>dự phòng"]
    M["Resend, hoặc Gmail SMTP"]
  end

  GH["GitHub<br/>taloc0111/quanlycongno"]

  B -- "① tải giao diện (1 lần)" --> FE
  B -- "② gọi API: JSON + Bearer JWT" --> API
  P -. "người dùng gõ mã" .-> B
  API -- "③ SQL (pg, SSL)" --> DB
  FW --> DB
  FW -- "④ giá vé" --> S
  FW --> V
  API -- "email quên mật khẩu" --> M
  FW -- "email báo giá đạt" --> M
  GH -. "merge main → deploy website/" .-> FE
  GH -. "merge main → deploy backend/" .-> API
```

Làm ngay trên máy người dùng, không gọi server:

- mã VietQR (`website/src/utils/vietqr.js`, thư viện `qrcode`);
- QR cài 2FA;
- nhập / xuất Excel (`xlsx`).

Nút "Liên hệ Zalo" chỉ là link mở `zalo.me`.

## Một lần gọi API đi qua những gì

Ví dụ: mở trang Công nợ vé, trình duyệt gọi `GET /api/debts`. Request đi qua các bước theo thứ tự trong `backend/app.js`:

1. **`website/src/services/client.js`** gắn header `Authorization: Bearer <JWT>`. Nếu token đã hết hạn thì không gửi request, đăng xuất luôn.
2. **helmet + CORS:** thêm header bảo mật; chỉ nhận origin có trong `CORS_ORIGINS`.
3. **`middleware/auth.js`** kiểm JWT (HS256). Sai hoặc hết hạn thì trả `401` kèm `code`:
   - `TOKEN_MISSING`, `TOKEN_EXPIRED`, `TOKEN_INVALID`, `ACCOUNT_NOT_FOUND`;
   - header `WWW-Authenticate` theo RFC 6750.
4. **`middleware/scope.js`** xác định phạm vi dữ liệu: admin thấy hết; đại lý thấy mình và mọi cấp dưới (đệ quy theo `parent_id`).
5. **`middleware/features.js`** chỉ áp cho Canh vé / Check vé: cần cờ `fareWatch` do admin bật.
6. **Controller** chạy query có tham số qua `pg` tới Neon, trả JSON.
7. **`website/src/services/session.js`** xử lý khi nhận 401 do lỗi phiên: xoá token, báo "hết phiên", đăng xuất ở mọi tab.

## Các luồng chính

### Đăng nhập (có 2FA): chi tiết trong [2FA.md](2FA.md)

1. `POST /api/auth/login` với tên + mật khẩu. Giới hạn 10 lần / 15 phút / IP.
2. Chưa bật 2FA: nhận JWT luôn.
3. Đã bật 2FA:
   - nhận `challengeToken` (hạn 5 phút);
   - nhập mã 6 số, gọi `POST /api/auth/2fa/verify`;
   - nhận JWT.
4. Bị admin / đại lý cấp trên bắt buộc mà chưa cài:
   - nhận `setupToken`;
   - quét QR, nhập mã;
   - nhận 10 mã dự phòng rồi vào app.
5. Chọn "Ghi nhớ thiết bị" thì bước 3 được bỏ qua trong 30 ngày.

Khoá 2FA lưu mã hoá trong Neon bằng `TWOFA_ENC_KEY` (đặt trên Render).

### Canh vé tự động: chi tiết trong [backend/workers/README.md](../backend/workers/README.md)

1. Đại lý tạo yêu cầu Canh vé, bật "Tự động canh giá".
2. Cứ mỗi `FARE_WATCH_INTERVAL_MIN` phút, vòng canh lấy các yêu cầu còn hạn.
3. Gọi SerpApi (Google Flights). Mỗi chặng + ngày chỉ tốn 1 lượt; số lượt đếm trong bảng `api_usage`.
4. Hết `SERPAPI_MONTHLY_LIMIT` lượt (mặc định 250) thì chuyển sang API công khai của Vietnam Airlines.
5. Giá ≤ giá mong muốn thì:
   - gửi email, tối đa 1 lần / `FARE_ALERT_COOLDOWN_H` giờ (mặc định 12) cho mỗi yêu cầu;
   - hiện huy hiệu trên app.

Render bản free ngủ sau 15 phút không có ai truy cập, và vòng canh dừng trong lúc ngủ. Muốn canh đều thì dùng cron ngoài gọi `npm run fare-watch`.

### Deploy một thay đổi

1. Tạo branch, mở PR. GitGuardian quét secret, Vercel dựng bản Preview.
2. Merge vào **`main`**. Đây là nhánh duy nhất: nhánh mặc định trên GitHub, Render và Vercel đều deploy từ đây (thống nhất 29/11/2026, bỏ nhánh `master` cũ).
3. Render tự build `backend/`. Khi khởi động, server chạy `backend/schema/schema.sql`. File này chỉ dùng `CREATE … IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`, nên không xoá dữ liệu cũ.
4. Vercel build `website/` và lên production. Các branch khác chỉ ra bản Preview để xem thử.
5. Kiểm tra `/api/health` và trang chủ.

### Quên mật khẩu

1. `POST /api/auth/forgot-password` với email. Server luôn trả cùng một câu để không lộ email nào có tài khoản.
2. Tạo token (hiệu lực 1 giờ, lưu dạng hash) và gửi link `APP_URL/?reset=…`.
3. Gửi qua Resend nếu có `RESEND_API_KEY`, không thì qua Gmail SMTP.

Render không có IPv6 đi ra, nên `server.js` ép phân giải DNS theo IPv4 để kết nối được Gmail.

## Công nghệ

| Phần | Thư viện / dịch vụ | Dùng để |
|---|---|---|
| Frontend | React 19.2, Vite (rolldown-vite 7.2.5), Tailwind 3.4 | Giao diện SPA, build ra file tĩnh |
| | recharts 3, react-datepicker 9, date-fns 4, lucide-react | Biểu đồ, chọn ngày, định dạng ngày, icon |
| | qrcode, xlsx 0.18 | VietQR + QR 2FA; nhập / xuất Excel (xlsx có 2 CVE, dự kiến đổi sang exceljs) |
| Backend | Node ≥ 18, Express 5.1 | REST API |
| | pg 8 | Kết nối Postgres (pool, query có tham số) |
| | jsonwebtoken 9, bcryptjs 3 | Token HS256, băm mật khẩu |
| | helmet 8, express-rate-limit 7, cors | Header bảo mật, chống dò mật khẩu, chặn origin lạ |
| | nodemailer 8, Resend API | Gửi email |
| | `crypto` có sẵn của Node | TOTP cho 2FA, mã hoá khoá AES-256-GCM |
| Dữ liệu | Neon PostgreSQL | 28 bảng |
| Bên ngoài | SerpApi, Vietnam Airlines API, Resend / Gmail | Giá vé, email |
| Kiểm thử | `node:test` (backend), Vitest 3 + Testing Library (frontend) | Backend test chạy trên Postgres local, không bao giờ trên Neon |

## Biến môi trường

| Biến | Nơi đặt | Ý nghĩa |
|---|---|---|
| `VITE_API_URL` | Vercel | Địa chỉ API, vd `https://quanlycongno.onrender.com/api`. Đổi xong phải build lại |
| `DATABASE_URL` | Render | Chuỗi kết nối Neon |
| `JWT_SECRET`, `JWT_EXPIRE` | Render | Khoá ký token (≥ 32 ký tự); thời hạn token, mặc định `24h` |
| `TWOFA_ENC_KEY` | Render | Khoá mã hoá 2FA, 64 ký tự hex. **Đặt một lần, không đổi** |
| `CORS_ORIGINS` | Render | Domain frontend được phép gọi API (cách nhau bằng dấu phẩy) |
| `APP_URL` | Render | Domain frontend, dùng để dựng link đặt lại mật khẩu |
| `RESEND_API_KEY`, `EMAIL_FROM` | Render | Gửi email qua Resend (ưu tiên) |
| `SMTP_HOST/PORT/USER/PASS/FROM` | Render | Gửi email qua Gmail khi không có Resend |
| `SERPAPI_KEY`, `SERPAPI_MONTHLY_LIMIT` | Render | Nguồn giá Google Flights; hạn mức, mặc định 250 |
| `FARE_WATCHER`, `FARE_WATCH_INTERVAL_MIN` | Render | Bật vòng canh giá trong app; số phút giữa 2 vòng |
| `FARE_ALERT_EMAIL`, `FARE_ALERT_COOLDOWN_H` | Render | Bật/tắt email báo giá; số giờ tối thiểu giữa 2 email |
| `AUTO_MIGRATE`, `TRUST_PROXY`, `TWOFA_ISSUER` | Render | Tự áp schema (mặc định bật); số proxy phía trước (1); tên hiện trong app Authenticator |

Mẫu đầy đủ: [backend/.env.example](../backend/.env.example).

## Cần nhớ

- **File `backend/.env` trên máy dev là cấu hình PROD**: nó trỏ thẳng Neon thật. Không chạy server, script hay test bằng file này. Test backend dùng `DATABASE_URL` trỏ Postgres local; `test/helpers.js` từ chối mọi DB không phải localhost.
- **Chỉ một nhánh `main`.** Mọi PR mở vào `main`. Render và Vercel đều deploy từ `main`; branch khác chỉ có Preview.
- **Render free ngủ sau 15 phút.** Lần mở đầu tiên chậm khoảng 30 giây, và vòng Canh vé dừng trong lúc ngủ.
- **Giữ cố định `TWOFA_ENC_KEY` và `JWT_SECRET`.** Đổi `JWT_SECRET` thì mọi người bị đăng xuất. Đổi `TWOFA_ENC_KEY` thì mọi 2FA phải cài lại.
- **SerpApi chỉ có 250 lượt / tháng.** Hết lượt thì chỉ còn giá Vietnam Airlines.

## Tài liệu khác

- [2FA.md](2FA.md): xác thực 2 lớp (API, token, bảo mật).
- [MONEY-FLOWS.md](MONEY-FLOWS.md): dòng tiền (tài khoản, nhà cung cấp, ví, phiếu thu, huỷ / hoàn / đổi vé).
- [CHANGELOG-v2.md](CHANGELOG-v2.md): thay đổi bản v2.
- [backend/README.md](../backend/README.md): API chi tiết từng route.
