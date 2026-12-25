<?php
/* Chạy so_tinh.php trên các sổ mẫu do test_so_tinh.js sinh ra. Chỉ dùng cho bài kiểm. */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require __DIR__ . '/../2-php-api/api/v1/so_tinh.php';
$vao = json_decode(file_get_contents($argv[1]), true, 512, JSON_THROW_ON_ERROR);
$ra = [];
foreach ($vao as $ca) {
    $t = new SoTinh($ca['so']);
    $kq = ['no_khach' => $t->congNoKhach(), 'no_ncc' => $t->congNoNcc(), 'ky_gui' => $t->kyGui(fn($n) => true),
           'con_lai' => [], 'doanh_thu' => [], 'ton' => [], 'thue' => [], 'theo_so' => []];
    foreach (($ca['so']['salesInvoices'] ?? []) as $si) $kq['con_lai'][$si['id']] = $t->hdConLai($si);
    foreach ($ca['khoang'] as $i => [$tu, $den]) {
        foreach (['thang', 'quy', 'khach', 'nhom'] as $theo) $kq['doanh_thu'][$i][$theo] = $t->doanhThu($tu, $den, $theo);
        $kq['ton'][$i] = $t->tonKho($den);
        $kq['theo_so'][$i] = $t->thueTheoSo($tu, $den);
    }
    foreach ($ca['ky'] as $i => [$kieu, $ky, $nam]) $kq['thue'][$i] = $t->toKhai($kieu, $ky, $nam);
    $ra[] = $kq;
}
echo json_encode($ra, JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION | JSON_THROW_ON_ERROR);
