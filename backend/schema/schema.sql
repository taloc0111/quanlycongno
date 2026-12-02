-- ============================================================================
-- schema.sql  —  NGUỒN SCHEMA DUY NHẤT (single source of truth)
-- An toàn chạy lại nhiều lần (idempotent): KHÔNG drop bảng, KHÔNG xoá dữ liệu.
-- Thay thế cho database.sql / new.sql / passports.sql (đã bị xoá vì mâu thuẫn).
--
-- Cách chạy:
--   psql "<CONNECTION_STRING>" -f schema/schema.sql
-- ============================================================================

-- ---------------------------------------------------------------------------
-- USERS — tài khoản đăng nhập
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  full_name     VARCHAR(255),
  email         VARCHAR(255),
  role          VARCHAR(20)  NOT NULL DEFAULT 'user',   -- user | admin
  trial_ends_at TIMESTAMPTZ,                             -- NULL = không giới hạn; có giá trị = tài khoản dùng thử
  created_at    TIMESTAMPTZ  DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMPTZ  DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- COMPANIES — công ty / đại lý (khách hàng doanh nghiệp B2B có hạn mức nợ)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS companies (
  id             SERIAL PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name           VARCHAR(255) NOT NULL,
  tax_code       VARCHAR(50),
  address        TEXT,
  email          VARCHAR(255),
  contact_person VARCHAR(255),
  phone          VARCHAR(20),
  credit_limit   DECIMAL(15,2) DEFAULT 0,
  created_at     TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- CUSTOMERS — danh bạ khách hàng (cá nhân hoặc công ty). MỚI — best practice:
-- khách hàng là entity riêng, mỗi giao dịch (vé/hộ chiếu) tham chiếu customer_id
-- thay vì lặp lại tên + SĐT dạng text trên từng dòng.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customers (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         VARCHAR(255) NOT NULL,
  phone        VARCHAR(20),
  email        VARCHAR(255),
  address      TEXT,
  id_number    VARCHAR(50),                              -- CCCD / CMND / hộ chiếu
  type         VARCHAR(20) NOT NULL DEFAULT 'individual',-- individual | company
  company_id   INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  credit_limit DECIMAL(15,2) DEFAULT 0,
  notes        TEXT,
  created_at   TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
  -- Định danh khách = (tên + SĐT): cùng tên VÀ cùng SĐT mới là 1 khách.
  -- Không ràng buộc UNIQUE theo SĐT (nhiều người có thể chung 1 số).
);

-- ---------------------------------------------------------------------------
-- FLIGHT_ROUTES — danh mục hành trình bay (HAN-SGN, ...)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS flight_routes (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_name VARCHAR(50) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, route_name)
);

-- ---------------------------------------------------------------------------
-- DEBTS — công nợ vé máy bay
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS debts (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id   INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name VARCHAR(255) NOT NULL,
  phone_number  VARCHAR(20),
  ticket_code   VARCHAR(50),
  airline       VARCHAR(50),
  route         VARCHAR(50),
  flight_date   DATE,
  issue_date    DATE,
  due_date      DATE,                                    -- hạn thanh toán
  ticket_source VARCHAR(100),                            -- nơi/nguồn xuất vé (Ngọc Mai, website, ...)
  ticket_amount DECIMAL(15,2) NOT NULL DEFAULT 0,        -- giá bán cho khách
  cost_amount   DECIMAL(15,2) NOT NULL DEFAULT 0,        -- giá gốc/giá vốn (để tính lợi nhuận)
  paid          DECIMAL(15,2) NOT NULL DEFAULT 0,        -- tổng đã trả (suy ra từ payments)
  notes         TEXT,
  company_id    INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  checked_in    BOOLEAN NOT NULL DEFAULT FALSE,         -- đã check-in online cho khách chưa
  created_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- PASSPORTS — dịch vụ làm hộ chiếu
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS passports (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id     INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  passport_number VARCHAR(50),
  customer_name   VARCHAR(255) NOT NULL,
  phone_number    VARCHAR(20),
  address         VARCHAR(255),
  service_date    DATE NOT NULL,
  due_date        DATE,
  total_amount    NUMERIC(15,2) NOT NULL,                 -- giá bán cho khách
  cost_amount     NUMERIC(15,2) NOT NULL DEFAULT 0,        -- giá gốc/giá vốn
  paid_amount     NUMERIC(15,2) DEFAULT 0,
  notes           TEXT,
  company_id      INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- PAYMENTS — lịch sử thanh toán (sổ giao dịch). MỚI — best practice kế toán:
-- KHÔNG sửa cột `paid` trực tiếp, luôn ghi 1 dòng vào đây để có audit trail.
-- Mỗi payment gắn với 1 debt HOẶC 1 passport (không cả hai).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  debt_id      INTEGER REFERENCES debts(id) ON DELETE CASCADE,
  passport_id  INTEGER REFERENCES passports(id) ON DELETE CASCADE,
  amount       DECIMAL(15,2) NOT NULL,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  method       VARCHAR(30),                              -- cash | bank_transfer | momo | ...
  notes        TEXT,
  created_at   TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_payment_target CHECK (
    (debt_id IS NOT NULL AND passport_id IS NULL) OR
    (debt_id IS NULL     AND passport_id IS NOT NULL)
  )
);

-- ---------------------------------------------------------------------------
-- FUND_DEPOSITS — nộp quỹ (đại lý cấp 2 nộp tiền lên cấp 1). Sổ theo dõi.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fund_deposits (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,  -- người nộp
  amount       DECIMAL(15,2) NOT NULL,
  deposit_date DATE NOT NULL DEFAULT CURRENT_DATE,
  method       VARCHAR(30),                              -- cash | bank_transfer | momo
  notes        TEXT,
  created_at   TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- INVOICES — hóa đơn
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoices (
  id             SERIAL PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invoice_number VARCHAR(50) NOT NULL,
  customer_id    INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  company_id     INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  issue_date     DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date       DATE,
  subtotal       DECIMAL(15,2) NOT NULL DEFAULT 0,
  tax_amount     DECIMAL(15,2) NOT NULL DEFAULT 0,
  total_amount   DECIMAL(15,2) NOT NULL DEFAULT 0,
  status         VARCHAR(20) NOT NULL DEFAULT 'unpaid',  -- unpaid | partial | paid | cancelled
  notes          TEXT,
  created_at     TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id          SERIAL PRIMARY KEY,
  invoice_id  INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  debt_id     INTEGER REFERENCES debts(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  quantity    INTEGER NOT NULL DEFAULT 1,
  unit_price  DECIMAL(15,2) NOT NULL DEFAULT 0,
  amount      DECIMAL(15,2) NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------------
-- TRAIN_TICKETS — công nợ vé tàu hỏa (tương tự debts cho vé máy bay).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS train_tickets (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id   INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name VARCHAR(255) NOT NULL,
  phone_number  VARCHAR(20),
  train_no      VARCHAR(50),                            -- số tàu (VD: SE7)
  route         VARCHAR(100),                           -- ga đi - ga đến
  seat_class    VARCHAR(100),                           -- loại chỗ/giường
  depart_date   DATE,                                   -- ngày đi
  issue_date    DATE,
  due_date      DATE,
  ticket_source VARCHAR(100),
  ticket_amount DECIMAL(15,2) NOT NULL DEFAULT 0,        -- giá bán
  cost_amount   DECIMAL(15,2) NOT NULL DEFAULT 0,        -- giá gốc
  paid          DECIMAL(15,2) NOT NULL DEFAULT 0,        -- tổng đã trả (suy ra từ payments)
  notes         TEXT,
  company_id    INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- TOURS — nghiệp vụ Du lịch (bán tour, công nợ + lợi nhuận).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tours (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id   INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name VARCHAR(255) NOT NULL,
  phone_number  VARCHAR(20),
  tour_name     VARCHAR(255),                          -- tên tour / điểm đến
  depart_date   DATE,                                  -- ngày đi
  return_date   DATE,                                  -- ngày về
  pax           INTEGER DEFAULT 1,                     -- số khách
  issue_date    DATE,
  due_date      DATE,
  source        VARCHAR(100),                          -- nguồn/đối tác điều hành
  sell_amount   DECIMAL(15,2) NOT NULL DEFAULT 0,       -- giá bán (tổng)
  cost_amount   DECIMAL(15,2) NOT NULL DEFAULT 0,       -- giá gốc (tổng)
  paid          DECIMAL(15,2) NOT NULL DEFAULT 0,       -- đã trả (suy ra từ payments)
  status        VARCHAR(20) NOT NULL DEFAULT 'deposited', -- consulting|deposited|completed|cancelled
  notes         TEXT,
  company_id    INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- STICKY_NOTES — ghi chú nhanh dạng sticky, riêng tư theo từng user.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sticky_notes (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content    TEXT        NOT NULL DEFAULT '',
  color      VARCHAR(20) NOT NULL DEFAULT 'yellow',   -- yellow | green | pink | blue | purple
  pinned     BOOLEAN     NOT NULL DEFAULT FALSE,
  position   INTEGER     NOT NULL DEFAULT 0,           -- thứ tự sắp xếp do người dùng kéo
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- TICKET_WATCHES — yêu cầu "canh vé" cho khách (theo dõi vé rẻ theo chặng/ngày).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ticket_watches (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_name VARCHAR(255) NOT NULL,
  phone_number  VARCHAR(20),
  route         VARCHAR(100),                          -- VD: SGN-HAN
  depart_date   DATE,                                  -- ngày đi mong muốn
  return_date   DATE,                                  -- ngày về (khứ hồi, có thể trống)
  airline       VARCHAR(50),
  pax           INTEGER DEFAULT 1,                     -- số khách
  target_price  DECIMAL(15,2) DEFAULT 0,               -- giá mong muốn
  status        VARCHAR(20) NOT NULL DEFAULT 'watching', -- watching | quoted | booked | cancelled
  notes         TEXT,
  -- Auto canh giá (worker fareWatcher lấy giá định kỳ rồi cảnh báo khi ≤ target_price):
  auto_track      BOOLEAN     NOT NULL DEFAULT FALSE,     -- bật/tắt tự động lấy giá cho yêu cầu này
  last_price      DECIMAL(15,2),                          -- giá thấp nhất lấy được lần gần nhất
  prev_price      DECIMAL(15,2),                          -- giá lần canh TRƯỚC (để tính xu hướng ↓/↑)
  last_currency   VARCHAR(8)  DEFAULT 'VND',
  last_checked_at TIMESTAMPTZ,                            -- lần worker chạy gần nhất (kể cả lỗi)
  last_check_ok   BOOLEAN,                                -- lần gần nhất có lấy được giá không
  last_error      TEXT,                                   -- thông báo lỗi lần gần nhất (nếu có)
  last_airline      VARCHAR(60),                          -- hãng của giá lấy gần nhất (vd "VietJet")
  last_flight_no    VARCHAR(30),                          -- số hiệu chuyến rẻ nhất (vd "VJ123")
  last_depart_time  VARCHAR(40),                          -- giờ bay chuyến rẻ nhất ('yyyy-mm-dd HH:MM')
  alerted_at      TIMESTAMPTZ,                            -- lần gần nhất đã cảnh báo đạt giá (chống spam)
  created_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Bổ sung cột cho DB đã tạo từ trước (idempotent — chạy lại không sao).
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS auto_track      BOOLEAN     NOT NULL DEFAULT FALSE;
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS last_price      DECIMAL(15,2);
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS prev_price      DECIMAL(15,2);
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS last_currency   VARCHAR(8)  DEFAULT 'VND';
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ;
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS last_check_ok   BOOLEAN;
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS last_error      TEXT;
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS last_airline      VARCHAR(60);
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS last_flight_no    VARCHAR(30);
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS last_depart_time  VARCHAR(40);
ALTER TABLE ticket_watches ADD COLUMN IF NOT EXISTS alerted_at      TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- FARE_SNAPSHOTS — lịch sử giá mỗi lần worker lấy được (vẽ biểu đồ + audit).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fare_snapshots (
  id          SERIAL PRIMARY KEY,
  watch_id    INTEGER NOT NULL REFERENCES ticket_watches(id) ON DELETE CASCADE,
  source      VARCHAR(20),                 -- nguồn giá: serpapi | vn (adapter HTTP trực tiếp)
  airline     VARCHAR(50),                 -- hãng khớp được (nếu phân biệt)
  price       DECIMAL(15,2),               -- giá thấp nhất (1 khách, 1 chiều); NULL nếu lỗi
  currency    VARCHAR(8) DEFAULT 'VND',
  flight_no   VARCHAR(20),
  depart_time VARCHAR(40),
  ok          BOOLEAN NOT NULL DEFAULT TRUE,
  error       TEXT,
  created_at  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Đếm lượt gọi API ngoài theo tháng (vd SerpApi free 250 search/tháng — xem
-- workers/lib/serpapi.js). Web service và worker cùng trỏ 1 DB nên hạn mức là
-- TỔNG chung, không vượt dù chạy nhiều tiến trình.
CREATE TABLE IF NOT EXISTS api_usage (
  provider VARCHAR(32) NOT NULL,           -- 'serpapi', ...
  period   CHAR(7)     NOT NULL,           -- tháng dạng 'YYYY-MM'
  used     INTEGER     NOT NULL DEFAULT 0,
  PRIMARY KEY (provider, period)
);

-- ---------------------------------------------------------------------------
-- AIRLINES — hãng bay + link check-in tự khai báo (để khỏi sửa code khi có hãng mới).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS airlines (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        VARCHAR(100) NOT NULL,   -- tên hãng (dùng để khớp với ô "Hãng" của vé)
  code        VARCHAR(10),             -- mã 2 ký tự (VD: VJ, VN) — tùy chọn
  checkin_url TEXT NOT NULL,           -- link check-in online của hãng
  created_at  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- PASSWORD_RESETS — token đặt lại mật khẩu (gửi qua email, hết hạn + dùng 1 lần).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS password_resets (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash VARCHAR(255) NOT NULL,                  -- sha256 của token (không lưu token thô)
  expires_at TIMESTAMPTZ NOT NULL,
  used       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_password_resets_token ON password_resets(token_hash);

-- ============================================================================
-- NÂNG CẤP DB CŨ — thêm cột mới nếu chưa có (an toàn cho DB đang có dữ liệu)
-- ============================================================================
-- Phân cấp đại lý: users.parent_id (cấp 1 là cha của cấp 2) + role.
ALTER TABLE users     ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user';
ALTER TABLE users     ADD COLUMN IF NOT EXISTS full_name VARCHAR(255);
ALTER TABLE users     ADD COLUMN IF NOT EXISTS parent_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users     ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ;
-- Cờ tính năng theo user (vd {"fareWatch": true}); admin luôn bật, xem utils/features.js.
ALTER TABLE users     ADD COLUMN IF NOT EXISTS features JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE debts     ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
ALTER TABLE debts     ADD COLUMN IF NOT EXISTS due_date DATE;
ALTER TABLE debts     ADD COLUMN IF NOT EXISTS airline VARCHAR(50);
ALTER TABLE debts     ADD COLUMN IF NOT EXISTS cost_amount DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE debts     ADD COLUMN IF NOT EXISTS ticket_source VARCHAR(100);
ALTER TABLE debts     ADD COLUMN IF NOT EXISTS checked_in BOOLEAN NOT NULL DEFAULT FALSE;

-- Bỏ ràng buộc "mỗi SĐT 1 khách" (chuyển sang định danh theo tên + SĐT).
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_user_id_phone_key;
ALTER TABLE passports ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
ALTER TABLE passports ADD COLUMN IF NOT EXISTS due_date DATE;
ALTER TABLE passports ADD COLUMN IF NOT EXISTS cost_amount NUMERIC(15,2) NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS birthday DATE;

-- Theo dõi thanh toán vào tài khoản nào: 'self' = TK cá nhân, 'agency' = TK đại lý cấp trên.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_target VARCHAR(20) NOT NULL DEFAULT 'self';

-- Payments hỗ trợ thêm vé tàu + tour: mỗi payment gắn đúng 1 đối tượng.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS train_ticket_id INTEGER REFERENCES train_tickets(id) ON DELETE CASCADE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS tour_id INTEGER REFERENCES tours(id) ON DELETE CASCADE;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS chk_payment_target;
ALTER TABLE payments ADD CONSTRAINT chk_payment_target CHECK (
  (debt_id IS NOT NULL)::int + (passport_id IS NOT NULL)::int + (train_ticket_id IS NOT NULL)::int + (tour_id IS NOT NULL)::int = 1
);

-- ---------------------------------------------------------------------------
-- AUDIT_LOGS — nhật ký thao tác (ai làm gì, lúc nào). Ghi nền từ utils/audit.js.
-- action: create | update | delete | payment | login
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  username   VARCHAR(255),
  action     VARCHAR(20) NOT NULL,
  entity     VARCHAR(30) NOT NULL,
  entity_id  INTEGER,
  summary    TEXT,
  details    JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ============================================================================
-- DÒNG TIỀN v3 (docs/MONEY-FLOWS.md) — tài khoản, nhà cung cấp, giá vốn nhiều
-- khoản, ví trả trước. CHỈ THÊM bảng/cột (IF NOT EXISTS), không đụng dữ liệu cũ:
-- cost_amount giữ nguyên với các dòng chưa có cost_items.
-- ============================================================================

-- Tài khoản tiền (ngân hàng / ví / TK người khác giữ hộ)
CREATE TABLE IF NOT EXISTS money_accounts (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            VARCHAR(100) NOT NULL,                 -- "TCB chính", "VIB", "TK chị Lan"
  bank            VARCHAR(50),                           -- TCB / VIB / ACB / MoMo / Tiền mặt ...
  account_number  VARCHAR(50),
  holder_name     VARCHAR(255),                          -- chủ tài khoản
  is_own          BOOLEAN NOT NULL DEFAULT TRUE,         -- FALSE = TK người khác giữ hộ (tiền cần thu về)
  opening_balance DECIMAL(15,2) NOT NULL DEFAULT 0,
  archived        BOOLEAN NOT NULL DEFAULT FALSE,
  notes           TEXT,
  created_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Nhà cung cấp: F1, người làm down, khác
CREATE TABLE IF NOT EXISTS suppliers (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       VARCHAR(255) NOT NULL,
  kind       VARCHAR(20) NOT NULL DEFAULT 'other',      -- f1 | down | other
  phone      VARCHAR(20),
  notes      TEXT,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Dòng giá vốn của 1 dịch vụ (gắn đúng 1 trong 4 bảng, giống payments)
CREATE TABLE IF NOT EXISTS cost_items (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  debt_id         INTEGER REFERENCES debts(id) ON DELETE CASCADE,
  passport_id     INTEGER REFERENCES passports(id) ON DELETE CASCADE,
  train_ticket_id INTEGER REFERENCES train_tickets(id) ON DELETE CASCADE,
  tour_id         INTEGER REFERENCES tours(id) ON DELETE CASCADE,
  supplier_id     INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  label           VARCHAR(100) NOT NULL,                 -- "Giá vé F1", "Phí F1", "Phí down", "Khác"
  amount          DECIMAL(15,2) NOT NULL DEFAULT 0,
  paid_amount     DECIMAL(15,2) NOT NULL DEFAULT 0,      -- = SUM(supplier_payments gắn với dòng này), server tính
  due_date        DATE,                                  -- hạn trả NCC (tuỳ chọn)
  position        INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_cost_item_target CHECK (
    (debt_id IS NOT NULL)::int + (passport_id IS NOT NULL)::int + (train_ticket_id IS NOT NULL)::int + (tour_id IS NOT NULL)::int = 1
  )
);

-- Tiền trả ra cho nhà cung cấp (có thể gắn 1 dòng giá vốn, hoặc trả gộp)
CREATE TABLE IF NOT EXISTS supplier_payments (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  supplier_id  INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  cost_item_id INTEGER REFERENCES cost_items(id) ON DELETE SET NULL,   -- xoá dòng giá vốn: tiền đã trả vẫn còn (thành trả gộp)
  account_id   INTEGER REFERENCES money_accounts(id) ON DELETE SET NULL,
  amount       DECIMAL(15,2) NOT NULL CHECK (amount > 0),
  pay_date     DATE NOT NULL DEFAULT CURRENT_DATE,
  reconciled   BOOLEAN NOT NULL DEFAULT FALSE,
  notes        TEXT,
  created_at   TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Ví trả trước theo khách (đại lý cấp dưới cũng là 1 khách)
CREATE TABLE IF NOT EXISTS wallet_entries (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind        VARCHAR(20) NOT NULL,                      -- topup (+) | charge (−) | refund (−) | adjust (±)
  amount      DECIMAL(15,2) NOT NULL,                    -- có dấu: nạp dương, trừ âm
  entry_date  DATE NOT NULL DEFAULT CURRENT_DATE,
  account_id  INTEGER REFERENCES money_accounts(id) ON DELETE SET NULL,  -- topup/refund: tiền vào/ra TK nào
  payment_id  INTEGER REFERENCES payments(id) ON DELETE CASCADE,         -- charge: dòng payments đã tạo
  reconciled  BOOLEAN NOT NULL DEFAULT FALSE,
  notes       TEXT,
  created_at  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE payments      ADD COLUMN IF NOT EXISTS account_id   INTEGER REFERENCES money_accounts(id) ON DELETE SET NULL;
ALTER TABLE payments      ADD COLUMN IF NOT EXISTS reconciled   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE debts         ADD COLUMN IF NOT EXISTS ticket_kind  VARCHAR(10) NOT NULL DEFAULT 'normal'; -- normal | down
ALTER TABLE debts         ADD COLUMN IF NOT EXISTS cost_pending BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE passports     ADD COLUMN IF NOT EXISTS cost_pending BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE train_tickets ADD COLUMN IF NOT EXISTS cost_pending BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tours         ADD COLUMN IF NOT EXISTS cost_pending BOOLEAN NOT NULL DEFAULT FALSE;

-- ============================================================================
-- DÒNG TIỀN v3.1 (docs/MONEY-FLOWS.md) — chuyển TK, thu chi khác, phiếu thu nhiều vé,
-- huỷ/hoàn/đổi vé, trả thừa vào ví. CHỈ THÊM bảng/cột; riêng supplier_payments (bảng v3,
-- chưa lên production) được nới ràng buộc amount > 0 thành amount <> 0 (âm = NCC trả lại).
-- ============================================================================

-- Chuyển tiền giữa 2 tài khoản (vd TK chị Lan trả về TCB, rút tiền mặt). fee = phí chuyển, trừ ở TK nguồn.
CREATE TABLE IF NOT EXISTS account_transfers (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_account_id INTEGER NOT NULL REFERENCES money_accounts(id) ON DELETE CASCADE,
  to_account_id   INTEGER NOT NULL REFERENCES money_accounts(id) ON DELETE CASCADE,
  amount          DECIMAL(15,2) NOT NULL CHECK (amount > 0),
  fee             DECIMAL(15,2) NOT NULL DEFAULT 0 CHECK (fee >= 0),
  transfer_date   DATE NOT NULL DEFAULT CURRENT_DATE,
  reconciled_from BOOLEAN NOT NULL DEFAULT FALSE,
  reconciled_to   BOOLEAN NOT NULL DEFAULT FALSE,
  notes           TEXT,
  created_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_transfer_accounts CHECK (from_account_id <> to_account_id)
);

-- Thu chi khác ngoài vé (phí ngân hàng, văn phòng, lương, rút tiền riêng, góp vốn...)
CREATE TABLE IF NOT EXISTS account_entries (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES money_accounts(id) ON DELETE CASCADE,
  direction  VARCHAR(3) NOT NULL CHECK (direction IN ('in','out')),
  amount     DECIMAL(15,2) NOT NULL CHECK (amount > 0),
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  category   VARCHAR(50) NOT NULL DEFAULT 'Khác',
  reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  notes      TEXT,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Phiếu thu: 1 lần khách chuyển khoản, chia cho nhiều dịch vụ (+ phần thừa vào ví)
CREATE TABLE IF NOT EXISTS receipts (
  id             SERIAL PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id    INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  account_id     INTEGER REFERENCES money_accounts(id) ON DELETE SET NULL,
  amount         DECIMAL(15,2) NOT NULL CHECK (amount > 0),
  receipt_date   DATE NOT NULL DEFAULT CURRENT_DATE,
  method         VARCHAR(30),
  payment_target VARCHAR(20) NOT NULL DEFAULT 'self',
  reconciled     BOOLEAN NOT NULL DEFAULT FALSE,
  notes          TEXT,
  created_at     TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE payments       ADD COLUMN IF NOT EXISTS receipt_id INTEGER REFERENCES receipts(id) ON DELETE CASCADE;
ALTER TABLE payments       ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'payment'; -- payment | refund (hoàn tiền khách, amount ÂM)
ALTER TABLE wallet_entries ADD COLUMN IF NOT EXISTS receipt_id INTEGER REFERENCES receipts(id) ON DELETE CASCADE;
-- wallet_entries.kind thêm giá trị 'credit' (+): hoàn vé vào ví (gắn payment_id của dòng hoàn); không có tiền thật đi qua TK.
ALTER TABLE cost_items     ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'cost'; -- cost | refund (NCC hoàn, amount ÂM) | change (phí đổi)
-- supplier_payments: cho phép amount ÂM = NCC trả lại tiền cho mình (tiền VÀO tài khoản).
ALTER TABLE supplier_payments DROP CONSTRAINT IF EXISTS supplier_payments_amount_check;
ALTER TABLE supplier_payments DROP CONSTRAINT IF EXISTS chk_supplier_payment_amount;
ALTER TABLE supplier_payments ADD CONSTRAINT chk_supplier_payment_amount CHECK (amount <> 0);
-- Trạng thái huỷ trên 3 bảng chưa có trạng thái (tours dùng tours.status = 'cancelled' sẵn có)
ALTER TABLE debts         ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active'; -- active | cancelled
ALTER TABLE passports     ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';
ALTER TABLE train_tickets ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';
-- Giá bán gốc trước khi huỷ + ngày/ghi chú huỷ (cả 4 bảng)
ALTER TABLE debts         ADD COLUMN IF NOT EXISTS original_amount DECIMAL(15,2);
ALTER TABLE debts         ADD COLUMN IF NOT EXISTS cancelled_at DATE;
ALTER TABLE debts         ADD COLUMN IF NOT EXISTS cancel_note TEXT;
ALTER TABLE passports     ADD COLUMN IF NOT EXISTS original_amount DECIMAL(15,2);
ALTER TABLE passports     ADD COLUMN IF NOT EXISTS cancelled_at DATE;
ALTER TABLE passports     ADD COLUMN IF NOT EXISTS cancel_note TEXT;
ALTER TABLE train_tickets ADD COLUMN IF NOT EXISTS original_amount DECIMAL(15,2);
ALTER TABLE train_tickets ADD COLUMN IF NOT EXISTS cancelled_at DATE;
ALTER TABLE train_tickets ADD COLUMN IF NOT EXISTS cancel_note TEXT;
ALTER TABLE tours         ADD COLUMN IF NOT EXISTS original_amount DECIMAL(15,2);
ALTER TABLE tours         ADD COLUMN IF NOT EXISTS cancelled_at DATE;
ALTER TABLE tours         ADD COLUMN IF NOT EXISTS cancel_note TEXT;
-- Vé khứ hồi: ngày bay chiều về + check-in chiều về riêng (NULL = vé một chiều).
-- Cùng 1 dòng vé (tiền/công nợ không tách), chỉ thêm thông tin chuyến về để trang Sắp bay nhắc check-in.
ALTER TABLE debts         ADD COLUMN IF NOT EXISTS return_date DATE;
ALTER TABLE debts         ADD COLUMN IF NOT EXISTS checked_in_return BOOLEAN NOT NULL DEFAULT FALSE;

-- ============================================================================
-- INDEXES
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_users_parent_id       ON users(parent_id);
CREATE INDEX IF NOT EXISTS idx_customers_user_id      ON customers(user_id);
CREATE INDEX IF NOT EXISTS idx_companies_user_id      ON companies(user_id);
CREATE INDEX IF NOT EXISTS idx_flight_routes_user_id  ON flight_routes(user_id);

CREATE INDEX IF NOT EXISTS idx_debts_user_id          ON debts(user_id);
CREATE INDEX IF NOT EXISTS idx_debts_customer_id      ON debts(customer_id);
CREATE INDEX IF NOT EXISTS idx_debts_company_id       ON debts(company_id);
CREATE INDEX IF NOT EXISTS idx_debts_issue_date       ON debts(issue_date);
CREATE INDEX IF NOT EXISTS idx_debts_customer_name    ON debts(customer_name);

CREATE INDEX IF NOT EXISTS idx_passports_user_id      ON passports(user_id);
CREATE INDEX IF NOT EXISTS idx_passports_customer_id  ON passports(customer_id);
CREATE INDEX IF NOT EXISTS idx_passports_company_id   ON passports(company_id);
CREATE INDEX IF NOT EXISTS idx_passports_service_date ON passports(service_date);

CREATE INDEX IF NOT EXISTS idx_payments_user_id       ON payments(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_debt_id       ON payments(debt_id);
CREATE INDEX IF NOT EXISTS idx_payments_passport_id   ON payments(passport_id);

CREATE INDEX IF NOT EXISTS idx_fund_deposits_user_id  ON fund_deposits(user_id);
CREATE INDEX IF NOT EXISTS idx_sticky_notes_user_id   ON sticky_notes(user_id);
CREATE INDEX IF NOT EXISTS idx_ticket_watches_user_id ON ticket_watches(user_id);
CREATE INDEX IF NOT EXISTS idx_ticket_watches_depart  ON ticket_watches(depart_date);
CREATE INDEX IF NOT EXISTS idx_ticket_watches_auto    ON ticket_watches(auto_track) WHERE auto_track = TRUE;
CREATE INDEX IF NOT EXISTS idx_fare_snapshots_watch   ON fare_snapshots(watch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_airlines_user_id       ON airlines(user_id);
CREATE INDEX IF NOT EXISTS idx_train_tickets_user_id  ON train_tickets(user_id);
CREATE INDEX IF NOT EXISTS idx_train_tickets_depart   ON train_tickets(depart_date);
CREATE INDEX IF NOT EXISTS idx_payments_train_ticket  ON payments(train_ticket_id);
CREATE INDEX IF NOT EXISTS idx_tours_user_id          ON tours(user_id);
CREATE INDEX IF NOT EXISTS idx_tours_depart           ON tours(depart_date);
CREATE INDEX IF NOT EXISTS idx_payments_tour          ON payments(tour_id);
CREATE INDEX IF NOT EXISTS idx_invoices_user_id       ON invoices(user_id);
CREATE INDEX IF NOT EXISTS idx_invoices_customer_id   ON invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice  ON invoice_items(invoice_id);
-- Hạn thanh toán (dashboard: sắp đến hạn / quá hạn) + sổ thanh toán theo tài khoản nhận.
CREATE INDEX IF NOT EXISTS idx_debts_due_date         ON debts(due_date);
CREATE INDEX IF NOT EXISTS idx_passports_due_date     ON passports(due_date);
CREATE INDEX IF NOT EXISTS idx_train_tickets_due_date ON train_tickets(due_date);
CREATE INDEX IF NOT EXISTS idx_tours_due_date         ON tours(due_date);
CREATE INDEX IF NOT EXISTS idx_payments_user_target   ON payments(user_id, payment_target);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_time   ON audit_logs(user_id, created_at DESC);
-- Dòng tiền v3
CREATE INDEX IF NOT EXISTS idx_money_accounts_user_id     ON money_accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_user_id          ON suppliers(user_id);
CREATE INDEX IF NOT EXISTS idx_cost_items_user_id         ON cost_items(user_id);
CREATE INDEX IF NOT EXISTS idx_cost_items_debt_id         ON cost_items(debt_id);
CREATE INDEX IF NOT EXISTS idx_cost_items_passport_id     ON cost_items(passport_id);
CREATE INDEX IF NOT EXISTS idx_cost_items_train_ticket_id ON cost_items(train_ticket_id);
CREATE INDEX IF NOT EXISTS idx_cost_items_tour_id         ON cost_items(tour_id);
CREATE INDEX IF NOT EXISTS idx_cost_items_supplier_id     ON cost_items(supplier_id);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_user_id  ON supplier_payments(user_id);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_supplier ON supplier_payments(supplier_id);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_account  ON supplier_payments(account_id);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_item     ON supplier_payments(cost_item_id);
CREATE INDEX IF NOT EXISTS idx_wallet_entries_user_id     ON wallet_entries(user_id);
CREATE INDEX IF NOT EXISTS idx_wallet_entries_customer    ON wallet_entries(customer_id);
CREATE INDEX IF NOT EXISTS idx_wallet_entries_account     ON wallet_entries(account_id);
CREATE INDEX IF NOT EXISTS idx_wallet_entries_payment     ON wallet_entries(payment_id);
CREATE INDEX IF NOT EXISTS idx_payments_account_id        ON payments(account_id);
-- Dòng tiền v3.1
CREATE INDEX IF NOT EXISTS idx_account_transfers_user_id ON account_transfers(user_id);
CREATE INDEX IF NOT EXISTS idx_account_transfers_from    ON account_transfers(from_account_id);
CREATE INDEX IF NOT EXISTS idx_account_transfers_to      ON account_transfers(to_account_id);
CREATE INDEX IF NOT EXISTS idx_account_entries_user_id   ON account_entries(user_id);
CREATE INDEX IF NOT EXISTS idx_account_entries_account   ON account_entries(account_id);
CREATE INDEX IF NOT EXISTS idx_receipts_user_id          ON receipts(user_id);
CREATE INDEX IF NOT EXISTS idx_receipts_customer         ON receipts(customer_id);
CREATE INDEX IF NOT EXISTS idx_receipts_account          ON receipts(account_id);
CREATE INDEX IF NOT EXISTS idx_payments_receipt_id       ON payments(receipt_id);
CREATE INDEX IF NOT EXISTS idx_wallet_entries_receipt    ON wallet_entries(receipt_id);

-- ============================================================================
-- TRIGGER tự cập nhật updated_at — best practice, đỡ phải set tay trong code
-- ============================================================================
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','companies','customers','debts','passports','invoices','sticky_notes','ticket_watches','airlines','train_tickets','tours','money_accounts','suppliers']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON %I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON %I
         FOR EACH ROW EXECUTE FUNCTION set_updated_at();', t, t);
  END LOOP;
END $$;

-- ============================================================================
-- XÁC THỰC 2 LỚP (TOTP) — docs/2FA.md. Chỉ thêm cột/bảng; mặc định TẮT cho mọi tài khoản.
-- ============================================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc  TEXT;                          -- khoá TOTP đã mã hoá (AES-256-GCM)
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_enc TEXT;                          -- khoá đang cài, chưa xác nhận
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled     BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at  TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step   BIGINT;                        -- bước TOTP đã dùng gần nhất (chống dùng lại mã)
ALTER TABLE users ADD COLUMN IF NOT EXISTS twofa_required   BOOLEAN NOT NULL DEFAULT FALSE; -- admin/cấp trên bắt buộc 2FA cho tài khoản này
ALTER TABLE users ADD COLUMN IF NOT EXISTS twofa_version    INTEGER NOT NULL DEFAULT 0;     -- tăng khi bật/tắt/reset → vô hiệu "thiết bị ghi nhớ"

CREATE TABLE IF NOT EXISTS user_backup_codes (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  VARCHAR(128) NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_user_backup_codes_user ON user_backup_codes(user_id);
