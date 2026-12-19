<?php
/* ============================================================
   records.php — Tầng lưu trữ THEO TỪNG BẢN GHI (GĐ 0 bước A)

   Vì sao có file này: toàn bộ sổ đang nằm trong một ô LONGTEXT của app_data.
   Mỗi lần lưu phải ghi đè cả sổ và so version của cả sổ, nên hai người sửa
   hai chứng từ chẳng liên quan gì vẫn báo xung đột 409, app tự tải lại và
   nuốt mất phần vừa nhập. Bảng `records` tách mỗi chứng từ thành một dòng
   riêng, có `rev` riêng, để chuyện đó không xảy ra nữa.

   Giai đoạn hiện tại là GHI SONG SONG: app_data vẫn là bản gốc, bảng records
   được đồng bộ theo sau. Mọi hàm ở đây phải coi như "không được phép làm hỏng
   lần lưu thật" — phía gọi luôn bọc try/catch và nuốt lỗi.
   ============================================================ */

/* Những mục KHÔNG phải mảng bản ghi (không có id) — lưu nguyên khối một dòng. */
const PW_REC_SINGLETON_ID = '__all__';

/* ---------- CÔNG TẮC AN TOÀN ----------
   Máy phát triển tự push và VPS tự `git pull` 2 phút một lần vào cả ba bản
   cài, nên mã mới có thể lên sổ thật trước khi kịp duyệt. Vì vậy tầng records
   MẶC ĐỊNH TẮT: nó chỉ chạy khi trên máy chủ có tệp cờ api/records.on.
   Tệp cờ nằm ngoài repo (.gitignore) nên không một lần deploy nào bật được nó
   — phải cố ý bật từng bản cài một.

   Bật:  touch /var/www/ketoan/api/records.on
   Tắt:  rm   /var/www/ketoan/api/records.on          */
function pw_records_enabled(): bool {
  static $on = null;
  if ($on === null) $on = file_exists(__DIR__ . '/records.on');
  return $on;
}

function pw_ensure_records_tables(PDO $pdo): void {
  // CREATE TABLE auto-commit -> gọi NGOÀI transaction.
  $pdo->exec("CREATE TABLE IF NOT EXISTS records (
    ws         INT          NOT NULL,
    coll       VARCHAR(40)  NOT NULL,
    id         VARCHAR(64)  NOT NULL,
    data       LONGTEXT     NOT NULL,
    rev        INT          NOT NULL DEFAULT 1,
    r_date     VARCHAR(10)  DEFAULT NULL,
    r_code     VARCHAR(64)  DEFAULT NULL,
    updated_at TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    updated_by VARCHAR(50)  DEFAULT '',
    deleted_at TIMESTAMP    NULL DEFAULT NULL,
    PRIMARY KEY (ws, coll, id),
    KEY idx_ws_coll_date (ws, coll, r_date),
    KEY idx_ws_coll_code (ws, coll, r_code),
    KEY idx_ws_updated   (ws, updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

  // Lịch sử THEO TỪNG BẢN GHI — thay cho việc chép nguyên cả sổ mỗi lần lưu.
  $pdo->exec("CREATE TABLE IF NOT EXISTS record_history (
    id         BIGINT AUTO_INCREMENT PRIMARY KEY,
    ws         INT          NOT NULL,
    coll       VARCHAR(40)  NOT NULL,
    rec_id     VARCHAR(64)  NOT NULL,
    rev        INT          NOT NULL,
    data       LONGTEXT,
    op         VARCHAR(10)  NOT NULL DEFAULT 'upsert',
    updated_by VARCHAR(50)  DEFAULT '',
    saved_at   TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
    KEY idx_rec (ws, coll, rec_id, rev),
    KEY idx_saved (ws, saved_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

  // Nhật ký đồng bộ: để biết lần ghi song song nào hỏng mà không chặn lần lưu thật.
  $pdo->exec("CREATE TABLE IF NOT EXISTS records_sync_log (
    id        BIGINT AUTO_INCREMENT PRIMARY KEY,
    ws        INT NOT NULL,
    version   INT DEFAULT NULL,
    upserts   INT NOT NULL DEFAULT 0,
    deletes   INT NOT NULL DEFAULT 0,
    ok        TINYINT NOT NULL DEFAULT 1,
    err       TEXT,
    ms        INT DEFAULT NULL,
    at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_ws_at (ws, at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
}

/* Chuẩn hoá một mục lớn thành danh sách [id => bản ghi].
   Trả null nếu mục này không phải mảng bản ghi có id (vd meta, hoặc mảng rỗng
   các giá trị nguyên thuỷ) -> phía gọi sẽ lưu nguyên khối một dòng. */
function pw_rec_index($value): ?array {
  if (!is_array($value)) return null;
  if ($value === []) return [];                      // mảng rỗng vẫn là mảng bản ghi
  if (array_keys($value) !== range(0, count($value) - 1)) return null;  // object, không phải list
  $out = [];
  foreach ($value as $row) {
    if (!is_array($row) || !isset($row['id']) || !is_string($row['id']) || $row['id'] === '') return null;
    $out[$row['id']] = $row;
  }
  return $out;
}

function pw_rec_json($v): string {
  return json_encode($v, JSON_UNESCAPED_UNICODE);
}

/* So sổ cũ với sổ mới, trả DANH SÁCH THAO TÁC cần ghi.
   Hàm thuần (không đụng CSDL) nên kiểm thử được, và đây cũng chính là dạng
   dữ liệu mà client sẽ gửi lên ở bước B thay vì gửi cả sổ.
   $old = null nghĩa là nạp lần đầu -> mọi bản ghi đều phải ghi.

   Mỗi thao tác: ['op'=>'upsert'|'delete', 'coll'=>…, 'id'=>…, 'row'=>…] */
function pw_records_diff_ops($old, $new): array {
  if (!is_array($new)) return [];
  if (!is_array($old)) $old = [];
  $ops = [];
  $keys = array_unique(array_merge(array_keys($old), array_keys($new)));
  foreach ($keys as $coll) {
    if (!is_string($coll) || $coll === '' || strlen($coll) > 40) continue;
    $oVal = $old[$coll] ?? null;
    $nVal = $new[$coll] ?? null;
    $oIdx = pw_rec_index($oVal);
    $nIdx = pw_rec_index($nVal);

    // Mục không phải danh sách bản ghi (meta…) -> lưu nguyên khối một dòng.
    if ($nIdx === null) {
      if ($nVal === null) continue;                                   // mục bị bỏ hẳn: giữ nguyên, không xoá
      if ($oVal !== null && pw_rec_json($oVal) === pw_rec_json($nVal)) continue;
      $ops[] = ['op' => 'upsert', 'coll' => $coll, 'id' => PW_REC_SINGLETON_ID, 'row' => $nVal];
      continue;
    }
    if ($oIdx === null) $oIdx = [];

    foreach ($nIdx as $id => $row) {
      if (strlen($id) > 64) continue;                                 // id lạ -> bỏ, không làm hỏng lần lưu
      $before = $oIdx[$id] ?? null;
      if ($before !== null && pw_rec_json($before) === pw_rec_json($row)) continue;
      $ops[] = ['op' => 'upsert', 'coll' => $coll, 'id' => $id, 'row' => $row];
    }
    foreach ($oIdx as $id => $row) {
      if (isset($nIdx[$id])) continue;
      $ops[] = ['op' => 'delete', 'coll' => $coll, 'id' => $id, 'row' => null];
    }
  }
  return $ops;
}

/* Đồng bộ bảng records theo CHÊNH LỆCH giữa sổ cũ và sổ mới.
   Chỉ đụng tới bản ghi thực sự đổi, nên lần lưu thường chỉ vài dòng. */
function pw_records_sync_blob(PDO $pdo, int $ws, $old, $new, string $by): array {
  $ops = pw_records_diff_ops($old, $new);
  if (!$ops) return ['upserts' => 0, 'deletes' => 0];

  $upQ = $pdo->prepare(
    "INSERT INTO records (ws, coll, id, data, rev, r_date, r_code, updated_by, deleted_at)
     VALUES (?,?,?,?,1,?,?,?,NULL)
     ON DUPLICATE KEY UPDATE data = VALUES(data), rev = rev + 1, r_date = VALUES(r_date),
                             r_code = VALUES(r_code), updated_by = VALUES(updated_by), deleted_at = NULL");
  $delQ = $pdo->prepare(
    "UPDATE records SET deleted_at = CURRENT_TIMESTAMP, rev = rev + 1, updated_by = ?
     WHERE ws = ? AND coll = ? AND id = ? AND deleted_at IS NULL");
  $hisQ = $pdo->prepare(
    "INSERT INTO record_history (ws, coll, rec_id, rev, data, op, updated_by)
     SELECT ws, coll, id, rev, data, ?, ? FROM records WHERE ws = ? AND coll = ? AND id = ?");

  $ups = 0; $dels = 0;
  foreach ($ops as $o) {
    // Lưu bản TRƯỚC khi ghi đè vào lịch sử (không có dòng cũ thì câu này không chèn gì).
    $hisQ->execute([$o['op'], $by, $ws, $o['coll'], $o['id']]);
    if ($o['op'] === 'delete') {
      $delQ->execute([$by, $ws, $o['coll'], $o['id']]);
      $dels++;
      continue;
    }
    $row = $o['row'];
    $upQ->execute([
      $ws, $o['coll'], $o['id'], pw_rec_json($row),
      (is_array($row) && isset($row['date']) && is_string($row['date'])) ? substr($row['date'], 0, 10) : null,
      (is_array($row) && isset($row['code']) && is_string($row['code'])) ? substr($row['code'], 0, 64) : null,
      $by,
    ]);
    $ups++;
  }
  return ['upserts' => $ups, 'deletes' => $dels];
}

/* Dựng lại khối JSON y như app_data từ bảng records — dùng để ĐỐI CHIẾU,
   và sau này là đường đọc chính khi đã tin tưởng. */
function pw_records_build(PDO $pdo, int $ws): array {
  $st = $pdo->prepare("SELECT coll, id, data FROM records
                       WHERE ws = ? AND deleted_at IS NULL
                       ORDER BY coll, updated_at, id");
  $st->execute([$ws]);
  $out = [];
  foreach ($st as $r) {
    $v = json_decode($r['data'], true);
    if ($r['id'] === PW_REC_SINGLETON_ID) { $out[$r['coll']] = $v; continue; }
    if (!isset($out[$r['coll']]) || !is_array($out[$r['coll']])) $out[$r['coll']] = [];
    $out[$r['coll']][] = $v;
  }
  return $out;
}

/* Đếm bản ghi theo từng mục — đối chiếu nhanh với sổ gốc mà không phải dựng lại cả khối. */
function pw_records_counts(PDO $pdo, int $ws): array {
  $st = $pdo->prepare("SELECT coll, COUNT(*) n FROM records
                       WHERE ws = ? AND deleted_at IS NULL AND id <> ?
                       GROUP BY coll ORDER BY coll");
  $st->execute([$ws, PW_REC_SINGLETON_ID]);
  $out = [];
  foreach ($st as $r) $out[$r['coll']] = (int)$r['n'];
  return $out;
}

/* So sổ gốc với bảng records, trả danh sách lệch ([] = khớp hoàn toàn).
   So theo TỪNG BẢN GHI chứ không so cả khối, vì thứ tự phần tử trong mảng
   không được bảo đảm và không ảnh hưởng gì tới số liệu. */
function pw_records_diff(PDO $pdo, int $ws, $blob): array {
  if (!is_array($blob)) return ['sổ gốc rỗng hoặc không hợp lệ'];
  $built = pw_records_build($pdo, $ws);
  $lech = [];
  $keys = array_unique(array_merge(array_keys($blob), array_keys($built)));
  foreach ($keys as $coll) {
    $a = $blob[$coll] ?? null;
    $b = $built[$coll] ?? null;
    // Mục rỗng không sinh dòng nào trong bảng records, nên lúc dựng lại thì
    // thiếu hẳn khoá. Không phải lệch dữ liệu: PW._normalize() ở client tự tạo
    // lại mọi mục thiếu thành []. Coi "không có khoá" ≡ "mảng rỗng".
    if (($a === null || $a === []) && ($b === null || $b === [])) continue;

    $ai = pw_rec_index($a);
    $bi = pw_rec_index($b);
    if ($ai === null || $bi === null) {
      if (pw_rec_json($a) !== pw_rec_json($b)) $lech[] = "$coll: khối đơn khác nhau";
      continue;
    }
    if (count($ai) !== count($bi)) { $lech[] = "$coll: gốc " . count($ai) . " ≠ records " . count($bi); continue; }
    $khac = 0; $thieu = 0;
    foreach ($ai as $id => $row) {
      if (!isset($bi[$id])) { $thieu++; continue; }
      if (pw_rec_json($row) !== pw_rec_json($bi[$id])) $khac++;
    }
    if ($thieu) $lech[] = "$coll: thiếu $thieu bản ghi";
    if ($khac)  $lech[] = "$coll: $khac bản ghi khác nội dung";
  }
  return $lech;
}

/* Ghi song song, chạy SAU khi lần lưu thật đã commit.
   Quy tắc sống còn: hỏng ở đây KHÔNG được ảnh hưởng tới dữ liệu thật — nuốt lỗi,
   ghi vào records_sync_log để còn biết mà sửa. */
function pw_records_mirror(PDO $pdo, int $ws, $old, $new, string $by, ?int $version): void {
  if (!pw_records_enabled()) return;          // chưa bật trên máy chủ này -> không làm gì cả
  $t0 = microtime(true);
  try {
    pw_ensure_records_tables($pdo);
    $pdo->beginTransaction();
    $r = pw_records_sync_blob($pdo, $ws, $old, $new, $by);
    $pdo->commit();
    $pdo->prepare("INSERT INTO records_sync_log (ws, version, upserts, deletes, ok, ms) VALUES (?,?,?,?,1,?)")
        ->execute([$ws, $version, $r['upserts'], $r['deletes'], (int)round((microtime(true) - $t0) * 1000)]);
  } catch (Throwable $e) {
    if ($pdo->inTransaction()) { try { $pdo->rollBack(); } catch (Throwable $e2) {} }
    try {
      $pdo->prepare("INSERT INTO records_sync_log (ws, version, ok, err, ms) VALUES (?,?,0,?,?)")
          ->execute([$ws, $version, substr($e->getMessage(), 0, 2000), (int)round((microtime(true) - $t0) * 1000)]);
    } catch (Throwable $e3) { /* hết cách thì thôi, tuyệt đối không ném lên trên */ }
  }
}
