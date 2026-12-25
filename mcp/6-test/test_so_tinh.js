/* So bản PHP (so_tinh.php) với quy tắc gốc trong assets/db.js.
   Nạp CHÍNH db.js, cho hai bên tính cùng những sổ giả rồi so từng con số.
   Chạy:  node mcp/6-test/test_so_tinh.js [số sổ] [hạt giống]     (cần php trong PATH) */
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const { execFileSync } = require('child_process');
const goc = path.join(__dirname, '..', '..');

// ---- Nạp db.js thật ----
const kho = {};
const hop = { console, setTimeout, clearTimeout, localStorage: { getItem: k => kho[k] ?? null, setItem: (k, v) => { kho[k] = v; }, removeItem: k => { delete kho[k]; } } };
hop.window = hop; hop.addEventListener = () => {}; hop.document = { addEventListener() {} }; hop.navigator = {};
vm.createContext(hop);
vm.runInContext(fs.readFileSync(path.join(goc, 'assets', 'db.js'), 'utf8') + '\n;globalThis.PW = PW;', hop);
const PW = hop.PW;

// ---- Sinh sổ giả, cố định hạt giống để chạy lại ra y hệt ----
let hat = Number(process.argv[3]) || 20261225;
const rnd = () => { hat = (hat + 0x6D2B79F5) | 0; let t = Math.imul(hat ^ (hat >>> 15), 1 | hat); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };   // mulberry32
const so = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const chon = a => a[so(0, a.length - 1)];
const co = p => rnd() < p;
const ngay = () => `${so(2025, 2026)}-${String(so(1, 12)).padStart(2, '0')}-${String(so(1, 28)).padStart(2, '0')}`;
const tenHang = ['Tranh tô màu số hóa 20x20 K164', 'Trạnh tô màu K350', 'Thời khóa biểu Ong TKB04', 'Thời kháo biểu', 'Bóng bay màu bạc số 2 - 40cm', 'Set Bóng Bay Trái Tim', 'Keo dán', 'Cọ vẽ'];
const TT = ['mới', 'Đã bị thay thế', 'đã bị hủy', 'đã bị điều chỉnh', null];

function soGia() {
  const n = k => Array.from({ length: k }, (_, i) => i);
  const sp = n(so(3, 9)).map(i => ({ id: 'p' + i, code: 'M' + i, name: chon(tenHang), kind: chon(['thanhpham', 'hanghoa', 'nvl', 'dichvu', undefined]), openingStock: chon([0, 5, '12', null, 100]) }));
  if (co(.7)) sp.push({ id: 'cb', code: 'CB', name: 'Bộ tranh', kind: 'combo', components: [{ productId: 'p0', qty: 2 }, { productId: 'p1', qty: chon([1, 3, 0]) }] });
  if (co(.2)) sp.push({ id: 'cb0', code: 'CB0', name: 'Combo rỗng', kind: 'combo', components: [] });
  const kh = n(so(1, 5)).map(i => ({ id: 'k' + i, name: 'Khách ' + i, openingDebt: chon([0, 150000, undefined, '20000']) }));
  const nc = n(so(1, 3)).map(i => ({ id: 'n' + i, name: 'NCC ' + i, openingDebt: chon([0, 99999]) }));
  const ma = () => co(.05) ? 'mat' : chon(sp).id;
  // Số lượng âm (hóa đơn điều chỉnh giảm) + đơn giá lẻ để ép ra phần thuế đúng .5 đồng
  const dong = gia => n(so(0, 5)).map(() => ({ productId: ma(), qty: chon([1, 2, 7, -3, '4', 0.5, 13]), [gia]: chon([10000, 35000, 45000, 75, 125, 6.25, '90000', 0, null]) }));
  const suat = () => chon([8, 10, 0, '8', null, 5, undefined]);
  const khId = () => co(.05) ? 'khach_da_xoa' : chon(kh).id;
  const hd = n(so(0, 14)).map(i => ({ id: 'h' + i, code: 'HD' + i, date: ngay(), customerId: khId(), vatRate: suat(), discount: chon([0, 0, 0, 1500, '700', null]), paid: chon([0, 0, 50000, '12345']), paidViaReceipt: 0, taxNo: chon(['', null, '1C26TSK-' + i]), items: dong('price') }));
  const pn = n(so(0, 8)).map(i => ({ id: 'm' + i, date: ngay(), supplierId: co(.05) ? 'x' : chon(nc).id, vatRate: suat(), paid: chon([0, 70000]), items: dong('cost') }));
  const hdId = () => hd.length && co(.6) ? chon(hd).id : chon([null, 'hd_da_xoa']);
  const pnId = () => pn.length && co(.6) ? chon(pn).id : null;
  return {
    products: sp, customers: kh, suppliers: nc, salesInvoices: hd, purchases: pn,
    receipts: n(so(0, 8)).map(i => ({ id: 'r' + i, date: ngay(), customerId: co(.8) ? khId() : null, amount: chon([100000, 5555, '3000']), invoiceId: hdId(), isRevenue: co(.2), isCapital: co(.1), isAsset: co(.1) })),
    payments: n(so(0, 6)).map(i => ({ id: 'c' + i, date: ngay(), supplierId: co(.6) ? chon(nc).id : null, amount: chon([80000, 1234]), isCapital: co(.1), isAsset: co(.1) })),
    salesReturns: n(so(0, 6)).map(i => ({ id: 's' + i, date: ngay(), customerId: khId(), invoiceId: hdId(), vatRate: suat(), noRestock: co(.2), items: dong('price') })),
    salesDiscounts: n(so(0, 4)).map(i => ({ id: 'g' + i, date: ngay(), customerId: khId(), invoiceId: hdId(), amount: chon([10000, 31, 6.25]), vatRate: suat() })),
    purchaseReturns: n(so(0, 3)).map(i => ({ id: 't' + i, date: ngay(), supplierId: chon(nc).id, [chon(['purchaseId', 'invoiceId'])]: pnId(), vatRate: suat(), items: dong('cost') })),
    purchaseDiscounts: n(so(0, 3)).map(i => ({ id: 'u' + i, date: ngay(), supplierId: chon(nc).id, [chon(['purchaseId', 'invoiceId'])]: pnId(), amount: 125, vatRate: suat() })),
    productionOrders: n(so(0, 4)).map(i => ({ id: 'o' + i, date: ngay(), productId: ma(), qty: so(1, 30), materials: co(.7) ? [{ productId: ma(), qty: so(1, 9) }] : undefined })),
    stockAdjustments: n(so(0, 3)).map(i => ({ id: 'a' + i, date: ngay(), items: [{ productId: ma(), delta: so(-9, 9) }] })),
    taxInvoices: n(so(0, 14)).map(i => ({ id: 'v' + i, date: ngay(), direction: chon(['in', 'out']), vatRate: chon([8, '8%', '10%', 'KCT', 'KKKNT', '\\', null, 0, '8,5%', 'KHÔNG', ' 5% ', 'abc']), base: chon([1000000, 250000, '99000', -400000]), vat: chon([80000, 0, '7920', -32000]), status: chon(TT), tthai: chon([1, 3, 4, 5, 6, undefined]) })),
    taxReturns: co(.6) ? [{ id: 'q', ma: chon(['2026Q3', '2025Q4', '2026T11']), ct43: chon([0, 123456]) }] : [],
  };
}

const KHOANG = [[null, null], ['2026-01-01', '2026-12-31'], ['2026-04-01', '2026-06-30'], [null, '2026-02-15'], ['2026-10-01', null]];
const KY = [['quy', 1, 2026], ['quy', 4, 2026], ['thang', 12, 2026], ['thang', 2, 2026], ['thang', 1, 2026], ['thang', 2, 2024]];
const SO_CA = Number(process.argv[2]) || 400;
const ca = Array.from({ length: SO_CA }, () => {
  const s = soGia();
  // Sổ thật chỉ có những mục đã dùng: bỏ mục rỗng để thử trường hợp thiếu khóa
  Object.keys(s).forEach(k => { if (!s[k].length && co(.5)) delete s[k]; });
  return { so: s, khoang: KHOANG, ky: KY };
});

const tam = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sotinh-')), 'vao.json');
fs.writeFileSync(tam, JSON.stringify(ca));
const php = JSON.parse(execFileSync('php', [path.join(__dirname, 'chay_so_tinh.php'), tam], { maxBuffer: 1 << 30 }).toString('utf8'));
fs.rmSync(path.dirname(tam), { recursive: true, force: true });

// ---- So ----
let dat = 0; const sai = [], dem = {};
const bang = (nhom, noi, js, p) => {
  dem[nhom] = (dem[nhom] || 0) + 1;
  if (typeof js === 'number' && typeof p === 'number' && Math.abs(js - p) < 0.001) dat++;
  else if (js === p) dat++;
  else sai.push(`${nhom} | ${noi} | db.js=${js} | php=${p}`);
};
ca.forEach((c, i) => {
  PW.data = JSON.parse(JSON.stringify(c.so));
  ['products', 'customers', 'suppliers', 'receipts', 'payments', 'salesInvoices', 'purchases', 'salesReturns', 'salesDiscounts', 'purchaseReturns', 'purchaseDiscounts', 'productionOrders', 'stockAdjustments', 'taxInvoices', 'taxReturns'].forEach(t => { if (!PW.data[t]) PW.data[t] = []; });
  const p = php[i], o = 'sổ ' + i;
  const theoId = a => Object.fromEntries(a.map(x => [x.id, x.con_no]));
  const nk = theoId(p.no_khach.dong), nn = theoId(p.no_ncc.dong);
  PW.data.customers.forEach(k => bang('công nợ khách', `${o} ${k.id}`, PW.customerDebt(k.id), nk[k.id]));
  PW.data.suppliers.forEach(k => bang('công nợ NCC', `${o} ${k.id}`, PW.supplierDebt(k.id), nn[k.id]));
  bang('tổng phải thu', o, PW.totalReceivable(), p.no_khach.tong);
  PW.data.salesInvoices.forEach(si => bang('còn lại từng HĐ', `${o} ${si.id}`, PW.invoiceRemaining(si), p.con_lai[si.id]));
  KHOANG.forEach(([tu, den], j) => {
    const dt = PW.revenue(tu, den);
    ['thang', 'quy', 'khach', 'nhom'].forEach(t => {
      const r = p.doanh_thu[j][t];
      bang('doanh thu theo ' + t, `${o} ${tu}..${den}`, dt, r.tong.thuan);
      bang('cộng dòng = tổng (' + t + ')', `${o} ${tu}..${den}`, r.dong.reduce((s, x) => s + x.thuan, 0), r.tong.thuan);
    });
    PW.data.products.forEach(x => bang('tồn kho', `${o} ${x.id} đến ${den}`, PW.stockOf(x.id, den), p.ton[j][x.id]));
    const a = PW.vatTheoSo(tu, den), b = p.theo_so[j];
    [['raBase', 'ra_goc'], ['raVat', 'ra_thue'], ['vaoBase', 'vao_goc'], ['vaoVat', 'vao_thue']].forEach(([x, y]) => bang('thuế theo sổ', `${o} ${x}`, a[x], b[y]));
  });
  KY.forEach(([kieu, ky, nam], j) => {
    const a = PW.taxTinhToKhai(kieu, ky, nam), b = p.thue[j];
    bang('kỳ thuế', o, [a.from, a.to, a.ma, a.ten].join(), [b.ky.tu, b.ky.den, b.ky.ma, b.ky.ten].join());
    bang('số HĐ thuế', o, a.soHdRa + '/' + a.soHdVao, b.so_hd_ra + '/' + b.so_hd_vao);
    Object.keys(b.chi_tieu).forEach(k => bang('chỉ tiêu tờ khai', `${o} ${a.ma} ${k}`, a[k], b.chi_tieu[k]));
  });
  // Ký gửi: đối chiếu với cách gom của màn "Đối soát ký gửi" (modules14.js)
  p.ky_gui.forEach((x, m) => {
    const k = PW.data.customers[m];
    const sl = b => PW.data[b].filter(y => y.customerId === k.id).reduce((s, y) => s + y.items.reduce((t, it) => t + (Number(it.qty) || 0), 0), 0);
    bang('ký gửi SL còn', `${o} ${k.id}`, sl('salesInvoices') - sl('salesReturns'), x.sl_con);
    bang('ký gửi công nợ', `${o} ${k.id}`, PW.customerDebt(k.id), x.cong_no);
    bang('ký gửi cộng hàng = SL còn', `${o} ${k.id}`, x.hang.reduce((s, h) => s + h.con, 0), x.sl_con);
  });
});
Object.keys(dem).forEach(k => console.log('  ' + k.padEnd(34) + String(dem[k]).padStart(8) + ' phép so'));
if (sai.length) { console.log(`\nSAI ${sai.length} chỗ, 15 chỗ đầu:`); sai.slice(0, 15).forEach(s => console.log('  ' + s)); }
console.log(`\n${SO_CA} sổ giả: ${dat} đạt, ${sai.length} sai`);
process.exit(sai.length ? 1 : 0);
