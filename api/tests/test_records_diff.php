<?php
/* Kiểm thử hàm so sánh sổ của tầng records (GĐ 0).
   Chạy:  php api/tests/test_records_diff.php
   Không cần CSDL — pw_records_diff_ops là hàm thuần.

   Đây là chỗ sai thì mất dữ liệu thật, nên mỗi tình huống đã gặp ngoài đời
   đều có một ca kiểm thử riêng. */

// records.php gọi hàm của lib.php? Không — nó độc lập. Nạp thẳng.
require __DIR__ . '/../records.php';

$pass = 0; $fail = 0;

function kiemtra(string $ten, $thucte, $mongdoi) {
  global $pass, $fail;
  $a = json_encode($thucte, JSON_UNESCAPED_UNICODE);
  $b = json_encode($mongdoi, JSON_UNESCAPED_UNICODE);
  if ($a === $b) { $pass++; echo "  OK   $ten\n"; }
  else { $fail++; echo "  SAI  $ten\n       nhan duoc: $a\n       mong doi : $b\n"; }
}

/* Rút gọn danh sách thao tác thành chuỗi dễ đọc để so sánh. */
function tomtat(array $ops): array {
  $out = [];
  foreach ($ops as $o) $out[] = $o['op'] . ' ' . $o['coll'] . '/' . $o['id'];
  sort($out);
  return $out;
}

$hd = function ($id, $code, $date, $tong) {
  return ['id' => $id, 'code' => $code, 'date' => $date, 'customerId' => 'kh1',
          'items' => [['productId' => 'sp1', 'qty' => 1, 'price' => $tong]]];
};

echo "== So sanh so cu voi so moi ==\n";

// 1. Nạp lần đầu: mọi bản ghi đều phải ghi.
$so = ['salesInvoices' => [$hd('a', 'HD001', '2026-12-01', 100), $hd('b', 'HD002', '2026-12-02', 200)],
       'meta' => ['companyName' => 'DALI']];
kiemtra('nap lan dau ghi het',
  tomtat(pw_records_diff_ops(null, $so)),
  ['upsert meta/__all__', 'upsert salesInvoices/a', 'upsert salesInvoices/b']);

// 2. Lưu mà không đổi gì -> KHÔNG được sinh thao tác nào.
//    Quan trọng: app tự lưu khá thường xuyên, nếu mỗi lần đều ghi lại cả sổ
//    thì bảng lịch sử phình đúng như vấn đề đang muốn bỏ.
kiemtra('khong doi gi thi khong ghi gi', pw_records_diff_ops($so, $so), []);

// 3. Sửa đúng một chứng từ -> chỉ một thao tác.
$so2 = $so;
$so2['salesInvoices'][1]['items'][0]['price'] = 999;
kiemtra('sua 1 chung tu chi ghi 1 dong', tomtat(pw_records_diff_ops($so, $so2)), ['upsert salesInvoices/b']);

// 4. Thêm chứng từ mới.
$so3 = $so;
$so3['salesInvoices'][] = $hd('c', 'HD003', '2026-12-03', 300);
kiemtra('them chung tu', tomtat(pw_records_diff_ops($so, $so3)), ['upsert salesInvoices/c']);

// 5. Xoá chứng từ -> sinh thao tác delete (xoá mềm, vẫn khôi phục được).
$so4 = $so;
array_splice($so4['salesInvoices'], 0, 1);
kiemtra('xoa chung tu', tomtat(pw_records_diff_ops($so, $so4)), ['delete salesInvoices/a']);

// 6. Đảo thứ tự phần tử trong mảng KHÔNG phải là thay đổi dữ liệu.
//    Giao diện hay sắp xếp lại danh sách; nếu coi đó là thay đổi thì mỗi lần
//    sắp xếp lại ghi đè toàn bộ sổ.
$so5 = $so;
$so5['salesInvoices'] = array_reverse($so5['salesInvoices']);
kiemtra('dao thu tu khong phai thay doi', pw_records_diff_ops($so, $so5), []);

// 7. meta là object chứ không phải danh sách -> lưu nguyên khối, một dòng.
$so6 = $so;
$so6['meta']['counters'] = ['HD' => 3];
kiemtra('meta luu nguyen khoi', tomtat(pw_records_diff_ops($so, $so6)), ['upsert meta/__all__']);

// 8. Mục bị thiếu hẳn trong sổ mới -> KHÔNG xoá gì.
//    Lớp chắn mất dữ liệu phải nằm ở chỗ khác; tầng này không được tự ý xoá
//    cả một mục chỉ vì payload thiếu nó (đúng tinh thần pw_data_loss_check).
$so7 = $so;
unset($so7['salesInvoices']);
kiemtra('mat nguyen muc thi khong xoa', pw_records_diff_ops($so, $so7), []);

// 9. Mảng rỗng vẫn là danh sách bản ghi -> xoá hết phần tử cũ một cách tường minh.
$so8 = $so;
$so8['salesInvoices'] = [];
kiemtra('mang rong thi xoa tung ban ghi',
  tomtat(pw_records_diff_ops($so, $so8)), ['delete salesInvoices/a', 'delete salesInvoices/b']);

echo "\n== Nhan dien kieu du lieu ==\n";
kiemtra('danh sach co id', array_keys(pw_rec_index([['id' => 'x'], ['id' => 'y']])), ['x', 'y']);
kiemtra('object khong phai danh sach', pw_rec_index(['companyName' => 'DALI']), null);
kiemtra('danh sach thieu id -> luu nguyen khoi', pw_rec_index([['code' => 'A']]), null);
kiemtra('danh sach so nguyen thuy -> luu nguyen khoi', pw_rec_index([1, 2, 3]), null);
kiemtra('mang rong la danh sach rong', pw_rec_index([]), []);

echo "\n== Du lieu that cua so DALI ==\n";
// Dựng lại đúng hình dạng bản ghi thật đang nằm trong sổ, để chắc rằng
// id chuỗi và các trường hiện có không làm hàm so sánh hiểu sai.
$that = ['salesInvoices' => [[
    'id' => 'idmwx090gzfg1j', 'code' => 'HD00478', 'date' => '2026-11-23',
    'customerId' => 'idmroly49ydiqm', 'channelId' => null, 'employeeId' => null, 'dueDate' => null,
    'taxNo' => '1C26TSK-422', 'vatRate' => 8, 'discount' => 0, 'paid' => 0, 'paidAccountId' => null,
    'platformFee' => 0, 'shippingFee' => 0, 'paidViaReceipt' => 0,
    'note' => 'HĐ GTGT 1C26TSK số 422 ngày 23/11/2026',
    'items' => [['productId' => 'idmwx074n1asbf', 'qty' => 1, 'price' => 45000]],
  ]],
  'productAliases' => [['id' => 'idmqlqotfidh03', 'customerId' => 'idmqloi7ipcz8q',
                        'alias' => 'tranh so hoa xe van giua dem sao k456 20x20cm', 'productId' => 'idp1']],
];
kiemtra('ban ghi that nap duoc', count(pw_records_diff_ops(null, $that)), 2);
kiemtra('ban ghi that luu lai khong doi', pw_records_diff_ops($that, $that), []);

// Dấu tiếng Việt phải so sánh ổn định (json_encode dùng UNESCAPED_UNICODE ở cả hai phía).
$that2 = $that;
$that2['salesInvoices'][0]['note'] = 'HĐ GTGT 1C26TSK số 422 ngày 23/11/2026 — đã đối chiếu';
kiemtra('doi ghi chu tieng Viet -> 1 thao tac',
  tomtat(pw_records_diff_ops($that, $that2)), ['upsert salesInvoices/idmwx090gzfg1j']);

echo "\n== Doi chieu so goc voi bang records ==\n";
/* Ham doi chieu khong goi CSDL duoc, nen kiem tra rieng quy tac
   "muc rong" — cho sai that da gap khi bat tren kt3d 19/12:
   18 muc rong bi bao lech chi vi bang records khong co dong nao cho chung. */
function nhu_nhau_rong($a, $b) {
  return (($a === null || $a === []) && ($b === null || $b === []));
}
kiemtra('muc rong vs khong co khoa -> khop', nhu_nhau_rong([], null), true);
kiemtra('khong co khoa vs muc rong -> khop', nhu_nhau_rong(null, []), true);
kiemtra('hai ben cung rong -> khop', nhu_nhau_rong([], []), true);
kiemtra('co du lieu vs rong -> KHONG khop', nhu_nhau_rong([['id'=>'a']], []), false);
kiemtra('rong vs co du lieu -> KHONG khop', nhu_nhau_rong([], [['id'=>'a']]), false);

echo "\n$pass dat, $fail sai\n";
exit($fail > 0 ? 1 : 0);
