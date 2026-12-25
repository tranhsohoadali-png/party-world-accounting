<?php
/* ============================================================
   so_tinh.php — Tính công nợ, doanh thu, thuế, tồn kho, ký gửi từ SỔ THẬT
   (khối JSON trong app_data). Hàm thuần: nhận mảng dữ liệu, trả mảng kết quả,
   không đụng CSDL hay HTTP, nên kiểm được bằng dòng lệnh.

   !!! ĐÂY LÀ BẢN CHÉP QUY TẮC CỦA assets/db.js !!!
   Màn hình của app tính bằng db.js; Claude đọc qua file này. Sửa quy tắc ở một
   bên mà quên bên kia là hai nơi ra hai số. Vì vậy MỌI lần sửa db.js phần công
   nợ / doanh thu / thuế / tồn kho, hoặc sửa file này, phải chạy:

       node mcp/6-test/test_so_tinh.js

   Bài kiểm đó nạp chính db.js, cho hai bên tính cùng dữ liệu rồi so từng đồng.
   ============================================================ */

/* Number(v || 0) của JS. */
function so_so($v): float {
    if (is_int($v) || is_float($v)) return (float)$v;
    if (is_string($v)) { $v = trim($v); return is_numeric($v) ? (float)$v : 0.0; }
    return $v === true ? 1.0 : 0.0;
}

/* Math.round của JS: phần lẻ .5 luôn làm tròn LÊN (-2.5 -> -2).
   round() của PHP làm tròn ra xa số 0 (-2.5 -> -3), dùng nó thì hóa đơn điều
   chỉnh giảm sẽ lệch 1 đồng so với màn hình. */
function so_tron(float $x): float { return floor($x + 0.5); }

/* Số nguyên thì trả int cho JSON gọn, còn lẻ thì giữ nguyên. */
function so_gon(float $x) { return $x == floor($x) && abs($x) < 9e15 ? (int)$x : round($x, 4); }

/* Bỏ dấu tiếng Việt để tìm kiếm.
   Hai điều dễ sai: (1) chữ "đ" KHÔNG tách được bằng Unicode NFD, phải thay tay;
   (2) extension intl có thể không có trên máy chủ — thiếu nó mà gọi thẳng
   \Normalizer là chết cả endpoint, nên có bảng thay thế dự phòng. */
function so_kd(?string $s): string {
    $s = mb_strtolower((string)$s, 'UTF-8');
    $s = str_replace(['đ', 'Đ'], 'd', $s);
    if (class_exists('Normalizer')) {
        $s = preg_replace('/\p{Mn}/u', '', \Normalizer::normalize($s, \Normalizer::FORM_D));
    } else {
        static $map = null;
        if ($map === null) {
            $map = [];
            $bo = [
                'a' => 'àáạảãâầấậẩẫăằắặẳẵ', 'e' => 'èéẹẻẽêềếệểễ', 'i' => 'ìíịỉĩ',
                'o' => 'òóọỏõôồốộổỗơờớợởỡ', 'u' => 'ùúụủũưừứựửữ', 'y' => 'ỳýỵỷỹ',
            ];
            foreach ($bo as $thay => $dau) {
                foreach (preg_split('//u', $dau, -1, PREG_SPLIT_NO_EMPTY) as $c) $map[$c] = $thay;
            }
        }
        $s = strtr($s, $map);
    }
    return trim(preg_replace('/\s+/', ' ', $s));
}

/* Nhóm hàng theo tên. Tên không nhận ra thì để riêng "khac", không đoán bừa. */
function so_nhom_hang(?string $ten): string {
    $t = so_kd($ten);
    if (strpos($t, 'bong bay') !== false) return 'bong bay';
    if (strpos($t, 'thoi kh') !== false || strpos($t, 'tkb') !== false) return 'tkb';
    if (strpos($t, 'tranh') !== false) return 'tranh';
    return 'khac';
}

class SoTinh {
    private array $d;
    private array $hd = [];   // hóa đơn bán theo id
    private array $pn = [];   // phiếu nhập theo id
    private array $sp = [];   // hàng hóa theo id
    private array $kh = [];
    private array $ncc = [];

    public function __construct(array $d) {
        $this->d = $d;
        // Trùng id thì lấy bản ĐẦU TIÊN, giống .find() bên db.js
        foreach (['hd' => 'salesInvoices', 'pn' => 'purchases', 'sp' => 'products',
                  'kh' => 'customers', 'ncc' => 'suppliers'] as $bien => $bang) {
            foreach ($this->bang($bang) as $r) {
                $id = $r['id'] ?? null;
                if ($id !== null && !isset($this->{$bien}[$id])) $this->{$bien}[$id] = $r;
            }
        }
    }

    private function bang(string $ten): array {
        $v = $this->d[$ten] ?? [];
        return is_array($v) ? $v : [];
    }
    private static function dong(array $o): array {
        $v = $o['items'] ?? [];
        return is_array($v) ? $v : [];
    }
    /* Trong khoảng ngày. Chứng từ không có ngày thì loại, trừ khi không lọc gì. */
    private static function trong($ngay, ?string $tu, ?string $den): bool {
        if (!$tu && !$den) return true;
        if (!is_string($ngay)) return false;
        return (!$tu || strcmp($ngay, $tu) >= 0) && (!$den || strcmp($ngay, $den) <= 0);
    }
    public function tenKhach($id): ?string { return $this->kh[$id ?? '']['name'] ?? null; }

    /* ---------- Tiền trên chứng từ ---------- */
    private static function cong(array $o, string $gia): float {
        $t = 0.0;
        foreach (self::dong($o) as $i) $t += so_so($i['qty'] ?? 0) * so_so($i[$gia] ?? 0);
        return $t;
    }
    private static function gomThue(float $goc, float $suat): float { return $goc + so_tron($goc * $suat / 100); }

    public function hdTong(array $si): float { return self::cong($si, 'price') - so_so($si['discount'] ?? 0); }
    public function hdGom(array $si): float { return self::gomThue($this->hdTong($si), so_so($si['vatRate'] ?? 0)); }
    private function pnGom(array $pu): float { return self::gomThue(self::cong($pu, 'cost'), so_so($pu['vatRate'] ?? 0)); }

    /* Hàng trả lại kế thừa thuế suất của hóa đơn gốc nếu có gắn. */
    private function traGom(array $sr): float {
        $goc = !empty($sr['invoiceId']) ? ($this->hd[$sr['invoiceId']] ?? null) : null;
        return self::gomThue(self::cong($sr, 'price'), so_so(($goc ?? $sr)['vatRate'] ?? 0));
    }
    private function traMuaGom(array $pr): float {
        $id = ($pr['purchaseId'] ?? null) ?: ($pr['invoiceId'] ?? null);
        $goc = $id ? ($this->pn[$id] ?? null) : null;
        return self::gomThue(self::cong($pr, 'cost'), so_so(($goc ?? $pr)['vatRate'] ?? 0));
    }
    private function giamGom(array $g): float {
        $goc = null;
        if (!empty($g['invoiceId'])) $goc = $this->hd[$g['invoiceId']] ?? $this->pn[$g['invoiceId']] ?? null;
        if (!$goc && !empty($g['purchaseId'])) $goc = $this->pn[$g['purchaseId']] ?? null;
        return self::gomThue(so_so($g['amount'] ?? 0), so_so(($goc ?? $g)['vatRate'] ?? 0));
    }

    /* ---------- CÔNG NỢ (PW.customerDebt / PW.supplierDebt) ----------
       Gồm thuế. Phiếu thu ĐÃ gắn hóa đơn không trừ lần nữa vì đã nằm trong
       `paid` của hóa đơn đó. */
    public function congNoKhach(): array {
        $r = [];
        foreach ($this->kh as $id => $c) {
            $r[$id] = ['id' => $id, 'ten' => $c['name'] ?? '?', 'dau_ky' => so_so($c['openingDebt'] ?? 0),
                'so_hd' => 0, 'hoa_don' => 0.0, 'da_tra' => 0.0, 'phieu_thu' => 0.0, 'tra_lai' => 0.0, 'giam_gia' => 0.0];
        }
        $moCoi = 0;
        foreach ($this->bang('salesInvoices') as $si) {
            $id = $si['customerId'] ?? '';
            if (!isset($r[$id])) { $moCoi++; continue; }
            $r[$id]['so_hd']++;
            $r[$id]['hoa_don'] += $this->hdGom($si);
            $r[$id]['da_tra'] += so_so($si['paid'] ?? 0);
        }
        foreach ($this->bang('receipts') as $p) {
            if (!empty($p['isCapital']) || !empty($p['isAsset']) || !empty($p['invoiceId'])) continue;
            $id = $p['customerId'] ?? '';
            if (isset($r[$id])) $r[$id]['phieu_thu'] += so_so($p['amount'] ?? 0);
        }
        foreach ($this->bang('salesReturns') as $sr) {
            $id = $sr['customerId'] ?? '';
            if (isset($r[$id])) $r[$id]['tra_lai'] += $this->traGom($sr);
        }
        foreach ($this->bang('salesDiscounts') as $g) {
            $id = $g['customerId'] ?? '';
            if (isset($r[$id])) $r[$id]['giam_gia'] += $this->giamGom($g);
        }
        return self::chotNo($r, $moCoi);
    }

    public function congNoNcc(): array {
        $r = [];
        foreach ($this->ncc as $id => $c) {
            $r[$id] = ['id' => $id, 'ten' => $c['name'] ?? '?', 'dau_ky' => so_so($c['openingDebt'] ?? 0),
                'so_hd' => 0, 'hoa_don' => 0.0, 'da_tra' => 0.0, 'phieu_thu' => 0.0, 'tra_lai' => 0.0, 'giam_gia' => 0.0];
        }
        $moCoi = 0;
        foreach ($this->bang('purchases') as $pu) {
            $id = $pu['supplierId'] ?? '';
            if (!isset($r[$id])) { $moCoi++; continue; }
            $r[$id]['so_hd']++;
            $r[$id]['hoa_don'] += $this->pnGom($pu);
            $r[$id]['da_tra'] += so_so($pu['paid'] ?? 0);
        }
        foreach ($this->bang('payments') as $p) {
            if (!empty($p['isCapital']) || !empty($p['isAsset'])) continue;
            $id = $p['supplierId'] ?? '';
            if (isset($r[$id])) $r[$id]['phieu_thu'] += so_so($p['amount'] ?? 0);
        }
        foreach ($this->bang('purchaseReturns') as $pr) {
            $id = $pr['supplierId'] ?? '';
            if (isset($r[$id])) $r[$id]['tra_lai'] += $this->traMuaGom($pr);
        }
        foreach ($this->bang('purchaseDiscounts') as $g) {
            $id = $g['supplierId'] ?? '';
            if (isset($r[$id])) $r[$id]['giam_gia'] += $this->giamGom($g);
        }
        return self::chotNo($r, $moCoi);
    }

    private static function chotNo(array $r, int $moCoi): array {
        $tong = 0.0;
        foreach ($r as &$x) {
            $x['con_no'] = $x['dau_ky'] + $x['hoa_don'] - $x['da_tra'] - $x['phieu_thu'] - $x['tra_lai'] - $x['giam_gia'];
            $tong += $x['con_no'];
            foreach (['dau_ky', 'hoa_don', 'da_tra', 'phieu_thu', 'tra_lai', 'giam_gia', 'con_no'] as $k) $x[$k] = so_gon($x[$k]);
        }
        unset($x);
        $r = array_values($r);
        usort($r, fn($a, $b) => $b['con_no'] <=> $a['con_no']);
        return ['tong' => so_gon($tong), 'dong' => $r, 'chung_tu_khong_ro_doi_tac' => $moCoi];
    }

    /* Còn phải thu của MỘT hóa đơn (PW.invoiceRemaining). */
    public function hdConLai(array $si): float {
        $con = $this->hdGom($si) - so_so($si['paid'] ?? 0);
        $id = $si['id'] ?? null;
        foreach ($this->bang('salesReturns') as $sr) if (($sr['invoiceId'] ?? null) === $id) $con -= $this->traGom($sr);
        foreach ($this->bang('salesDiscounts') as $g) if (($g['invoiceId'] ?? null) === $id) $con -= $this->giamGom($g);
        return $con;
    }

    /* ---------- DOANH THU THUẦN (PW.revenue) — TRƯỚC thuế ----------
       = hóa đơn − trả lại − giảm giá + thu nhập khác (phiếu thu isRevenue).
       $theo: thang | quy | khach | nhom. Cộng mọi dòng luôn ra đúng tổng: phần
       không chia được theo nhóm hàng (giảm giá, thu nhập khác) nằm ở dòng riêng. */
    public function doanhThu(?string $tu, ?string $den, string $theo = 'thang'): array {
        $r = [];
        $them = function (string $khoa, string $cot, float $so) use (&$r) {
            if (!isset($r[$khoa])) $r[$khoa] = ['ten' => $khoa, 'ban' => 0.0, 'tra_lai' => 0.0, 'giam_gia' => 0.0, 'thu_khac' => 0.0];
            $r[$khoa][$cot] += $so;
        };
        $khoa = function (array $o) use ($theo): string {
            if ($theo === 'khach') return $this->tenKhach($o['customerId'] ?? null) ?? '(không rõ khách)';
            if ($theo === 'nhom') return '(không chia theo nhóm)';
            $ng = is_string($o['date'] ?? null) ? $o['date'] : '';
            if (strlen($ng) < 7) return '(không rõ ngày)';
            if ($theo === 'quy') return substr($ng, 0, 4) . '-Q' . intdiv((int)substr($ng, 5, 2) + 2, 3);
            return substr($ng, 0, 7);
        };
        $theoDong = function (array $o, string $cot) use ($them) {
            foreach (self::dong($o) as $i) {
                $sp = $this->sp[$i['productId'] ?? ''] ?? null;
                $them($sp ? so_nhom_hang($sp['name'] ?? '') : 'khac', $cot, so_so($i['qty'] ?? 0) * so_so($i['price'] ?? 0));
            }
        };
        $soHd = 0;
        foreach ($this->bang('salesInvoices') as $si) {
            if (!self::trong($si['date'] ?? null, $tu, $den)) continue;
            $soHd++;
            if ($theo === 'nhom') {
                $theoDong($si, 'ban');
                $giam = so_so($si['discount'] ?? 0);
                if ($giam != 0) $them($khoa($si), 'giam_gia', $giam);
            } else $them($khoa($si), 'ban', $this->hdTong($si));
        }
        foreach ($this->bang('salesReturns') as $sr) {
            if (!self::trong($sr['date'] ?? null, $tu, $den)) continue;
            if ($theo === 'nhom') $theoDong($sr, 'tra_lai');
            else $them($khoa($sr), 'tra_lai', self::cong($sr, 'price'));
        }
        foreach ($this->bang('salesDiscounts') as $g)
            if (self::trong($g['date'] ?? null, $tu, $den)) $them($khoa($g), 'giam_gia', so_so($g['amount'] ?? 0));
        foreach ($this->bang('receipts') as $p)
            if (!empty($p['isRevenue']) && self::trong($p['date'] ?? null, $tu, $den)) $them($khoa($p), 'thu_khac', so_so($p['amount'] ?? 0));

        $tong = ['ban' => 0.0, 'tra_lai' => 0.0, 'giam_gia' => 0.0, 'thu_khac' => 0.0, 'thuan' => 0.0];
        foreach ($r as &$x) {
            $x['thuan'] = $x['ban'] - $x['tra_lai'] - $x['giam_gia'] + $x['thu_khac'];
            foreach ($tong as $k => $_) { $tong[$k] += $x[$k]; $x[$k] = so_gon($x[$k]); }
        }
        unset($x);
        $r = array_values($r);
        if ($theo === 'thang' || $theo === 'quy') usort($r, fn($a, $b) => strcmp($a['ten'], $b['ten']));
        else usort($r, fn($a, $b) => $b['thuan'] <=> $a['thuan']);
        return ['so_hoa_don' => $soHd, 'tong' => array_map('so_gon', $tong), 'dong' => $r];
    }

    /* ---------- TỒN KHO (PW.stockOf) — tính một lượt cho mọi mã ---------- */
    public function tonKho(?string $den = null): array {
        $q = [];
        foreach ($this->sp as $id => $p) $q[$id] = so_so($p['openingStock'] ?? 0);
        $ok = fn($o) => !$den || strcmp((string)($o['date'] ?? ''), $den) <= 0;
        $cong = function ($id, float $sl) use (&$q) { if (isset($q[$id ?? ''])) $q[$id] += $sl; };
        // Bán hoặc trả combo thì kho của từng thành phần thay đổi
        $quaCombo = function (array $i, float $dau) use ($cong) {
            $id = $i['productId'] ?? ''; $sl = so_so($i['qty'] ?? 0);
            $cong($id, $dau * $sl);
            $p = $this->sp[$id] ?? null;
            if ($p && ($p['kind'] ?? '') === 'combo')
                foreach (($p['components'] ?? []) ?: [] as $c)
                    if (($c['productId'] ?? null) !== $id) $cong($c['productId'] ?? null, $dau * so_so($c['qty'] ?? 0) * $sl);
        };
        foreach ($this->bang('purchases') as $o) if ($ok($o)) foreach (self::dong($o) as $i) $cong($i['productId'] ?? null, so_so($i['qty'] ?? 0));
        foreach ($this->bang('salesInvoices') as $o) if ($ok($o)) foreach (self::dong($o) as $i) $quaCombo($i, -1);
        foreach ($this->bang('salesReturns') as $o) if (empty($o['noRestock']) && $ok($o)) foreach (self::dong($o) as $i) $quaCombo($i, 1);
        foreach ($this->bang('purchaseReturns') as $o) if ($ok($o)) foreach (self::dong($o) as $i) $cong($i['productId'] ?? null, -so_so($i['qty'] ?? 0));
        foreach ($this->bang('productionOrders') as $o) if ($ok($o)) {
            $cong($o['productId'] ?? null, so_so($o['qty'] ?? 0));
            foreach (($o['materials'] ?? []) ?: [] as $m) $cong($m['productId'] ?? null, -so_so($m['qty'] ?? 0));
        }
        foreach ($this->bang('stockAdjustments') as $o) if ($ok($o)) foreach (self::dong($o) as $i) $cong($i['productId'] ?? null, so_so($i['delta'] ?? 0));

        $kq = [];
        foreach ($this->sp as $id => $p) $kq[$id] = $this->tonMot($id, $q, 0);
        return $kq;
    }
    private function tonMot($id, array $q, int $sau): float {
        $p = $this->sp[$id] ?? null;
        if (!$p || ($p['kind'] ?? '') === 'dichvu' || $sau > 10) return 0.0;
        if (($p['kind'] ?? '') !== 'combo') return $q[$id];
        $n = INF;   // combo: số bộ tối đa lắp được từ thành phần
        foreach (($p['components'] ?? []) ?: [] as $c) {
            $can = so_so($c['qty'] ?? 0);
            if ($can > 0) $n = min($n, floor($this->tonMot($c['productId'] ?? '', $q, $sau + 1) / $can));
        }
        return is_infinite($n) ? 0.0 : $n;
    }

    /* ---------- KÝ GỬI (màn "Đối soát ký gửi" + PW.invoiceRemaining) ----------
       Sổ biết đã GIAO, đã TRẢ, đã THU. Sổ KHÔNG biết nhà sách đã bán được bao
       nhiêu, nên "còn" = đang nằm ở nhà sách + đã bán mà chưa thanh toán. */
    public function kyGui(callable $chonKhach): array {
        $no = [];
        foreach ($this->congNoKhach()['dong'] as $x) $no[$x['id']] = $x['con_no'];
        $kq = [];
        foreach ($this->kh as $id => $c) {
            if (!$chonKhach((string)($c['name'] ?? ''))) continue;
            $x = ['ten' => $c['name'] ?? '?', 'sl_giao' => 0.0, 'sl_tra' => 0.0, 'gia_tri_giao' => 0.0, 'lo' => [], 'hang' => []];
            $hang = function (array $i, string $cot) use (&$x) {
                $pid = $i['productId'] ?? '';
                if (!isset($x['hang'][$pid])) {
                    $p = $this->sp[$pid] ?? [];
                    $x['hang'][$pid] = ['ma' => $p['code'] ?? '', 'ten' => $p['name'] ?? '(không rõ)', 'giao' => 0.0, 'tra' => 0.0];
                }
                $x['hang'][$pid][$cot] += so_so($i['qty'] ?? 0);
            };
            foreach ($this->bang('salesInvoices') as $si) {
                if (($si['customerId'] ?? null) !== $id) continue;
                foreach (self::dong($si) as $i) {
                    $x['sl_giao'] += so_so($i['qty'] ?? 0);
                    $x['gia_tri_giao'] += so_so($i['qty'] ?? 0) * so_so($i['price'] ?? 0);
                    $hang($i, 'giao');
                }
                $x['lo'][] = ['ma' => $si['code'] ?? null, 'ngay' => $si['date'] ?? null, 'so_thue' => $si['taxNo'] ?? null,
                    'gom_thue' => so_gon($this->hdGom($si)), 'da_thu' => so_gon(so_so($si['paid'] ?? 0)), 'con_lai' => so_gon($this->hdConLai($si))];
            }
            foreach ($this->bang('salesReturns') as $sr) {
                if (($sr['customerId'] ?? null) !== $id) continue;
                foreach (self::dong($sr) as $i) { $x['sl_tra'] += so_so($i['qty'] ?? 0); $hang($i, 'tra'); }
            }
            usort($x['lo'], fn($a, $b) => strcmp((string)$a['ngay'], (string)$b['ngay']));
            foreach ($x['hang'] as &$h) { $h['con'] = so_gon($h['giao'] - $h['tra']); $h['giao'] = so_gon($h['giao']); $h['tra'] = so_gon($h['tra']); }
            unset($h);
            $x['hang'] = array_values($x['hang']);
            usort($x['hang'], fn($a, $b) => $b['con'] <=> $a['con']);
            $x['sl_con'] = so_gon($x['sl_giao'] - $x['sl_tra']);
            foreach (['sl_giao', 'sl_tra', 'gia_tri_giao'] as $k) $x[$k] = so_gon($x[$k]);
            $x['cong_no'] = $no[$id] ?? 0;
            $kq[] = $x;
        }
        return $kq;
    }

    /* ---------- THUẾ GTGT (PW.taxKy / vatTongHop / taxTinhToKhai) ---------- */
    public static function kyThue(string $kieu, int $ky, int $nam): array {
        [$dau, $cuoi] = $kieu === 'thang' ? [$ky, $ky] : [($ky - 1) * 3 + 1, $ky * 3];
        $ngayCuoi = (int)date('t', mktime(12, 0, 0, $cuoi, 1, $nam));
        return ['tu' => sprintf('%d-%02d-01', $nam, $dau), 'den' => sprintf('%d-%02d-%02d', $nam, $cuoi, $ngayCuoi),
            'ten' => ($kieu === 'thang' ? 'Tháng ' : 'Quý ') . $ky . '/' . $nam,
            'ma' => $kieu === 'thang' ? sprintf('%dT%02d', $nam, $ky) : $nam . 'Q' . $ky];
    }
    private static function suat($v): string {
        $s = mb_strtoupper(trim(is_bool($v) ? '' : (string)($v ?? '')), 'UTF-8');
        if ($s === '' || $s === 'KCT' || $s === 'KHONG' || $s === 'KHÔNG') return 'KCT';
        if ($s === 'KKKNT' || $s === '\\' || $s === '-') return 'KKKNT';
        if (!preg_match('/^[+-]?(\d+\.?\d*|\.\d+)/', ltrim(str_replace(['%', ','], ['', '.'], $s)), $m)) return 'KCT';
        $n = (float)$m[0];
        return $n == 0 ? '0%' : ((string)$n) . '%';
    }
    private static function conHieuLuc(array $inv): bool {
        if (in_array($inv['tthai'] ?? null, [4, 6], true)) return false;
        $t = mb_strtolower((string)($inv['status'] ?? ''), 'UTF-8');
        foreach (['đã bị thay thế', 'đã bị hủy', 'da bi thay the', 'da bi huy'] as $x) if (strpos($t, $x) !== false) return false;
        return true;
    }
    public function toKhai(string $kieu, int $ky, int $nam): array {
        $k = self::kyThue($kieu, $ky, $nam);
        $th = ['ra' => ['n' => 0, 'base' => 0.0, 'vat' => 0.0, 'suat' => []], 'vao' => ['n' => 0, 'base' => 0.0, 'vat' => 0.0, 'suat' => []]];
        foreach ($this->bang('taxInvoices') as $inv) {
            if (!self::trong($inv['date'] ?? null, $k['tu'], $k['den']) || !self::conHieuLuc($inv)) continue;
            $o = &$th[($inv['direction'] ?? '') === 'in' ? 'vao' : 'ra'];
            $s = self::suat($inv['vatRate'] ?? null);
            $b = so_so($inv['base'] ?? 0); $v = so_so($inv['vat'] ?? 0);
            if (!isset($o['suat'][$s])) $o['suat'][$s] = ['n' => 0, 'base' => 0.0, 'vat' => 0.0];
            $o['n']++; $o['base'] += $b; $o['vat'] += $v;
            $o['suat'][$s]['n']++; $o['suat'][$s]['base'] += $b; $o['suat'][$s]['vat'] += $v;
            unset($o);
        }
        // [22] = chỉ tiêu [43] của tờ khai kỳ trước đã lưu trong sổ
        [$kt, $nt] = $ky > 1 ? [$ky - 1, $nam] : [$kieu === 'thang' ? 12 : 4, $nam - 1];
        $maTruoc = self::kyThue($kieu, $kt, $nt)['ma'];
        $truoc = null;
        foreach ($this->bang('taxReturns') as $t) if (($t['ma'] ?? null) === $maTruoc) { $truoc = $t; break; }

        $ct22 = $truoc ? so_so($truoc['ct43'] ?? 0) : 0.0;
        $ct23 = $th['vao']['base']; $ct24 = $ct25 = $th['vao']['vat'];
        $ct26 = ($th['ra']['suat']['KCT']['base'] ?? 0) + ($th['ra']['suat']['KKKNT']['base'] ?? 0);
        $ct27 = $ct28 = 0.0;
        foreach ($th['ra']['suat'] as $s => $o) if ($s !== 'KCT' && $s !== 'KKKNT') { $ct27 += $o['base']; $ct28 += $o['vat']; }
        $ct36 = $ct28 - ($ct22 + $ct25);
        $ct = ['ct22' => $ct22, 'ct23' => $ct23, 'ct24' => $ct24, 'ct25' => $ct25, 'ct26' => $ct26, 'ct27' => $ct27, 'ct28' => $ct28,
            'ct34' => $ct26 + $ct27, 'ct35' => $ct28, 'ct36' => $ct36, 'ct40a' => max($ct36, 0), 'ct43' => max(-$ct36, 0)];
        return ['ky' => $k, 'so_hd_ra' => $th['ra']['n'], 'so_hd_vao' => $th['vao']['n'], 'chi_tieu' => array_map('so_gon', $ct),
            'co_to_khai_ky_truoc' => (bool)$truoc, 'ma_ky_truoc' => $maTruoc,
            'tong_hd_thue_trong_so' => count($this->bang('taxInvoices')), 'theo_so' => $this->thueTheoSo($k['tu'], $k['den'])];
    }

    /* PW.vatTheoSo — CHỈ để đối chiếu, không dùng kê khai: sổ còn cả phiếu giao
       ký gửi và chứng từ chưa xuất hóa đơn. Tách riêng phần có số hóa đơn GTGT. */
    public function thueTheoSo(?string $tu, ?string $den): array {
        $r = ['ra_n' => 0, 'ra_goc' => 0.0, 'ra_thue' => 0.0, 'ra_co_so_n' => 0, 'ra_co_so_goc' => 0.0, 'ra_co_so_thue' => 0.0,
              'vao_n' => 0, 'vao_goc' => 0.0, 'vao_thue' => 0.0];
        foreach ($this->bang('salesInvoices') as $si) {
            if (!self::trong($si['date'] ?? null, $tu, $den)) continue;
            $t = $this->hdTong($si); $v = $t * so_so($si['vatRate'] ?? 0) / 100;
            $r['ra_n']++; $r['ra_goc'] += $t; $r['ra_thue'] += $v;
            if (trim((string)($si['taxNo'] ?? '')) !== '') { $r['ra_co_so_n']++; $r['ra_co_so_goc'] += $t; $r['ra_co_so_thue'] += $v; }
        }
        foreach ($this->bang('purchases') as $pu) {
            if (!self::trong($pu['date'] ?? null, $tu, $den)) continue;
            $t = self::cong($pu, 'cost');
            $r['vao_n']++; $r['vao_goc'] += $t; $r['vao_thue'] += $t * so_so($pu['vatRate'] ?? 0) / 100;
        }
        return array_map(fn($x) => so_gon((float)$x), $r);
    }
}
