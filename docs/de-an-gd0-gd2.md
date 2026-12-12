# Đề án GĐ 0 + GĐ 2 — tách bảng dữ liệu và lõi tính toán Rust

Bản khảo sát và kế hoạch, soạn 12/12/2026. Chưa đụng vào code hay dữ liệu — chờ duyệt.

## 1. Hiện trạng lưu trữ

Toàn bộ sổ sách của một cơ sở nằm trong **một ô LONGTEXT**:

```sql
app_data         (id = workspace, data LONGTEXT, version INT, updated_at, updated_by)
app_data_history (id, data LONGTEXT, version, updated_by, app_data_id, saved_at)
workspaces       (id, name, created_at)
users            (id, username, password_hash, fullname, role, active)
```

`data` chứa 37 mảng: `products`, `customers`, `suppliers`, `salesInvoices`, `purchases`, `receipts`, `payments`, `payrolls`, `capitalContributions`, `taxInvoices`, `activityLog`, … Sổ ketoan hiện có 465 hoá đơn bán, 852 sản phẩm, 1.417 bí danh, 853 dòng nhật ký.

Mỗi lần bấm lưu, `api/data.php` làm đúng chuỗi này:

1. `SELECT … FOR UPDATE` khoá dòng app_data
2. so `version` client gửi lên với version hiện tại → khác là **409 conflict**
3. `pw_changed_top_keys` — phân quyền ghi theo mục lớn (vai trò `nhanvien` chỉ được sửa 13 mục)
4. `pw_data_loss_check` — chặn nếu mục lớn nào tụt xuống 0 hoặc mất quá nửa
5. `pw_snapshot_history` — **chép nguyên khối cũ** sang bảng lịch sử, giữ 80 bản
6. ghi đè khối mới, `version + 1`

### Bốn hệ quả đang gây đau

| Triệu chứng | Nguyên nhân gốc |
|---|---|
| Mất dữ liệu vừa nhập, trang tự tải lại | Bước 2: version tính trên **cả sổ**. Hai người sửa hai chỗ hoàn toàn khác nhau vẫn đụng nhau. Client thua thì app tải lại, nuốt luôn phần chưa lưu. |
| Trang treo, load chậm | Mỗi lần mở phải tải và dựng lại **cả sổ** trong bộ nhớ trình duyệt, kể cả khi chỉ xem một màn hình. |
| Lưu một chứng từ cũng tốn bằng cả sổ | Bước 5 + 6: ghi ~1 MB lên server và chép thêm ~1 MB vào lịch sử cho **mỗi lần** bấm lưu. |
| Không truy được ai sửa gì | Lịch sử là ảnh chụp cả sổ, muốn biết đổi gì phải so hai khối JSON. |

> Số liệu cần đo chính xác khi có đăng nhập: `JSON.stringify(PW.data).length` của cả ba sổ, và `SELECT SUM(LENGTH(data)) FROM app_data_history`. Ước lượng hiện tại của sổ ketoan là 0,9–1,2 MB mỗi bản, tức bảng lịch sử đang giữ khoảng 80–100 MB.

## 2. GĐ 0 — tách bảng, giữ nguyên giao diện

Nguyên tắc xuyên suốt: **không sửa 40 module giao diện**. Mọi thay đổi gói trong `api/` và `assets/db.js`.

### Bước A — bảng bản ghi (2–3 ngày)

Thay vì dựng ngay 45 bảng cột cứng cho 37 loại chứng từ, làm một bảng bản ghi dùng chung. Đây là bước đổi ít nhất mà gỡ được cả bốn vấn đề trên:

```sql
CREATE TABLE records (
  ws         INT          NOT NULL,
  coll       VARCHAR(40)  NOT NULL,   -- 'salesInvoices', 'products', …
  id         VARCHAR(40)  NOT NULL,   -- giữ nguyên id chuỗi app đang dùng
  data       JSON         NOT NULL,
  rev        INT          NOT NULL DEFAULT 1,
  updated_at TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  updated_by VARCHAR(50)  DEFAULT '',
  deleted_at TIMESTAMP    NULL,
  PRIMARY KEY (ws, coll, id),
  KEY idx_coll_date ((CAST(data->>'$.date' AS DATE))),
  KEY idx_code      ((CAST(data->>'$.code' AS CHAR(30)))),
  KEY idx_taxno     ((CAST(data->>'$.taxNo' AS CHAR(30))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Giữ nguyên `id` dạng chuỗi (`idmwx090gzfg1j`) là điểm mấu chốt — mọi tham chiếu `customerId`, `productId`, `invoiceId` trong dữ liệu cũ vẫn đúng, không phải ánh xạ lại gì.

Bảng lịch sử đổi thành **theo từng bản ghi**, nhẹ hơn hàng trăm lần:

```sql
CREATE TABLE record_history (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  ws INT, coll VARCHAR(40), rec_id VARCHAR(40),
  rev INT, data JSON, updated_by VARCHAR(50), saved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_rec (ws, coll, rec_id, rev)
);
```

### Bước B — client gửi thay đổi thay vì cả sổ

`assets/db.js` giữ sẵn một bản sao của dữ liệu lúc tải về. Khi lưu, nó **tự so** để biết bản ghi nào đổi, rồi chỉ gửi những bản ghi đó:

```json
{ "ws": 1, "ops": [
  {"coll":"salesInvoices","op":"upsert","id":"idm…","rev":3,"data":{…}},
  {"coll":"products","op":"upsert","id":"idm…","rev":12,"data":{…}}
]}
```

Server áp dụng trong một transaction, mỗi bản ghi kiểm `rev` riêng. **Hai người sửa hai chứng từ khác nhau không còn đụng nhau.** Chỉ khi hai người sửa đúng cùng một chứng từ mới báo xung đột, và lúc đó báo đúng chứng từ nào chứ không bắt tải lại cả sổ.

Việc so sánh này nằm trọn trong `db.js`, nên **40 module giao diện không phải sửa một dòng** — chúng vẫn gọi `PW.save()` như cũ.

### Bước C — chuyển đổi không rủi ro

Ba giai đoạn, mỗi giai đoạn quay lui được tức thì:

1. **Ghi song song.** Lưu vào cả `records` lẫn `app_data` như cũ. Đọc vẫn từ `app_data`. Nếu Rust/bảng mới có lỗi gì, xoá bảng mới là xong, không ảnh hưởng gì.
2. **Đối chiếu.** Mỗi ngày dựng lại khối JSON từ `records` và so từng byte với `app_data`. Chạy đến khi khớp liên tục một tuần.
3. **Đổi chiều đọc.** Đọc từ `records`, vẫn ghi `app_data` thêm một tháng làm phao. Sau đó mới bỏ.

### Bước D — tải theo nhu cầu (sau, tuỳ chọn)

Khi dữ liệu đã nằm theo dòng, màn hình nặng có thể chỉ tải phần cần (hoá đơn trong khoảng ngày, 50 sản phẩm đầu…). Bước này **có** phải sửa module nên làm sau, và chỉ làm cho vài màn hình nặng nhất. Đây là thứ chữa dứt điểm chuyện treo trang.

### Phải giữ lại, không được làm mất

- Phân quyền ghi theo mục của vai trò `nhanvien` (13 mục trong `pw_allowed_sections`) → chuyển thành kiểm `coll` của từng op.
- Lớp chắn mất dữ liệu `pw_data_loss_check` → thay bằng quy tắc mới: một lần lưu xoá quá N bản ghi thì chặn, vì giờ xoá là thao tác có chủ đích trên từng dòng.
- Khả năng khôi phục 80 bản → `record_history` giữ được nhiều hơn hẳn với dung lượng nhỏ hơn.

## 3. GĐ 2 — lõi tính toán bằng Rust

Bóc các công thức ra một thư viện thuần tính toán, không đọc ghi gì, biên dịch hai đích: WASM cho trình duyệt và thư viện thường cho server.

```
dali-core/
  src/money.rs     Tien(i64) — đơn vị đồng, cấm số thực, làm tròn có quy tắc rõ ràng
  src/tax.rs       kỳ kê khai, thuế suất, hiệu lực hoá đơn, tổng hợp VAT, chỉ tiêu 22–43
  src/costing.rs   giá vốn đơn vị, giá mua bình quân, giá thành sản xuất, combo
  src/payroll.rs   lương công nhật, phụ cấp chia theo ngày công, đơn giá một công
  src/ledger.rs    công nợ khách/NCC, số dư quỹ, chi phí kỳ
  tests/           kiểm thử từng quy tắc
dali-wasm/         wasm-bindgen → assets/vendor/dali_core.js + dali_core_bg.wasm
```

### Vì sao đáng làm trước

Hiện công thức thuế nằm trong `assets/db.js` chạy ở trình duyệt, không có gì bảo đảm khớp với bất cứ chỗ nào khác, và **không có một dòng kiểm thử nào**. Sau GĐ 2 thì cả trình duyệt lẫn server dùng chung một bộ công thức đã có test — hết cảnh số trên sổ khác số trên tờ khai.

Thêm nữa, kiểu `Tien(i64)` xoá hẳn nhóm lỗi làm tròn lẻ 1–23 đồng khi chia tổng cho từng dòng hàng: phép chia tiền phải khai báo rõ phần dư đi đâu, nếu không thì không biên dịch được.

### Cách chứng minh không sai lệch

Không tin suông. Trước khi thay, chạy **đối chiếu vàng**: lấy dữ liệu thật của cả ba sổ, cho hàm JS cũ tính ra toàn bộ kết quả (thuế từng quý, giá vốn từng sản phẩm, công nợ từng đối tác), lưu thành tệp chuẩn, rồi bắt bản Rust tính lại và khớp **đến từng đồng**. Lệch một đồng là dừng.

### Thứ tự làm

1. `money.rs` + đối chiếu vàng cho công nợ và số dư quỹ (đơn giản nhất, kiểm nhanh)
2. `tax.rs` — có giá trị ngay vì đang vào mùa kê khai quý
3. `costing.rs`, `payroll.rs`
4. Đóng gói WASM, cho `db.js` gọi sang, giữ hàm JS cũ làm đối chứng thêm một thời gian

## 4. Thời gian và rủi ro

| Việc | Ước lượng |
|---|---|
| GĐ 0 bước A + B (bảng + gửi thay đổi) | 2–3 ngày |
| GĐ 0 bước C (ghi song song, đối chiếu, đổi chiều đọc) | 2 tuần chạy nền |
| GĐ 2 lõi Rust + WASM + đối chiếu vàng | 1–2 tuần |

Rủi ro lớn nhất không phải code mà là **làm giữa lúc vẫn phải ghi sổ hằng ngày**. Vì vậy mọi bước đều thiết kế để ghi song song và quay lui được, và không có bước nào bắt dừng dùng phần mềm.

Rủi ro thứ hai: máy chủ Hostinger nhiều khả năng 1–2 nhân, biên dịch Rust ở đó sẽ chậm hoặc hết RAM. Cần kiểm tra cấu hình VPS trước khi tới phần build; giải pháp dự phòng là build bằng GitHub Actions rồi chỉ đẩy tệp nhị phân.

## 5. Cần chốt trước khi bắt đầu

1. Duyệt bảng `records` theo thiết kế trên, hay muốn tách thẳng thành bảng cột cứng cho hoá đơn bán ngay từ đầu?
2. Cho đăng nhập một lần để đo chính xác kích thước ba sổ và dung lượng bảng lịch sử.
3. Cấu hình VPS (số nhân, RAM) để quyết định build ở đâu.
