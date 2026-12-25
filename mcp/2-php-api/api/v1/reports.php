<?php
/**
 * /api/v1/reports.php  - báo cáo tổng hợp
 * GET /api/v1/reports/summary?from=&to=  → P&L tóm tắt
 * GET /api/v1/reports/by-month?year=2026 → chi/thu theo tháng
 * GET /api/v1/reports/by-category?type=expense → phân tích danh mục
 */
require_once __DIR__ . '/../helpers.php';
require_once __DIR__ . '/so_tinh.php';   // quy tắc tính công nợ, doanh thu, thuế, tồn kho
set_cors();

$method = $_SERVER['REQUEST_METHOD'];
$path_info = trim($_SERVER['PATH_INFO'] ?? '', '/');

try {
    if ($method === 'GET') {
        $token = require_token('reports:read');
        switch ($path_info) {
            case 'summary': report_summary(); break;
            case 'by-month': report_by_month(); break;
            case 'by-category': report_by_category(); break;
            case 'cash-position': report_cash_position(); break;
            /* ----- Đọc SỔ THẬT (app_data) — khác hẳn các báo cáo ở trên, vốn đọc
               bảng accounting_entries của sổ MCP đơn giản. Xem so_doc_blob(). ----- */
            case 'so-tong-quan':    so_tong_quan(); break;
            case 'so-hoa-don':      so_hoa_don(); break;
            case 'so-chung-tu':     so_chung_tu(); break;
            case 'so-thieu-so-thue': so_thieu_so_thue(); break;
            case 'so-tra-cuu':      so_tra_cuu(); break;
            case 'so-cong-no':      so_cong_no(); break;
            case 'so-doanh-thu':    so_doanh_thu(); break;
            case 'so-thue':         so_thue(); break;
            case 'so-ton-kho':      so_ton_kho(); break;
            case 'so-ky-gui':       so_ky_gui(); break;
            default: json_error('Report not found. Use: summary | by-month | by-category | cash-position'
                . ' | so-tong-quan | so-hoa-don | so-chung-tu | so-thieu-so-thue | so-tra-cuu'
                . ' | so-cong-no | so-doanh-thu | so-thue | so-ton-kho | so-ky-gui', 404);
        }
    } elseif ($method === 'POST') {
        // Ghi thiết lập (số dư đầu kỳ) — cần quyền ghi
        $token = require_token('entries:write');
        if ($path_info === 'cash-opening') set_cash_opening();
        else json_error('Unknown report action. Use POST cash-opening', 404);
    } else {
        json_error('Method not allowed', 405);
    }
} catch (Throwable $e) {
    json_error('Server error: ' . $e->getMessage(), 500);
}

function report_summary(): void {
    $from = !empty($_GET['from']) ? validate_date($_GET['from']) : date('Y-01-01');
    $to   = !empty($_GET['to'])   ? validate_date($_GET['to'])   : date('Y-m-d');

    $stmt = db()->prepare("SELECT entry_type, COALESCE(SUM(amount),0) AS total, COUNT(*) AS count
        FROM accounting_entries
        WHERE entry_date BETWEEN ? AND ?
        GROUP BY entry_type");
    $stmt->execute([$from, $to]);
    $by_type = [];
    foreach ($stmt->fetchAll() as $r) {
        $by_type[$r['entry_type']] = ['total' => (float)$r['total'], 'count' => (int)$r['count']];
    }
    $income = $by_type['income']['total'] ?? 0;
    $expense = $by_type['expense']['total'] ?? 0;
    json_response([
        'ok' => true,
        'period' => ['from' => $from, 'to' => $to],
        'income' => $income,
        'expense' => $expense,
        'net_profit' => $income - $expense,
        'by_type' => $by_type,
    ]);
}

function report_by_month(): void {
    $year = (int)($_GET['year'] ?? date('Y'));
    $stmt = db()->prepare("SELECT
        MONTH(entry_date) AS month,
        entry_type,
        COALESCE(SUM(amount),0) AS total
        FROM accounting_entries
        WHERE YEAR(entry_date) = ?
        AND entry_type IN ('income','expense')
        GROUP BY MONTH(entry_date), entry_type
        ORDER BY month ASC");
    $stmt->execute([$year]);
    $months = [];
    for ($m = 1; $m <= 12; $m++) {
        $months[$m] = ['month' => $m, 'income' => 0, 'expense' => 0, 'net' => 0];
    }
    foreach ($stmt->fetchAll() as $r) {
        $months[(int)$r['month']][$r['entry_type']] = (float)$r['total'];
    }
    foreach ($months as &$m) {
        $m['net'] = $m['income'] - $m['expense'];
    }
    json_response(['ok' => true, 'year' => $year, 'months' => array_values($months)]);
}

// Tình hình tiền: số dư đầu kỳ (app_settings) + dòng tiền vào/ra theo hình thức thanh toán
function report_cash_position(): void {
    $opening_cash = (float)(get_setting('opening_cash') ?? 0);
    $opening_bank = (float)(get_setting('opening_bank') ?? 0);
    $as_of = get_setting('opening_as_of'); // YYYY-MM-DD hoặc null

    $sql = "SELECT entry_type, COALESCE(payment_method, 'unclassified') AS pm,
                   COALESCE(SUM(amount), 0) AS total
            FROM accounting_entries
            WHERE entry_type IN ('income','expense')";
    $params = [];
    if ($as_of) { $sql .= " AND entry_date >= ?"; $params[] = $as_of; }
    $sql .= " GROUP BY entry_type, pm";
    $stmt = db()->prepare($sql);
    $stmt->execute($params);

    $f = [];
    foreach (['cash','bank','ewallet','other','unclassified'] as $k) $f[$k] = ['income' => 0.0, 'expense' => 0.0];
    foreach ($stmt->fetchAll() as $r) {
        $pm = $r['pm'];
        if (!isset($f[$pm])) $pm = 'other';
        $f[$pm][$r['entry_type']] = (float)$r['total'];
    }

    $cash    = $opening_cash + $f['cash']['income']    - $f['cash']['expense'];
    $bank    = $opening_bank + $f['bank']['income']    - $f['bank']['expense'];
    $ewallet =                 $f['ewallet']['income'] - $f['ewallet']['expense'];
    $other   =                 $f['other']['income']   - $f['other']['expense'];

    json_response([
        'ok' => true,
        'opening' => ['cash' => $opening_cash, 'bank' => $opening_bank, 'as_of' => $as_of],
        'flows' => $f,
        'balances' => [
            'cash' => $cash, 'bank' => $bank, 'ewallet' => $ewallet, 'other' => $other,
            'total' => $cash + $bank + $ewallet + $other,
        ],
        'unclassified' => $f['unclassified'],
    ]);
}

// Đặt số dư đầu kỳ tiền mặt / ngân hàng (và mốc ngày bắt đầu cộng dồn dòng tiền)
function set_cash_opening(): void {
    $data = read_json_body();
    if (array_key_exists('cash', $data)) set_setting('opening_cash', (string)validate_amount($data['cash']));
    if (array_key_exists('bank', $data)) set_setting('opening_bank', (string)validate_amount($data['bank']));
    if (!empty($data['as_of'])) set_setting('opening_as_of', validate_date($data['as_of']));
    json_response(['ok' => true, 'message' => 'Opening balances saved', 'opening' => [
        'cash' => (float)(get_setting('opening_cash') ?? 0),
        'bank' => (float)(get_setting('opening_bank') ?? 0),
        'as_of' => get_setting('opening_as_of'),
    ]]);
}

function report_by_category(): void {
    $type = $_GET['type'] ?? 'expense';
    $from = !empty($_GET['from']) ? validate_date($_GET['from']) : date('Y-01-01');
    $to   = !empty($_GET['to'])   ? validate_date($_GET['to'])   : date('Y-m-d');

    $stmt = db()->prepare("SELECT
        COALESCE(category, '(chưa phân loại)') AS category,
        COALESCE(SUM(amount),0) AS total,
        COUNT(*) AS count
        FROM accounting_entries
        WHERE entry_type = ? AND entry_date BETWEEN ? AND ?
        GROUP BY category
        ORDER BY total DESC");
    $stmt->execute([$type, $from, $to]);
    $rows = $stmt->fetchAll();
    $grand_total = 0;
    foreach ($rows as $r) $grand_total += (float)$r['total'];
    foreach ($rows as &$r) {
        $r['total'] = (float)$r['total'];
        $r['count'] = (int)$r['count'];
        $r['percentage'] = $grand_total > 0 ? round($r['total'] / $grand_total * 100, 2) : 0;
    }
    json_response([
        'ok' => true,
        'type' => $type,
        'period' => ['from' => $from, 'to' => $to],
        'grand_total' => $grand_total,
        'categories' => $rows,
    ]);
}

/* ============================================================
   ĐỌC SỔ THẬT (bảng app_data) — thêm 12/2026

   Vì sao cần: các báo cáo phía trên đọc `accounting_entries`, là bộ sổ thu chi
   đơn giản chạy song song. Sổ mà xưởng dùng hằng ngày (hóa đơn bán có dòng
   hàng, taxNo, công nợ, ký gửi) nằm trong app_data dưới dạng một khối JSON.
   Nhóm hàm này cho Claude đọc thẳng sổ thật, hết cảnh phải lái trình duyệt và
   bắt chủ đăng nhập mỗi lần.

   CHỈ ĐỌC. Phần ghi đợi tầng `records` (GĐ 0) xong mới mở, vì ghi theo kiểu
   cả khối JSON sẽ tranh chấp với trình duyệt đang mở và gây lỗi 409 mất dữ liệu.

   Công nợ, doanh thu, thuế, tồn kho, ký gửi có quy tắc riêng (trước/sau VAT,
   hàng trả lại, giảm giá, combo). Bản gốc nằm ở assets/db.js, bản PHP nằm ở
   so_tinh.php, và mcp/6-test/test_so_tinh.js giữ cho hai bên ra cùng một số.
   ĐỪNG tính tay những con số đó trong file này; gọi SoTinh.
   ============================================================ */

/* Workspace đang hỏi (1 = sổ gốc). Giới hạn cho an toàn. */
function so_ws(): int {
    $ws = (int)($_GET['ws'] ?? 1);
    return ($ws < 1 || $ws > 9999) ? 1 : $ws;
}

/* Đọc và giải mã khối JSON của một cơ sở. */
function so_doc_blob(int $ws): array {
    $st = db()->prepare('SELECT data, version, updated_at, updated_by FROM app_data WHERE id = ?');
    $st->execute([$ws]);
    $row = $st->fetch();
    if (!$row || $row['data'] === null) json_error("Cơ sở #$ws chưa có dữ liệu", 404);
    $d = json_decode($row['data'], true);
    if (!is_array($d)) json_error('Dữ liệu sổ hỏng, không giải mã được', 500);
    return ['data' => $d, 'version' => (int)$row['version'], 'bytes' => strlen($row['data']),
            'updated_at' => $row['updated_at'], 'updated_by' => $row['updated_by']];
}

/* Tra tên theo id trong một danh mục. */
function so_ten(array $d, string $coll, $id): ?string {
    if (!$id || empty($d[$coll])) return null;
    foreach ($d[$coll] as $r) if (($r['id'] ?? null) === $id) return $r['name'] ?? null;
    return null;
}

/* Tổng trước thuế của một hóa đơn bán, ĐÃ trừ giảm giá trên hóa đơn — đúng số
   màn hình đang hiện (PW.invoiceTotal). */
function so_tong_dong(array $o): int {
    $t = -so_so($o['discount'] ?? 0);
    foreach (($o['items'] ?? []) as $i) $t += so_so($i['qty'] ?? 0) * so_so($i['price'] ?? 0);
    return (int)round($t);
}

/* Số hóa đơn thuế dạng 1C26TSK-431 (dữ liệu cũ có nơi dùng dấu /). */
function so_tach_so_thue(?string $taxNo): ?int {
    if (!$taxNo) return null;
    return preg_match('~(\d+)\s*$~', str_replace('/', '-', $taxNo), $m) ? (int)$m[1] : null;
}

function so_tong_quan(): void {
    $ws = so_ws();
    $b = so_doc_blob($ws);
    $counts = [];
    foreach ($b['data'] as $k => $v) $counts[$k] = is_array($v) ? count($v) : 1;
    arsort($counts);
    json_response(['ok' => true, 'ws' => $ws, 'version' => $b['version'],
        'kich_thuoc_byte' => $b['bytes'], 'sua_luc' => $b['updated_at'], 'sua_boi' => $b['updated_by'],
        'so_luong' => $counts]);
}

function so_hoa_don(): void {
    $ws = so_ws();
    $b = so_doc_blob($ws);
    $d = $b['data'];
    $tu   = !empty($_GET['tu'])  ? validate_date($_GET['tu'])  : null;
    $den  = !empty($_GET['den']) ? validate_date($_GET['den']) : null;
    $khach = so_kd($_GET['khach'] ?? '');
    $soThue = trim((string)($_GET['so_thue'] ?? ''));
    $limit = max(1, min(500, (int)($_GET['limit'] ?? 200)));

    $out = [];
    foreach (($d['salesInvoices'] ?? []) as $o) {
        $ngay = $o['date'] ?? '';
        if ($tu && $ngay < $tu) continue;
        if ($den && $ngay > $den) continue;
        if ($soThue !== '' && strpos((string)($o['taxNo'] ?? ''), $soThue) === false) continue;
        $ten = so_ten($d, 'customers', $o['customerId'] ?? null);
        if ($khach !== '' && strpos(so_kd($ten), $khach) === false) continue;
        $out[] = ['ma' => $o['code'] ?? null, 'ngay' => $ngay, 'so_thue' => $o['taxNo'] ?? null,
            'khach' => $ten, 'so_dong' => count($o['items'] ?? []),
            'truoc_thue' => so_tong_dong($o), 'thue_suat' => $o['vatRate'] ?? null,
            'da_tra' => $o['paid'] ?? 0];
    }
    usort($out, fn($x, $y) => strcmp($x['ngay'], $y['ngay']));
    $tong = array_sum(array_column($out, 'truoc_thue'));
    json_response(['ok' => true, 'ws' => $ws, 'tim_thay' => count($out),
        'tong_truoc_thue' => $tong, 'hoa_don' => array_slice($out, -$limit)]);
}

/* Một chứng từ đầy đủ kèm tên hàng — để kiểm tra từng dòng. */
function so_chung_tu(): void {
    $ws = so_ws();
    $b = so_doc_blob($ws);
    $d = $b['data'];
    $ma = trim((string)($_GET['ma'] ?? ''));
    $soThue = trim((string)($_GET['so_thue'] ?? ''));
    if ($ma === '' && $soThue === '') json_error('Cần tham số ma= hoặc so_thue=', 400);

    foreach (($d['salesInvoices'] ?? []) as $o) {
        $khop = ($ma !== '' && ($o['code'] ?? '') === $ma)
             || ($soThue !== '' && str_replace('/', '-', (string)($o['taxNo'] ?? '')) === str_replace('/', '-', $soThue));
        if (!$khop) continue;
        $dong = [];
        foreach (($o['items'] ?? []) as $i) {
            $dong[] = ['hang' => so_ten($d, 'products', $i['productId'] ?? null),
                'sl' => $i['qty'] ?? 0, 'don_gia' => $i['price'] ?? 0,
                'thanh_tien' => (int)round((float)($i['qty'] ?? 0) * (float)($i['price'] ?? 0))];
        }
        json_response(['ok' => true, 'ws' => $ws, 'ma' => $o['code'] ?? null, 'ngay' => $o['date'] ?? null,
            'so_thue' => $o['taxNo'] ?? null, 'khach' => so_ten($d, 'customers', $o['customerId'] ?? null),
            'thue_suat' => $o['vatRate'] ?? null, 'ghi_chu' => $o['note'] ?? null,
            'giam_gia' => so_gon(so_so($o['discount'] ?? 0)),
            'truoc_thue' => so_tong_dong($o), 'dong' => $dong]);
    }
    json_error('Không tìm thấy chứng từ', 404);
}

/* Những số hóa đơn thuế còn khuyết trong sổ — việc hay làm nhất mỗi đợt nhập. */
function so_thieu_so_thue(): void {
    $ws = so_ws();
    $d = so_doc_blob($ws)['data'];
    $tu  = isset($_GET['tu'])  ? (int)$_GET['tu']  : 1;
    $den = isset($_GET['den']) ? (int)$_GET['den'] : 0;
    $co = [];
    foreach (($d['salesInvoices'] ?? []) as $o) {
        $n = so_tach_so_thue($o['taxNo'] ?? null);
        if ($n !== null) $co[$n] = true;
    }
    if (!$co) json_response(['ok' => true, 'ws' => $ws, 'cao_nhat' => null, 'thieu' => []]);
    $cao = max(array_keys($co));
    if ($den < 1) $den = $cao;
    $thieu = [];
    for ($i = $tu; $i <= $den; $i++) if (!isset($co[$i])) $thieu[] = $i;
    json_response(['ok' => true, 'ws' => $ws, 'cao_nhat' => $cao, 'da_co' => count($co),
        'khoang' => "$tu..$den", 'thieu' => $thieu]);
}

/* Tra danh mục khách hàng / hàng hóa (bỏ dấu, khớp một phần). */
function so_tra_cuu(): void {
    $ws = so_ws();
    $d = so_doc_blob($ws)['data'];
    $loai = $_GET['loai'] ?? 'hang';
    $q = so_kd($_GET['q'] ?? '');
    $limit = max(1, min(100, (int)($_GET['limit'] ?? 30)));
    $coll = $loai === 'khach' ? 'customers' : ($loai === 'ncc' ? 'suppliers' : 'products');
    $out = [];
    foreach (($d[$coll] ?? []) as $r) {
        $ten = so_kd($r['name'] ?? '');
        $ma  = so_kd($r['code'] ?? '');
        if ($q !== '' && strpos($ten, $q) === false && strpos($ma, $q) === false) continue;
        $item = ['id' => $r['id'] ?? null, 'ma' => $r['code'] ?? null, 'ten' => $r['name'] ?? null];
        if ($coll === 'products') { $item['dvt'] = $r['unit'] ?? null; $item['gia'] = $r['price'] ?? 0; $item['gia_von'] = $r['cost'] ?? 0; }
        else { $item['mst'] = $r['taxCode'] ?? null; }
        $out[] = $item;
        if (count($out) >= $limit) break;
    }
    json_response(['ok' => true, 'ws' => $ws, 'loai' => $loai, 'tim_thay' => count($out), 'ket_qua' => $out]);
}

/* ---------- Các báo cáo tính theo quy tắc của app (xem so_tinh.php) ---------- */

function so_ngay(string $ten): ?string {
    return !empty($_GET[$ten]) ? validate_date((string)$_GET[$ten]) : null;
}
function so_limit(int $macDinh, int $tran): int {
    return max(1, min($tran, (int)($_GET['limit'] ?? $macDinh)));
}

/* Công nợ phải thu (loai=thu) hoặc phải trả (loai=tra), GỒM thuế. */
function so_cong_no(): void {
    $ws = so_ws();
    $d = so_doc_blob($ws)['data'];
    $loai = ($_GET['loai'] ?? 'thu') === 'tra' ? 'tra' : 'thu';
    $t = new SoTinh($d);
    $r = $loai === 'tra' ? $t->congNoNcc() : $t->congNoKhach();
    $q = so_kd($_GET['ten'] ?? '');
    $ds = array_values(array_filter($r['dong'], function ($x) use ($q) {
        if ($q !== '') return strpos(so_kd($x['ten']), $q) !== false;
        return $x['con_no'] != 0 || $x['so_hd'] > 0;   // bỏ đối tác chưa phát sinh gì
    }));
    $limit = so_limit(50, 300);
    json_response(['ok' => true, 'ws' => $ws, 'loai' => $loai, 'tong' => $r['tong'],
        'so_phieu_tien' => count($d[$loai === 'tra' ? 'payments' : 'receipts'] ?? []),
        'chung_tu_khong_ro_doi_tac' => $r['chung_tu_khong_ro_doi_tac'],
        'tim_thay' => count($ds), 'dong' => array_slice($ds, 0, $limit)]);
}

/* Doanh thu thuần TRƯỚC thuế, chia theo tháng / quý / khách / nhóm hàng. */
function so_doanh_thu(): void {
    $ws = so_ws();
    $theo = $_GET['theo'] ?? 'thang';
    if (!in_array($theo, ['thang', 'quy', 'khach', 'nhom'], true)) json_error('theo= phải là thang | quy | khach | nhom', 400);
    $tu = so_ngay('tu'); $den = so_ngay('den');
    $r = (new SoTinh(so_doc_blob($ws)['data']))->doanhThu($tu, $den, $theo);
    $limit = so_limit(60, 300);
    json_response(['ok' => true, 'ws' => $ws, 'theo' => $theo, 'tu' => $tu, 'den' => $den,
        'so_hoa_don' => $r['so_hoa_don'], 'tong' => $r['tong'],
        'so_dong' => count($r['dong']), 'dong' => array_slice($r['dong'], 0, $limit)]);
}

/* Chỉ tiêu tờ khai 01/GTGT của một kỳ. */
function so_thue(): void {
    $ws = so_ws();
    $kieu = ($_GET['kieu'] ?? 'quy') === 'thang' ? 'thang' : 'quy';
    $ky = (int)($_GET['ky'] ?? 0); $nam = (int)($_GET['nam'] ?? 0);
    if ($ky < 1 || $ky > ($kieu === 'thang' ? 12 : 4)) json_error('ky= không hợp lệ', 400);
    if ($nam < 2000 || $nam > 2100) json_error('nam= không hợp lệ', 400);
    json_response(['ok' => true, 'ws' => $ws] + (new SoTinh(so_doc_blob($ws)['data']))->toKhai($kieu, $ky, $nam));
}

/* Tồn kho theo sổ. am=1: chỉ mã đang âm. */
function so_ton_kho(): void {
    $ws = so_ws();
    $d = so_doc_blob($ws)['data'];
    $den = so_ngay('den');
    $q = so_kd($_GET['q'] ?? '');
    $chiAm = !empty($_GET['am']);
    $ton = (new SoTinh($d))->tonKho($den);
    $ds = []; $soAm = 0; $soMa = 0; $giaTri = 0.0; $thieuGia = 0;
    foreach (($d['products'] ?? []) as $p) {
        if (($p['kind'] ?? '') === 'dichvu') continue;
        $n = $ton[$p['id'] ?? ''] ?? 0.0;
        $soMa++;
        if ($n < 0) $soAm++;
        if (($p['kind'] ?? '') !== 'combo' && $n > 0) {
            if (so_so($p['cost'] ?? 0) > 0) $giaTri += $n * so_so($p['cost']); else $thieuGia++;
        }
        if ($chiAm && $n >= 0) continue;
        if ($q !== '' && strpos(so_kd($p['name'] ?? ''), $q) === false && strpos(so_kd($p['code'] ?? ''), $q) === false) continue;
        $ds[] = ['ma' => $p['code'] ?? null, 'ten' => $p['name'] ?? null, 'dvt' => $p['unit'] ?? null, 'ton' => so_gon($n)];
    }
    usort($ds, fn($a, $b) => $chiAm ? $a['ton'] <=> $b['ton'] : strnatcasecmp((string)$a['ma'], (string)$b['ma']));
    json_response(['ok' => true, 'ws' => $ws, 'den' => $den, 'so_ma' => $soMa, 'so_ma_am' => $soAm,
        'gia_tri_ton' => so_gon($giaTri), 'ma_con_hang_thieu_gia_von' => $thieuGia,
        'so_phieu_nhap' => count($d['purchases'] ?? []), 'so_lenh_san_xuat' => count($d['productionOrders'] ?? []),
        'tim_thay' => count($ds), 'dong' => array_slice($ds, 0, so_limit(50, 300))]);
}

/* Đối soát ký gửi. khach= nhiều tên cách nhau dấu phẩy, không cần dấu. */
function so_ky_gui(): void {
    $ws = so_ws();
    $ten = array_values(array_filter(array_map('so_kd', explode(',', (string)($_GET['khach'] ?? '')))));
    if (!$ten) $ten = ['adc', 'tan viet'];   // hai nhà sách đang ký gửi
    $r = (new SoTinh(so_doc_blob($ws)['data']))->kyGui(function (string $n) use ($ten) {
        $k = ' ' . preg_replace('/[^a-z0-9]+/', ' ', so_kd($n)) . ' ';   // khớp trọn từ: "adc" không dính tên khác
        foreach ($ten as $t) if (strpos($k, ' ' . $t . ' ') !== false) return true;
        return false;
    });
    $limit = so_limit(40, 300);
    foreach ($r as &$x) {
        $x['so_lo'] = count($x['lo']); $x['so_ma_hang'] = count($x['hang']);
        $x['lo'] = array_slice($x['lo'], -$limit); $x['hang'] = array_slice($x['hang'], 0, $limit);
    }
    unset($x);
    json_response(['ok' => true, 'ws' => $ws, 'tim' => $ten, 'khach' => $r]);
}
