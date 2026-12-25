/* ============================================================
   DALI - Phần mềm kế toán
   db.js — Lớp dữ liệu (lưu trong localStorage của trình duyệt)
   ============================================================ */

const PW = {
  KEY: 'PARTY_WORLD_DB_V1',
  WS_KEY: 'DALI_WS',          // cơ sở đang chọn (lưu localStorage để F5 giữ nguyên)
  WS_LIST_KEY: 'DALI_WS_LIST',// danh sách cơ sở (chỉ dùng ở chế độ offline)
  ws: 1,                      // id CƠ SỞ KINH DOANH hiện tại (1 = dữ liệu gốc — tranh)
  workspaces: [{ id: 1, name: 'Cơ sở chính' }],
  wsListLoaded: false,        // đã tải được DANH SÁCH cơ sở thật chưa (chống reset nhầm khi lỗi tạm)
  data: null,
  mode: 'local',     // 'local' (localStorage) | 'server' (PHP+MySQL)
  user: null,        // người dùng đang đăng nhập (chế độ server)
  _version: 0,       // phiên bản dữ liệu (chống ghi đè)
  _saveTimer: null,
  _dirty: false,     // có thay đổi CHƯA lưu-xong-server không (gate beacon beforeunload)
};

// Cơ sở đã chọn (đọc TRƯỚC khi load để nạp đúng sổ). Sai/không hợp lệ -> về cơ sở 1.
try { const _w = parseInt(localStorage.getItem(PW.WS_KEY) || '1', 10); if (_w >= 1 && _w <= 9999) PW.ws = _w; } catch (e) {}
// Khóa localStorage theo cơ sở: cơ sở 1 giữ NGUYÊN khóa cũ (không ảnh hưởng dữ liệu offline hiện có).
PW.localKey = function () { return PW.ws === 1 ? PW.KEY : PW.KEY + '__ws' + PW.ws; };

/* ---------- Chuẩn hóa cấu trúc dữ liệu ---------- */
PW._normalize = function () {
  const tables = ['products', 'customers', 'suppliers', 'cashAccounts',
    'receipts', 'payments', 'salesInvoices', 'purchases',
    'quotations', 'salesOrders', 'salesReturns', 'salesDiscounts',
    'purchaseOrders', 'purchaseReturns', 'purchaseDiscounts',
    'employees', 'productGroups', 'units', 'warehouses', 'expenseItems', 'paymentTerms', 'partnerGroups',
    'payrolls', 'productionOrders', 'channels', 'stockAdjustments', 'productivityEntries', 'productAliases', 'taxInvoices', 'activityLog', 'cashCounts',
    'capitalMembers', 'capitalContributions', 'capitalWithdrawals', 'profitShares', 'fixedAssets',
    'taxReturns'];
  tables.forEach(t => { if (!PW.data[t]) PW.data[t] = []; });
  if (!PW.data.meta) PW.data.meta = { companyName: 'DALI', counters: {} };
  if (!PW.data.meta.counters) PW.data.meta.counters = {};

  // (1 lần) Đảm bảo có sẵn nhóm NVL theo kích thước người dùng yêu cầu
  if (!PW.data.meta.seededNvlGroups) {
    ['20x20', '30x30', '37.5'].forEach(sz => {
      const nm = 'Nguyên vật liệu ' + sz;
      if (!PW.data.productGroups.some(g => (g.name || '').trim().toLowerCase() === nm.toLowerCase()))
        PW.data.productGroups.push({ id: PW.uid(), name: nm, kind: 'nvl' });
    });
    PW.data.meta.seededNvlGroups = true;
  }

  // (1 lần) Bổ sung các đơn vị tính thường gặp vào danh mục, để ô "Đơn vị" chọn
  // được từ danh sách thay vì gõ tay mỗi lần (gõ tay dễ ra "Kg"/"kg"/"KG" lẫn lộn).
  // Có Cuộn và Kg vì nhựa in 3D bán theo cuộn/cân. Tên đã có thì bỏ qua, không trùng.
  // Dùng SỐ PHIÊN BẢN chứ không phải cờ true/false: sau này muốn bổ sung đơn vị
  // chỉ cần thêm vào danh sách rồi tăng DON_VI_CHUAN_V, sổ cũ tự nhận phần thiếu.
  // Cờ boolean thì lần sau không chạy lại được nữa.
  const DON_VI_CHUAN = ['Cái', 'Chiếc', 'Bộ', 'Set', 'Cặp', 'Đôi', 'Hộp', 'Gói', 'Túi', 'Thùng', 'Khay',
    'Cuộn', 'Kg', 'Gam', 'Tấn', 'Mét', 'Cây', 'Tấm', 'Lít', 'Chai', 'Can', 'Ream',
    'Lần', 'Giờ', 'Ngày', 'Tháng', 'Năm', 'Suất', 'm2', 'm3'];
  const DON_VI_CHUAN_V = 2;
  if (Number(PW.data.meta.donViChuanV || 0) < DON_VI_CHUAN_V) {
    DON_VI_CHUAN.forEach(n => {
      if (!PW.data.units.some(u => (u.name || '').trim().toLowerCase() === n.toLowerCase()))
        PW.data.units.push({ id: PW.uid(), name: n });
    });
    PW.data.meta.donViChuanV = DON_VI_CHUAN_V;
    delete PW.data.meta.seededDonViChuan;   // cờ cũ, không dùng nữa
  }

  // (1 lần) Tách Nhóm hàng khỏi Tính chất: nếu nhóm trống hoặc chỉ lặp lại tên tính chất
  // -> đặt nhóm theo kích thước phát hiện trong tên (NVL: "Nguyên vật liệu 20x20", TP: "20x20").
  if (!PW.data.meta.migratedSizeGroups) {
    const kindLabel = { hanghoa: 'Hàng hóa', dichvu: 'Dịch vụ', nvl: 'Nguyên vật liệu', thanhpham: 'Thành phẩm', ccdc: 'Công cụ dụng cụ', combo: 'Combo' };
    (PW.data.products || []).forEach(p => {
      const g = (p.group || '').trim();
      const echoesKind = !g || g.toLowerCase() === (kindLabel[p.kind] || '').toLowerCase();
      if (!echoesKind) return;                       // giữ nguyên nhóm tùy chỉnh có ý nghĩa
      const sz = PW.detectSize((p.code || '') + ' ' + p.name);
      if (!sz) return;
      p.group = (p.kind === 'nvl' ? 'Nguyên vật liệu ' : '') + sz;
    });
    PW.data.meta.migratedSizeGroups = true;
  }
};

// Phát hiện kích thước trong tên/mã hàng: "20x20", "20×20", "37.5", "40x50", "1m52"...
PW.detectSize = function (s) {
  s = String(s || '');
  let m = s.match(/(\d{1,3}(?:[.,]\d+)?)\s*[x×]\s*(\d{1,3}(?:[.,]\d+)?)/i);   // 20x20 / 40×50
  if (m) return m[1].replace(',', '.') + 'x' + m[2].replace(',', '.');
  m = s.match(/(\d{1,2})\s*m\s*(\d{1,2})\b/i);                                 // 1m52
  if (m) return m[1] + 'm' + m[2];
  m = s.match(/(?:^|[\s_\-])(\d{2,3}[.,]\d+)(?:$|[\s_\-])/);                   // 37.5 đứng riêng
  if (m) return m[1].replace(',', '.');
  return '';
};

/* ---------- Gọi API server ---------- */
PW.api = async function (path, opts) {
  const res = await fetch('api/' + path, Object.assign({
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
  }, opts));
  let data = null;
  try { data = await res.json(); } catch (e) {}
  return { status: res.status, data };
};

/* ---------- Phát hiện chế độ: có server PHP hay không ---------- */
PW.detectSession = async function () {
  try {
    const r = await PW.api('auth.php?action=me');
    if (r.status === 200 && r.data && 'user' in r.data) {
      PW.mode = 'server';
      PW.user = r.data.user;       // null nếu chưa đăng nhập
      return { server: true, user: r.data.user };
    }
  } catch (e) {}
  PW.mode = 'local';               // không có PHP -> chạy offline như cũ
  return { server: false, user: null };
};

/* ---------- Nạp dữ liệu ---------- */
PW.load = async function () {
  // Dữ liệu mẫu (xưởng tranh) CHỈ dành cho chế độ offline: mở thử app trên trình
  // duyệt thì cần sẵn số liệu để bấm thử. BẢN CÀI THẬT trên máy chủ phải bắt đầu
  // bằng SỔ TRỐNG — trước đây sổ số 1 của mọi bản cài mới đều bị nạp nguyên bộ
  // tranh mẫu (khách "Shop Tranh Hồng Hà", tồn quỹ 35 triệu, 3 nhân viên...),
  // chủ sổ mới mở ra tưởng có người nhập nhầm vào sổ của mình.
  const seedFor = () => {
    const w = (PW.workspaces || []).find(x => x.id === PW.ws);
    if (PW.mode !== 'server' && PW.ws === 1) return PW.seed();
    return PW.seedEmpty(w ? w.name : '');   // đặt companyName = tên cơ sở -> hóa đơn/báo cáo hiển thị đúng
  };
  if (PW.mode === 'server') {
    const r = await PW.api('data.php?action=get&ws=' + PW.ws);
    if (r.status === 200 && r.data) {
      PW._version = r.data.version || 0;
      if (r.data.data) {
        PW.data = r.data.data;
        PW._normalize();
        return PW.data;
      }
    }
    // Cơ sở chưa có dữ liệu -> tạo sổ (mẫu cho cơ sở 1, trống cho cơ sở mới) rồi lưu lên
    PW.data = seedFor();
    PW._normalize();
    await PW.saveNow();
    return PW.data;
  }
  // ----- Chế độ offline (localStorage), theo từng cơ sở -----
  const raw = localStorage.getItem(PW.localKey());
  if (raw) {
    try { PW.data = JSON.parse(raw); }
    catch (e) { console.error('Lỗi đọc dữ liệu, tạo mới', e); PW.data = seedFor(); }
  } else {
    PW.data = seedFor();
  }
  PW._normalize();
  return PW.data;
};

/* ---------- Lưu dữ liệu ---------- */
PW.save = function (force) {
  if (PW.mode === 'server') {
    // Gộp nhiều thay đổi liên tiếp, lưu sau 600ms
    PW._dirty = true;   // có thay đổi chưa lưu-xong -> beacon beforeunload sẽ lưu nốt nếu đóng tab
    clearTimeout(PW._saveTimer);
    PW._saveTimer = setTimeout(() => { PW.saveNow(force); }, 600);
    return;
  }
  localStorage.setItem(PW.localKey(), JSON.stringify(PW.data));
};

// Lưu ngay lên server (chế độ server). force=true -> bỏ qua lớp chắn mất dữ liệu (chỉ dùng cho xóa/khôi phục có xác nhận)
PW.saveNow = async function (force) {
  if (PW.mode !== 'server') return;
  clearTimeout(PW._saveTimer);
  PW._saveTimer = null;   // không còn thay đổi chờ lưu -> beacon beforeunload chỉ bắn khi THỰC SỰ đang chờ
  const r = await PW.api('data.php?action=save', {
    method: 'POST',
    body: JSON.stringify({ data: PW.data, version: PW._version, force: !!force, ws: PW.ws }),
  });
  if (r.status === 200 && r.data && r.data.ok) {
    PW._version = r.data.version;
    PW._dirty = false;   // đã lưu thành công lên server -> hết thay đổi chờ
  } else if (r.status === 409 && r.data && r.data.error === 'data_loss_guard') {
    // Server chặn vì bản mới làm mất nhiều dữ liệu. Lúc này PW.data trên máy đang LỆCH (chưa lưu được);
    // mọi lần lưu sau cũng sẽ bị chặn -> TẢI LẠI để đồng bộ về bản tốt trên máy chủ (tránh kẹt + RAM hỏng).
    if (typeof U !== 'undefined') U.toast((r.data.message || 'Lưu bị chặn để tránh mất dữ liệu.') + ' Đang tải lại bản trên máy chủ...', 'error');
    setTimeout(() => location.reload(), 3000);
  } else if (r.status === 409) {
    // Người khác vừa cập nhật -> tải lại để tránh mất dữ liệu
    if (typeof U !== 'undefined') U.toast('Dữ liệu vừa được người khác cập nhật, đang tải lại...', 'error');
    setTimeout(() => location.reload(), 1500);
  } else if (r.status === 403) {
    // Không đủ quyền sửa một số phần dữ liệu -> KHÔNG reload (giữ nguyên màn hình)
    const secs = (r.data && r.data.sections) ? r.data.sections.join(', ') : '';
    if (typeof U !== 'undefined')
      U.toast('Không đủ quyền lưu thay đổi' + (secs ? ' (mục: ' + secs + ')' : '') + '. Liên hệ kế toán/admin.', 'error');
  } else if (r.status === 401) {
    location.reload();
  } else if (typeof U !== 'undefined') {
    U.toast('Lỗi lưu dữ liệu lên server', 'error');
  }
  return r;
};

/* ---------- Sinh mã / id ---------- */
PW.uid = function () {
  return 'id' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
};

/* ---------- Nhật ký hoạt động (audit log) ---------- */
// Người thực hiện: server -> tên người đăng nhập; offline -> tên thiết bị (Cài đặt) hoặc 'offline'
PW.currentActor = function () {
  if (PW.mode === 'server' && PW.user) return PW.user.fullname || PW.user.username;
  return (PW.data && PW.data.meta && PW.data.meta.deviceName) || 'offline';
};
PW.ACT_LOG_MAX = 2000;
// action: 'create'|'update'|'delete'; entity: mã loại; name: mã/tên chứng từ; detail: mô tả ngắn.
// KHÔNG tự gọi PW.save() — để caller lưu chung 1 lượt (log là 1 phần của PW.data).
PW.logActivity = function (action, entity, name, detail) {
  try {
    if (!PW.data.activityLog) PW.data.activityLog = [];
    PW.data.activityLog.push({
      id: PW.uid(),
      ts: new Date().toISOString(),
      actor: PW.currentActor(),
      role: (PW.user && PW.user.role) || (PW.mode === 'server' ? '' : 'offline'),
      action: action, entity: entity, name: name || '', detail: detail || '',
    });
    if (PW.data.activityLog.length > PW.ACT_LOG_MAX)
      PW.data.activityLog.splice(0, PW.data.activityLog.length - PW.ACT_LOG_MAX);
  } catch (e) { /* không được làm vỡ luồng lưu chính */ }
};

// Số lớn nhất đang dùng của 1 tiền tố (quét MỌI bảng có .code = prefix+số) -> chống trùng kể cả khi counter lệch
PW._maxCodeNum = function (prefix) {
  let max = 0;
  const re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '0*(\\d+)$');
  Object.keys(PW.data).forEach(k => {
    const arr = PW.data[k];
    if (!Array.isArray(arr)) return;
    arr.forEach(x => { if (x && typeof x.code === 'string') { const m = x.code.match(re); if (m) { const n = +m[1]; if (n > max) max = n; } } });
  });
  return max;
};
PW.nextCode = function (prefix) {
  const c = PW.data.meta.counters;
  let n = (c[prefix] || 0) + 1;
  const mx = PW._maxCodeNum(prefix);   // nếu đã có mã >= n (counter lệch) -> nhảy qua max để KHÔNG trùng
  if (mx >= n) n = mx + 1;
  c[prefix] = n;
  PW.save();
  return prefix + String(n).padStart(5, '0');
};

/* ---------- Truy vấn nhanh ---------- */
PW.product = id => PW.data.products.find(p => p.id === id);
PW.customer = id => PW.data.customers.find(c => c.id === id);
PW.supplier = id => PW.data.suppliers.find(s => s.id === id);
PW.account = id => PW.data.cashAccounts.find(a => a.id === id);
PW.salesInvoice = id => PW.data.salesInvoices.find(si => si.id === id);

// Phần "đã thu" của hóa đơn ĐƯỢC tính là DÒNG TIỀN VÀO QUỸ qua chính hóa đơn (không qua phiếu thu).
// si.paid = tiền trả ngay trên form (cũ) + tiền thu qua phiếu-thu-gắn-hóa-đơn (si.paidViaReceipt).
// Tiền thu qua phiếu thu đã vào quỹ qua receipts[] -> phải trừ ra để KHÔNG cộng đôi vào quỹ/dòng tiền.
// Hóa đơn cũ không có paidViaReceipt (undefined -> 0) => invoiceCashPaid === si.paid như trước (an toàn ngược).
PW.invoiceCashPaid = function (si) {
  return Number(si.paid || 0) - Number(si.paidViaReceipt || 0);
};

/* ---------- Tính toán số dư / công nợ / tồn kho ---------- */

// Tồn kho hiện tại của 1 sản phẩm
// Tính chất hàng hóa: hanghoa | dichvu | nvl | thanhpham | ccdc | combo
PW.productKind = p => (p && p.kind) || 'hanghoa';
// Có theo dõi tồn kho không? Dịch vụ: không. Combo: tồn suy từ thành phần (xử lý riêng).
PW.isStocked = p => !!p && p.kind !== 'dichvu' && p.kind !== 'combo';
// Giá mua BÌNH QUÂN của 1 hàng (theo các phiếu nhập, có thể giới hạn khoảng ngày)
PW.avgPurchaseCost = function (productId, from, to) {
  let qty = 0, val = 0;
  PW.data.purchases.forEach(pu => {
    if (from && pu.date < from) return;
    if (to && pu.date > to) return;
    pu.items.forEach(it => { if (it.productId === productId) { qty += Number(it.qty); val += Number(it.qty) * Number(it.cost || 0); } });
  });
  return qty > 0 ? val / qty : 0;
};
// Giá vốn 1 đơn vị (dùng thống nhất): combo -> tổng thành phần; có giá vốn nhập tay -> dùng;
// NVL/hàng để trống giá vốn -> lấy BÌNH QUÂN giá mua (tới ngày 'to' nếu có).
PW.unitCost = function (p, to) {
  if (!p) return 0;
  if (p.kind === 'combo') return PW.comboCost(p, to);
  if (Number(p.cost) > 0) return Number(p.cost);
  return PW.avgPurchaseCost(p.id, null, to);
};
// Giá vốn 1 combo = tổng giá vốn các thành phần × số lượng
PW.comboCost = function (p, to) {
  if (!p || !p.components || !p.components.length) return Number(p ? (p.cost || 0) : 0);
  return p.components.reduce((s, c) => { const m = PW.product(c.productId); return s + Number(c.qty || 0) * PW.unitCost(m, to); }, 0);
};

// Tồn kho. asOf (yyyy-mm-dd, tùy chọn) -> chỉ tính chứng từ có date <= asOf (tồn TẠI thời điểm đó).
PW.stockOf = function (productId, asOf) {
  const p = PW.product(productId);
  if (!p) return 0;
  const ok = d => !asOf || (d || '') <= asOf;   // lọc theo mốc thời gian
  // Dịch vụ: không có tồn kho
  if (p.kind === 'dichvu') return 0;
  // Combo: tồn = số bộ tối đa lắp được từ thành phần
  if (p.kind === 'combo') {
    if (!p.components || !p.components.length) return 0;
    let n = Infinity;
    p.components.forEach(c => { const cq = Number(c.qty || 0); if (cq > 0) n = Math.min(n, Math.floor(PW.stockOf(c.productId, asOf) / cq)); });
    return n === Infinity ? 0 : n;
  }
  let qty = Number(p.openingStock || 0);
  // Các combo CÓ CHỨA hàng này: { id combo: [số lượng trong 1 bộ] }. Lọc sẵn một lần, KHÔNG dò
  // PW.product() cho từng dòng hóa đơn: sổ 490 hóa đơn × 855 mã thì cách cũ mất hơn một phút mỗi lần
  // mở Tổng quan, trang đứng hình. Cố ý không lưu đệm giữa các lần gọi, để không bao giờ ra tồn cũ.
  const trongCombo = new Map();
  PW.data.products.forEach(x => {
    if (x.kind !== 'combo' || !x.components || x.id === productId || trongCombo.has(x.id)) return;
    const sl = x.components.filter(c => c.productId === productId).map(c => Number(c.qty || 0));
    if (sl.length && PW.product(x.id) === x) trongCombo.set(x.id, sl);
  });
  PW.data.purchases.forEach(pu => {
    if (!ok(pu.date)) return;
    pu.items.forEach(it => { if (it.productId === productId) qty += Number(it.qty); });
  });
  PW.data.salesInvoices.forEach(si => {
    if (!ok(si.date)) return;
    si.items.forEach(it => {
      if (it.productId === productId) qty -= Number(it.qty);
      // Bán combo -> trừ kho từng thành phần
      else if (trongCombo.size && trongCombo.has(it.productId))
        trongCombo.get(it.productId).forEach(n => { qty -= n * Number(it.qty); });
    });
  });
  // Trả lại hàng bán -> hàng nhập lại kho (BỎ QUA phiếu "thất lạc" noRestock: hàng không về)
  PW.data.salesReturns.forEach(sr => {
    if (sr.noRestock || !ok(sr.date)) return;
    sr.items.forEach(it => {
      if (it.productId === productId) qty += Number(it.qty);
      else if (trongCombo.size && trongCombo.has(it.productId))
        trongCombo.get(it.productId).forEach(n => { qty += n * Number(it.qty); });
    });
  });
  // Trả lại hàng mua -> xuất khỏi kho trả nhà cung cấp
  PW.data.purchaseReturns.forEach(pr => {
    if (!ok(pr.date)) return;
    pr.items.forEach(it => { if (it.productId === productId) qty -= Number(it.qty); });
  });
  // Sản xuất: thành phẩm nhập kho (+), NVL tiêu hao (-)
  PW.data.productionOrders.forEach(po => {
    if (!ok(po.date)) return;
    if (po.productId === productId) qty += Number(po.qty);
    (po.materials || []).forEach(m => { if (m.productId === productId) qty -= Number(m.qty); });
  });
  // Điều chỉnh kiểm kê (delta + hoặc -)
  PW.data.stockAdjustments.forEach(ad => {
    if (!ok(ad.date)) return;
    (ad.items || []).forEach(it => { if (it.productId === productId) qty += Number(it.delta || 0); });
  });
  return qty;
};

// Danh sách hàng dưới mức tồn tối thiểu
PW.stockBelowMin = function () {
  return PW.data.products
    .filter(p => p.kind !== 'dichvu' && Number(p.minStock || 0) > 0 && PW.stockOf(p.id) < Number(p.minStock))
    .map(p => ({ p, stock: PW.stockOf(p.id), min: Number(p.minStock) }));
};

// Thuế GTGT đầu ra / đầu vào trong khoảng
PW.vatOutput = function (from, to) {
  return PW.data.salesInvoices.filter(si => (!from || si.date >= from) && (!to || si.date <= to))
    .reduce((s, si) => s + Math.round(PW.invoiceTotal(si) * Number(si.vatRate || 0) / 100), 0);
};
PW.vatInput = function (from, to) {
  return PW.data.purchases.filter(pu => (!from || pu.date >= from) && (!to || pu.date <= to))
    .reduce((s, pu) => s + Math.round(PW.purchaseTotal(pu) * Number(pu.vatRate || 0) / 100), 0);
};

// Hoa hồng CTV của 1 khách trong khoảng
PW.commissionOf = function (customer, from, to) {
  const pct = Number(customer.commissionPercent || 0);
  if (pct <= 0) return 0;
  const rev = PW.data.salesInvoices
    .filter(si => si.customerId === customer.id && (!from || si.date >= from) && (!to || si.date <= to))
    .reduce((s, si) => s + PW.invoiceTotal(si), 0);
  return Math.round(rev * pct / 100);
};

// Thống kê 1 khách hàng (cho CRM): tổng mua, số đơn, lần mua cuối
PW.customerStats = function (customerId) {
  const invs = PW.data.salesInvoices.filter(si => si.customerId === customerId);
  let total = 0, last = '';
  invs.forEach(si => { total += PW.invoiceTotal(si); if (si.date > last) last = si.date; });
  return { total, count: invs.length, last };
};

// Giá vốn NVL theo định mức (BOM) cho 1 thành phẩm
PW.bomMaterialCost = function (product) {
  return (product.bom || []).reduce((s, b) => {
    const p = PW.product(b.materialId);
    return s + Number(b.qty) * PW.unitCost(p);
  }, 0);
};
// Giá thành 1 đơn vị của 1 lệnh sản xuất = (NVL + công + chi phí khác) / số lượng
/* Tiền nguyên vật liệu của một lệnh sản xuất.
   Mỗi dòng có thể TỰ GHI ĐƠN GIÁ (m.cost) — dùng khi lô này mua giá khác với giá
   vốn đang khai ở danh mục, hoặc khi mặt hàng chưa có giá vốn (bằng 0). Dòng nào
   không ghi thì vẫn lấy giá vốn của sản phẩm như trước, nên lệnh cũ không đổi số. */
PW.productionMaterialCost = function (po) {
  return (po.materials || []).reduce((s, m) => {
    const dg = (m.cost != null && m.cost !== '') ? Number(m.cost) : PW.unitCost(PW.product(m.productId), po.date);
    return s + Number(m.qty || 0) * (Number(dg) || 0);
  }, 0);
};
PW.productionTotalCost = function (po) {
  return PW.productionMaterialCost(po) + Number(po.laborCost || 0) + Number(po.otherCost || 0);
};
PW.productionUnitCost = function (po) {
  const total = PW.productionTotalCost(po);
  return Number(po.qty) > 0 ? total / Number(po.qty) : 0;
};

// Tổng giá trị 1 phiếu trả lại hàng bán (theo giá bán)
PW.returnTotal = function (sr) {
  return sr.items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.price || 0), 0);
};
// Tổng giá trị 1 phiếu trả lại hàng mua (theo giá nhập)
PW.purchaseReturnTotal = function (pr) {
  return pr.items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.cost || 0), 0);
};
// Giá vốn hàng trả lại
PW.returnCost = function (sr) {
  return sr.items.reduce((s, it) => {
    const p = PW.product(it.productId);
    return s + Number(it.qty) * PW.unitCost(p, sr.date);
  }, 0);
};

// Tổng tiền 1 hóa đơn bán
PW.invoiceTotal = function (si) {
  const sub = si.items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.price || 0), 0);
  return sub - Number(si.discount || 0);
};

// ----- Kênh bán & phí sàn -----
PW.channel = id => PW.data.channels.find(c => c.id === id);
PW.invoiceFees = si => Number(si.platformFee || 0) + Number(si.shippingFee || 0); // phí sàn + phí ship
PW.invoiceNet = si => PW.invoiceGrand(si) - PW.invoiceFees(si);                  // thực nhận sau phí (KH trả gồm thuế, trừ phí)
PW.channelPrice = function (product, channelId) {
  if (product && product.channelPrices && channelId &&
      product.channelPrices[channelId] != null && product.channelPrices[channelId] !== '') {
    return Number(product.channelPrices[channelId]);
  }
  return product ? Number(product.price || 0) : 0;
};
// Tổng phí sàn + vận chuyển (chi phí bán hàng) trong khoảng
PW.sellingFees = function (from, to) {
  return PW.data.salesInvoices
    .filter(si => (!from || si.date >= from) && (!to || si.date <= to))
    .reduce((s, si) => s + PW.invoiceFees(si), 0);
};

// Tổng tiền 1 phiếu nhập mua
PW.purchaseTotal = function (pu) {
  return pu.items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.cost || 0), 0);
};

/* ---------- Tiền có THUẾ (khách/NCC trả gồm thuế) — dùng cho TỔNG phải thu/trả, công nợ ----------
   Lưu ý: DOANH THU (revenue) vẫn dùng invoiceTotal (TRƯỚC thuế) — thuế GTGT là khoản phải nộp, không phải doanh thu. */
PW.invoiceVat = si => Math.round(PW.invoiceTotal(si) * Number(si.vatRate || 0) / 100);
PW.purchaseVat = pu => Math.round(PW.purchaseTotal(pu) * Number(pu.vatRate || 0) / 100);
PW.invoiceGrand = si => PW.invoiceTotal(si) + PW.invoiceVat(si);     // tổng KH phải trả
PW.purchaseGrand = pu => PW.purchaseTotal(pu) + PW.purchaseVat(pu);  // tổng phải trả NCC
// Trả lại: kế thừa thuế từ hóa đơn/phiếu nhập gốc (nếu có gắn) để bù trừ công nợ khớp gồm thuế
PW.returnGrand = function (sr) {
  const base = PW.returnTotal(sr);
  const inv = sr.invoiceId && PW.data.salesInvoices.find(x => x.id === sr.invoiceId);
  const rate = inv ? Number(inv.vatRate || 0) : Number(sr.vatRate || 0);
  return base + Math.round(base * rate / 100);
};
PW.purchaseReturnGrand = function (pr) {
  const base = PW.purchaseReturnTotal(pr);
  const pu = (pr.purchaseId || pr.invoiceId) && PW.data.purchases.find(x => x.id === (pr.purchaseId || pr.invoiceId));
  const rate = pu ? Number(pu.vatRate || 0) : Number(pr.vatRate || 0);
  return base + Math.round(base * rate / 100);
};
// Giảm giá: số tiền nhập là TRƯỚC thuế; trừ công nợ thì GỒM thuế (kế thừa từ HĐ/PN gốc nếu có gắn)
PW.discountGrand = function (g) {
  const amt = Number(g.amount || 0);
  const src = (g.invoiceId && (PW.data.salesInvoices.find(x => x.id === g.invoiceId) || PW.data.purchases.find(x => x.id === g.invoiceId)))
    || (g.purchaseId && PW.data.purchases.find(x => x.id === g.purchaseId));
  const rate = src ? Number(src.vatRate || 0) : Number(g.vatRate || 0);
  return amt + Math.round(amt * rate / 100);
};

// Số dư tài khoản tiền
PW.accountBalance = function (accountId) {
  const a = PW.account(accountId);
  if (!a) return 0;
  let bal = Number(a.opening || 0);
  PW.data.receipts.forEach(r => { if (r.accountId === accountId) bal += Number(r.amount); });
  PW.data.payments.forEach(p => { if (p.accountId === accountId) bal -= Number(p.amount); });
  PW.data.salesInvoices.forEach(si => {
    if (si.paidAccountId === accountId) bal += PW.invoiceCashPaid(si);   // trừ phần thu qua phiếu thu (đã vào quỹ qua receipts)
  });
  PW.data.purchases.forEach(pu => {
    if (pu.paidAccountId === accountId) bal -= Number(pu.paid || 0);
  });
  return bal;
};

PW.totalCash = function () {
  return PW.data.cashAccounts.reduce((s, a) => s + PW.accountBalance(a.id), 0);
};

// Tổng số dư đầu kỳ của tất cả tài khoản tiền
PW.openingCash = function () {
  return PW.data.cashAccounts.reduce((s, a) => s + Number(a.opening || 0), 0);
};

// Tiền THU vào trong khoảng (phiếu thu + tiền thu từ bán hàng)
PW.cashIn = function (fromYmd, toYmd) {
  const inR = d => (!fromYmd || d >= fromYmd) && (!toYmd || d <= toYmd);
  let s = 0;
  PW.data.receipts.forEach(r => { if (inR(r.date)) s += Number(r.amount); });
  PW.data.salesInvoices.forEach(si => { if (inR(si.date)) s += PW.invoiceCashPaid(si); });   // tránh cộng đôi với phiếu thu gắn HĐ
  return s;
};

// Tiền CHI ra trong khoảng (phiếu chi + tiền trả khi mua hàng)
PW.cashOut = function (fromYmd, toYmd) {
  const inR = d => (!fromYmd || d >= fromYmd) && (!toYmd || d <= toYmd);
  let s = 0;
  PW.data.payments.forEach(p => { if (inR(p.date)) s += Number(p.amount); });
  PW.data.purchases.forEach(pu => { if (inR(pu.date)) s += Number(pu.paid || 0); });
  return s;
};

// Số dư 1 tài khoản tiền TÍNH ĐẾN ngày (cắt theo ngày, dùng cho kiểm kê quỹ)
PW.balanceAsOf = function (accountId, toYmd) {
  const a = PW.account(accountId);
  if (!a) return 0;
  let bal = Number(a.opening || 0);
  const le = d => (!toYmd || d <= toYmd);
  PW.data.receipts.forEach(r => { if (r.accountId === accountId && le(r.date)) bal += Number(r.amount || 0); });
  PW.data.payments.forEach(p => { if (p.accountId === accountId && le(p.date)) bal -= Number(p.amount || 0); });
  PW.data.salesInvoices.forEach(si => { if (si.paidAccountId === accountId && le(si.date)) bal += PW.invoiceCashPaid(si); });   // tránh cộng đôi với phiếu thu gắn HĐ
  PW.data.purchases.forEach(pu => { if (pu.paidAccountId === accountId && le(pu.date)) bal -= Number(pu.paid || 0); });
  return bal;
};

// Còn phải thu của 1 hóa đơn = gồm thuế − đã thu − trả lại (gắn HĐ) − giảm giá (gắn HĐ)
PW.invoiceRemaining = function (si) {
  let rem = PW.invoiceGrand(si) - Number(si.paid || 0);
  PW.data.salesReturns.forEach(sr => { if (sr.invoiceId === si.id) rem -= PW.returnGrand(sr); });
  PW.data.salesDiscounts.forEach(g => { if (g.invoiceId === si.id) rem -= PW.discountGrand(g); });
  return rem;
};
// Còn phải trả của 1 phiếu nhập = gồm thuế − đã trả − trả lại (gắn PN) − giảm giá (gắn PN)
PW.purchaseRemaining = function (pu) {
  let rem = PW.purchaseGrand(pu) - Number(pu.paid || 0);
  PW.data.purchaseReturns.forEach(pr => { if ((pr.purchaseId || pr.invoiceId) === pu.id) rem -= PW.purchaseReturnGrand(pr); });
  PW.data.purchaseDiscounts.forEach(g => { if ((g.purchaseId || g.invoiceId) === pu.id) rem -= PW.discountGrand(g); });
  return rem;
};

// Khoản phải THU đến hạn trong khoảng (dự báo dòng tiền vào)
PW.dueReceivables = function (fromYmd, toYmd) {
  const inR = d => (!fromYmd || d >= fromYmd) && (!toYmd || d <= toYmd);
  const out = [];
  PW.data.salesInvoices.forEach(si => {
    const rem = PW.invoiceRemaining(si);
    if (rem <= 0) return;
    const due = si.dueDate || si.date;
    if (inR(due)) out.push({ party: PW.customer(si.customerId), code: si.code, due: due, remaining: rem });
  });
  return out.sort((a, b) => a.due < b.due ? -1 : 1);
};

// Khoản phải TRẢ đến hạn trong khoảng (dự báo dòng tiền ra)
PW.duePayables = function (fromYmd, toYmd) {
  const inR = d => (!fromYmd || d >= fromYmd) && (!toYmd || d <= toYmd);
  const out = [];
  PW.data.purchases.forEach(pu => {
    // Vật tư GÓP VỐN có paid = 0 nên purchaseRemaining ra nguyên giá trị lô hàng,
    // nhưng không ai nợ ai -> không được tính vào "phải trả đến hạn", kẻo dự báo
    // dòng tiền trừ khống và bật cảnh báo số dư âm sai.
    if (pu.isCapital) return;
    const rem = PW.purchaseRemaining(pu);
    if (rem <= 0) return;
    const due = pu.dueDate || pu.date;
    if (inR(due)) out.push({ party: PW.supplier(pu.supplierId), code: pu.code, due: due, remaining: rem });
  });
  return out.sort((a, b) => a.due < b.due ? -1 : 1);
};

// Công nợ phải thu của 1 khách hàng (dương = khách còn nợ mình)
PW.customerDebt = function (customerId) {
  const c = PW.customer(customerId);
  if (!c) return 0;
  let debt = Number(c.openingDebt || 0);
  PW.data.salesInvoices.forEach(si => {
    if (si.customerId === customerId) {
      debt += PW.invoiceGrand(si) - Number(si.paid || 0);   // gồm thuế GTGT
    }
  });
  // Phiếu thu gắn với khách hàng (thu nợ).
  // CHỈ trừ phiếu thu KHÔNG gắn hóa đơn (!r.invoiceId): phiếu thu thu-cho-1-hóa-đơn
  // đã được phản ánh qua si.paid ở trên (dòng debt += grand - paid) -> trừ thêm sẽ nhân đôi.
  // Phiếu thu CŨ (data cũ) không có thuộc tính invoiceId (undefined) nên vẫn được trừ như trước => an toàn ngược.
  PW.data.receipts.forEach(r => {
    if (r.isCapital || r.isAsset) return;   // cùng lý do như bên phải trả
    if (r.customerId === customerId && !r.invoiceId) debt -= Number(r.amount);
  });
  // Trả lại hàng bán -> giảm công nợ phải thu (gồm thuế theo HĐ gốc)
  PW.data.salesReturns.forEach(sr => {
    if (sr.customerId === customerId) debt -= PW.returnGrand(sr);
  });
  // Giảm giá hàng bán -> giảm công nợ phải thu (gồm thuế)
  PW.data.salesDiscounts.forEach(g => {
    if (g.customerId === customerId) debt -= PW.discountGrand(g);
  });
  return debt;
};

// Công nợ phải trả cho 1 nhà cung cấp
PW.supplierDebt = function (supplierId) {
  const s = PW.supplier(supplierId);
  if (!s) return 0;
  let debt = Number(s.openingDebt || 0);
  PW.data.purchases.forEach(pu => {
    if (pu.supplierId === supplierId) {
      debt += PW.purchaseGrand(pu) - Number(pu.paid || 0);   // gồm thuế GTGT
    }
  });
  PW.data.payments.forEach(p => {
    // Lớp chắn: phiếu chi rút vốn / chia lợi nhuận / mua tài sản vốn dĩ không gắn
    // nhà cung cấp. Nếu dữ liệu cũ hoặc ai đó lỡ gán NCC vào thì nó sẽ XÓA KHỐNG
    // công nợ phải trả -> chặn tại đây cho chắc.
    if (p.isCapital || p.isAsset) return;
    if (p.supplierId === supplierId) debt -= Number(p.amount);
  });
  // Trả lại hàng mua -> giảm công nợ phải trả (gồm thuế theo phiếu nhập gốc)
  PW.data.purchaseReturns.forEach(pr => {
    if (pr.supplierId === supplierId) debt -= PW.purchaseReturnGrand(pr);
  });
  // Giảm giá hàng mua -> giảm công nợ phải trả (gồm thuế)
  PW.data.purchaseDiscounts.forEach(g => {
    if (g.supplierId === supplierId) debt -= PW.discountGrand(g);
  });
  return debt;
};

PW.totalReceivable = function () {
  return PW.data.customers.reduce((s, c) => s + PW.customerDebt(c.id), 0);
};
PW.totalPayable = function () {
  return PW.data.suppliers.reduce((s, x) => s + PW.supplierDebt(x.id), 0);
};

// Tuổi nợ phải thu: quá hạn = công nợ còn lại của các hóa đơn đã quá hạn thanh toán
PW.agingReceivable = function (todayYmd) {
  const today = todayYmd || PW.todayStr();
  let overdue = 0;
  PW.data.salesInvoices.forEach(si => {
    const rem = PW.invoiceRemaining(si);
    if (rem > 0 && si.dueDate && si.dueDate < today) overdue += rem;
  });
  const total = PW.totalReceivable();
  overdue = Math.max(0, Math.min(overdue, total));
  return { total, overdue, current: Math.max(0, total - overdue) };
};

// Tuổi nợ phải trả
PW.agingPayable = function (todayYmd) {
  const today = todayYmd || PW.todayStr();
  let overdue = 0;
  PW.data.purchases.forEach(pu => {
    if (pu.isCapital) return;   // vật tư góp vốn không phải công nợ
    const rem = PW.purchaseRemaining(pu);
    if (rem > 0 && pu.dueDate && pu.dueDate < today) overdue += rem;
  });
  const total = PW.totalPayable();
  overdue = Math.max(0, Math.min(overdue, total));
  return { total, overdue, current: Math.max(0, total - overdue) };
};

PW.todayStr = function () {
  const d = new Date(), p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// Giá trị tồn kho (theo giá vốn). Dùng unitCost (NVL/giá vốn trống -> giá mua bình quân, khớp COGS);
// BỎ combo (giá trị đã tính ở thành phần -> tránh đếm trùng) và dịch vụ (không có tồn).
PW.inventoryValue = function () {
  return PW.data.products.reduce((s, p) => (p.kind === 'combo' || p.kind === 'dichvu') ? s : s + PW.stockOf(p.id) * PW.unitCost(p), 0);
};

// Doanh thu thuần trong khoảng (đã trừ trả lại & giảm giá hàng bán)
PW.revenue = function (fromYmd, toYmd) {
  const inRange = d => (!fromYmd || d >= fromYmd) && (!toYmd || d <= toYmd);
  let rev = PW.data.salesInvoices.filter(si => inRange(si.date))
    .reduce((s, si) => s + PW.invoiceTotal(si), 0);
  rev -= PW.data.salesReturns.filter(sr => inRange(sr.date))
    .reduce((s, sr) => s + PW.returnTotal(sr), 0);
  rev -= PW.data.salesDiscounts.filter(g => inRange(g.date))
    .reduce((s, g) => s + Number(g.amount), 0);
  // Thu nhập từ sổ Claude (phiếu thu có cờ isRevenue) -> tính là doanh thu
  rev += PW.data.receipts.filter(r => r.isRevenue && inRange(r.date))
    .reduce((s, r) => s + Number(r.amount), 0);
  return rev;
};

// Giá vốn hàng bán trong khoảng (đã trừ giá vốn hàng trả lại)
PW.cogs = function (fromYmd, toYmd) {
  const inRange = d => (!fromYmd || d >= fromYmd) && (!toYmd || d <= toYmd);
  let total = 0;
  PW.data.salesInvoices.filter(si => inRange(si.date))
    .forEach(si => si.items.forEach(it => {
      const p = PW.product(it.productId);
      total += Number(it.qty) * PW.unitCost(p, si.date);
    }));
  // Phiếu "thất lạc" (noRestock): hàng không về kho -> KHÔNG hoàn giá vốn (giữ làm tổn thất)
  total -= PW.data.salesReturns.filter(sr => inRange(sr.date) && !sr.noRestock)
    .reduce((s, sr) => s + PW.returnCost(sr), 0);
  return total;
};

// Chi phí (phiếu chi không gắn NCC = chi phí hoạt động)
/* ---------- TÀI SẢN CỐ ĐỊNH & KHẤU HAO ----------
   Mua máy 150 triệu không phải là chi phí của tháng đó: máy dùng nhiều năm nên
   giá trị phải rải đều ra từng tháng (khấu hao đường thẳng). Ghi thẳng vào chi
   phí thì tháng mua sổ báo lỗ nặng, các tháng sau lại lãi ảo — mà lợi nhuận
   chính là cơ sở chia lãi cho các thành viên góp vốn, nên sai là sai tiền thật.
   Khung thời gian trích theo Thông tư 45/2013/TT-BTC (máy móc thiết bị: 3–15 năm). */
PW._thangSo = ymd => { const [y, m] = String(ymd || '').split('-').map(Number); return (y || 0) * 12 + ((m || 1) - 1); };
/* Tháng hiện tại. Khấu hao KHÔNG được vượt quá tháng này: hỏi báo cáo "cả năm
   2026" vào giữa tháng 10 mà đã trừ khấu hao tháng 11, 12 là tính chi phí chưa
   phát sinh -> lợi nhuận bị kéo xuống oan, mà lợi nhuận là cơ sở chia lãi cho
   các thành viên góp vốn. */
PW._thangNay = () => { const d = new Date(); return d.getFullYear() * 12 + d.getMonth(); };

// Mức khấu hao MỖI THÁNG của một tài sản
PW.assetDepMonthly = function (a) {
  const nam = Number(a.years || 0);
  if (!(nam > 0)) return 0;
  const con = Math.max(0, Number(a.cost || 0) - Number(a.salvage || 0));
  return con / (nam * 12);
};

/* Khấu hao phát sinh trong khoảng [from, to]. Bỏ trống from = từ lúc mua
   -> dùng luôn hàm này để tính khấu hao LŨY KẾ, khỏi hai công thức lệch nhau. */
PW.depreciation = function (fromYmd, toYmd) {
  const mFrom = fromYmd ? PW._thangSo(fromYmd) : -1e9;
  const mTo = Math.min(toYmd ? PW._thangSo(toYmd) : 1e9, PW._thangNay());
  return (PW.data.fixedAssets || []).reduce((s, a) => {
    if (!a.date || !(Number(a.cost) > 0)) return s;
    const dau = PW._thangSo(a.date);                       // trích từ tháng đưa vào sử dụng
    let het = dau + Math.round(Number(a.years || 0) * 12) - 1;
    if (a.disposed && a.disposedDate) het = Math.min(het, PW._thangSo(a.disposedDate));
    const n = Math.max(0, Math.min(het, mTo) - Math.max(dau, mFrom) + 1);
    return s + n * PW.assetDepMonthly(a);
  }, 0);
};
PW.assetAccumDep = (a, toYmd) => {
  const mTo = Math.min(toYmd ? PW._thangSo(toYmd) : 1e9, PW._thangNay());
  const dau = PW._thangSo(a.date);
  let het = dau + Math.round(Number(a.years || 0) * 12) - 1;
  if (a.disposed && a.disposedDate) het = Math.min(het, PW._thangSo(a.disposedDate));
  const n = Math.max(0, Math.min(het, mTo) - dau + 1);
  return Math.round(n * PW.assetDepMonthly(a));
};
// Giá trị còn lại trên sổ
PW.assetBookValue = (a, toYmd) => Math.max(Number(a.salvage || 0), Number(a.cost || 0) - PW.assetAccumDep(a, toYmd));
// Tổng giá trị còn lại của các tài sản chưa thanh lý — dùng cho bảng cân đối
PW.totalFixedAssets = function (toYmd) {
  return (PW.data.fixedAssets || []).reduce((s, a) => {
    if (a.disposed && a.disposedDate && (!toYmd || a.disposedDate <= toYmd)) return s;
    return s + PW.assetBookValue(a, toYmd);
  }, 0);
};

/* Lãi/lỗ khi thanh lý tài sản: bán được bao nhiêu so với giá trị CÒN LẠI trên sổ.
   Bán 80 triệu một cái máy còn 87 triệu là LỖ 7 triệu — khoản lỗ đó phải vào lãi
   lỗ, nếu không thì chia lãi cho thành viên góp vốn trên một con số lợi nhuận
   cao hơn thực tế. Bán được giá thì ngược lại, là khoản lãi. */
PW.assetDisposalPL = function (fromYmd, toYmd) {
  return (PW.data.fixedAssets || []).reduce((s, a) => {
    if (!a.disposed || !a.disposedDate) return s;
    if (fromYmd && a.disposedDate < fromYmd) return s;
    if (toYmd && a.disposedDate > toYmd) return s;
    // Giá trị còn lại TẠI LÚC thanh lý (đã gồm phần khấu hao của chính tháng đó)
    const conLai = Math.max(Number(a.salvage || 0), Number(a.cost || 0) - PW.assetAccumDep(a, a.disposedDate));
    return s + (Number(a.disposedAmount || 0) - conLai);
  }, 0);
};

// Phiếu chi có isCapital (rút vốn / chia lợi nhuận) là giao dịch VỐN, còn isAsset
// (mua tài sản cố định) là bỏ tiền ĐỔI LẤY TÀI SẢN — cả hai đều KHÔNG phải chi phí
// hoạt động, phải loại ra kẻo lợi nhuận bị trừ oan. Riêng tài sản thì phần giá trị
// hao mòn được đưa vào chi phí dần qua khấu hao bên dưới.
PW.expenses = function (fromYmd, toYmd) {
  const tienMat = PW.data.payments
    .filter(p => !p.supplierId && !p.isCapital && !p.isAsset)
    .filter(p => (!fromYmd || p.date >= fromYmd) && (!toYmd || p.date <= toYmd))
    .reduce((s, p) => s + Number(p.amount), 0);
  // Trừ lãi thanh lý (hoặc cộng lỗ) vào chi phí: lãi/lỗ bán tài sản không phải
  // doanh thu bán hàng nên gom vào đây cho lợi nhuận thuần ra đúng.
  return tienMat + PW.depreciation(fromYmd, toYmd) - PW.assetDisposalPL(fromYmd, toYmd);
};

/* ---------- Xóa & nạp lại dữ liệu mẫu ---------- */
PW.reset = function () {
  PW.data = PW.seed();
  PW.save(true);   // xóa cố ý -> qua lớp chắn mất dữ liệu
};

/* ---------- Xuất / nhập dữ liệu (sao lưu) ---------- */
PW.exportJSON = function () {
  return JSON.stringify(PW.data, null, 2);
};
// Nhập file sao lưu. KIỂM TRA cấu trúc để tránh nhập nhầm file (vd file xuất 1 danh mục)
// làm mất sạch dữ liệu như sự cố trước. Việc cảnh báo "mất bao nhiêu" do giao diện lo.
PW.importJSON = function (text, opts) {
  opts = opts || {};
  const obj = JSON.parse(text);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj))
    throw new Error('File không phải dữ liệu sao lưu hợp lệ.');
  const markers = ['meta', 'products', 'customers', 'salesInvoices', 'cashAccounts', 'suppliers', 'purchases'];
  if (markers.filter(k => k in obj).length < 2)
    throw new Error('File này KHÔNG giống bản sao lưu đầy đủ (thiếu cấu trúc dữ liệu). Đã hủy để tránh mất dữ liệu.');
  // TỰ kiểm mất dữ liệu (KHÔNG phụ thuộc giao diện) — bảo vệ cả chế độ offline & mọi caller (vd gọi qua console)
  const big = ['salesInvoices', 'customers', 'products', 'purchases', 'payments', 'employees', 'suppliers', 'salesOrders'];
  const cur = PW.data || {};
  const loss = big.filter(k => (cur[k] || []).length >= 3 && (!Array.isArray(obj[k]) || obj[k].length === 0));
  if (loss.length && !opts.allowLoss)
    throw new Error('File thiếu dữ liệu ở các mục đang có: ' + loss.join(', ') + '. Đã hủy để tránh mất dữ liệu.');
  PW.data = obj;
  PW._normalize();
  PW.save(loss.length > 0);   // chỉ bỏ qua lớp chắn server khi THỰC SỰ mất & đã được xác nhận; không mất -> để guard bảo vệ
};

/* ============================================================
   DỮ LIỆU MẪU — chủ đề đồ tiệc / trang trí
   ============================================================ */
PW.seed = function () {
  const today = '2026-06-03';
  const d = ymd => ymd;
  return {
    meta: { companyName: 'DALI', counters: { PT: 2, PC: 2, HD: 4, PN: 3, BG: 1, DH: 1, TL: 0, GG: 0, DMH: 1, TLM: 0, GGM: 0, NV: 3, KHO: 1, SX: 1, KK: 0 } },
    cashAccounts: [
      { id: 'acc_cash', name: 'Tiền mặt', type: 'cash', opening: 5000000 },
      { id: 'acc_bank', name: 'Tiền gửi ngân hàng (Vietcombank)', type: 'bank', opening: 30000000 },
    ],
    products: [
      { id: 'p1', code: 'TSH4050', name: 'Tranh số hóa 40x50 - Phong cảnh', unit: 'Bức', group: 'Tranh thành phẩm', cost: 45000, price: 75000, openingStock: 120,
        bom: [{ materialId: 'p7', qty: 1.2 }, { materialId: 'p5', qty: 0.3 }, { materialId: 'p4', qty: 1 }, { materialId: 'p10', qty: 1 }],
        channelPrices: { ch_dl: 60000, ch_shopee: 89000, ch_fahasa: 99000 } },
      { id: 'p2', code: 'TSH3040', name: 'Tranh số hóa 30x40 - Hoa', unit: 'Bức', group: 'Tranh thành phẩm', cost: 18000, price: 35000, openingStock: 200 },
      { id: 'p3', code: 'TTM-A3', name: 'Tranh tô màu theo số A3 (bộ)', unit: 'Bộ', group: 'Tranh thành phẩm', cost: 85000, price: 150000, openingStock: 60 },
      { id: 'p4', code: 'KH4050', name: 'Khung tranh gỗ 40x50', unit: 'Cái', group: 'Khung', cost: 12000, price: 25000, openingStock: 150 },
      { id: 'p5', code: 'MAU24', name: 'Bộ màu acrylic 24 màu', unit: 'Bộ', group: 'Vật tư', cost: 8000, price: 20000, openingStock: 300, minStock: 280 },
      { id: 'p6', code: 'COVE12', name: 'Bộ cọ vẽ 12 cây', unit: 'Bộ', group: 'Vật tư', cost: 5000, price: 15000, openingStock: 250 },
      { id: 'p7', code: 'CANVAS', name: 'Toan canvas (mét)', unit: 'Mét', group: 'Vật tư', cost: 3000, price: 10000, openingStock: 400, minStock: 300 },
      { id: 'p8', code: 'TDD3040', name: 'Tranh đính đá 30x40', unit: 'Bức', group: 'Tranh thành phẩm', cost: 22000, price: 45000, openingStock: 90 },
      { id: 'p9', code: 'GIAYA3', name: 'Giấy in tranh A3 (ream)', unit: 'Ream', group: 'Vật tư', cost: 24000, price: 48000, openingStock: 80 },
      { id: 'p10', code: 'STK-SO', name: 'Sticker số dán tranh', unit: 'Bộ', group: 'Phụ liệu', cost: 15000, price: 35000, openingStock: 100 },
    ],
    customers: [
      { id: 'c1', code: 'KH001', name: 'Shop Tranh Hồng Hà', phone: '0901234567', address: 'Cầu Giấy, Hà Nội', openingDebt: 0 },
      { id: 'c2', code: 'KH002', name: 'Đại lý Tranh ABC', phone: '0912345678', address: 'Q.3, TP.HCM', openingDebt: 2500000, isCollaborator: true, commissionPercent: 5 },
      { id: 'c3', code: 'KH003', name: 'Shopee DALI Official', phone: '0987654321', address: 'Online', openingDebt: 0 },
      { id: 'c4', code: 'KH004', name: 'Khách lẻ', phone: '', address: '', openingDebt: 0 },
    ],
    suppliers: [
      { id: 's1', code: 'NCC001', name: 'Xưởng in canvas Kansai', phone: '02838123456', address: 'KCN Tân Bình', openingDebt: 0 },
      { id: 's2', code: 'NCC002', name: 'NCC màu & cọ vẽ Hà Nội', phone: '02839987654', address: 'Hoàn Kiếm, Hà Nội', openingDebt: 5000000 },
      { id: 's3', code: 'NCC003', name: 'Xưởng khung gỗ Thành Phát', phone: '0908111222', address: 'Q.7, TP.HCM', openingDebt: 0 },
    ],
    receipts: [
      { id: 'r1', code: 'PT00001', date: d('2026-05-10'), accountId: 'acc_cash', customerId: 'c2', amount: 1500000, reason: 'Thu nợ khách hàng', note: '' },
    ],
    payments: [
      { id: 'pm1', code: 'PC00001', date: d('2026-05-12'), accountId: 'acc_cash', supplierId: null, amount: 800000, reason: 'Chi phí vận chuyển', note: '' },
      { id: 'pm2', code: 'PC00002', date: d('2026-05-20'), accountId: 'acc_bank', supplierId: 's2', amount: 3000000, reason: 'Trả nợ nhà cung cấp', note: '' },
    ],
    salesInvoices: [
      { id: 'h1', code: 'HD00001', date: d('2026-05-05'), customerId: 'c1', channelId: 'ch_dl', vatRate: 8,
        items: [{ productId: 'p3', qty: 10, price: 150000 }, { productId: 'p1', qty: 5, price: 75000 }],
        discount: 0, paid: 1875000, paidAccountId: 'acc_cash', note: 'Bán sỉ shop tranh' },
      { id: 'h2', code: 'HD00002', date: d('2026-05-15'), customerId: 'c2', dueDate: d('2026-05-30'), channelId: 'ch_le',
        items: [{ productId: 'p4', qty: 20, price: 25000 }, { productId: 'p5', qty: 30, price: 20000 }, { productId: 'p6', qty: 40, price: 15000 }],
        discount: 100000, paid: 0, paidAccountId: null, note: 'Công nợ - đã quá hạn' },
      { id: 'h3', code: 'HD00003', date: d('2026-05-25'), customerId: 'c3', channelId: 'ch_shopee',
        platformFee: 209000, shippingFee: 30000,
        items: [{ productId: 'p7', qty: 100, price: 10000 }, { productId: 'p8', qty: 20, price: 45000 }],
        discount: 0, paid: 1661000, paidAccountId: 'acc_bank', note: 'Đơn Shopee đã đối soát' },
    ],
    purchases: [
      { id: 'pu1', code: 'PN00001', date: d('2026-05-02'), supplierId: 's1',
        items: [{ productId: 'p1', qty: 100, cost: 45000 }, { productId: 'p2', qty: 150, cost: 18000 }],
        paid: 7200000, paidAccountId: 'acc_bank', note: 'Nhập đầu tháng' },
      { id: 'pu2', code: 'PN00002', date: d('2026-05-18'), supplierId: 's2', dueDate: d('2026-06-20'),
        items: [{ productId: 'p4', qty: 100, cost: 12000 }, { productId: 'p5', qty: 200, cost: 8000 }],
        paid: 0, paidAccountId: null, note: 'Công nợ - trong hạn' },
    ],
    quotations: [
      { id: 'q1', code: 'BG00001', date: d('2026-05-28'), customerId: 'c3',
        items: [{ productId: 'p3', qty: 20, price: 150000 }, { productId: 'p10', qty: 30, price: 35000 }],
        discount: 0, status: 'open', note: 'Báo giá đại lý' },
    ],
    salesOrders: [
      { id: 'o1', code: 'DH00001', date: d('2026-05-30'), customerId: 'c1',
        items: [{ productId: 'p1', qty: 30, price: 75000 }, { productId: 'p6', qty: 50, price: 15000 }],
        discount: 0, status: 'open', note: 'Đơn đặt hàng tháng 6' },
    ],
    salesReturns: [],
    salesDiscounts: [],
    purchaseOrders: [
      { id: 'po1', code: 'DMH00001', date: d('2026-05-29'), supplierId: 's1',
        items: [{ productId: 'p2', qty: 100, cost: 18000 }, { productId: 'p3', qty: 40, cost: 85000 }],
        discount: 0, status: 'open', note: 'Đặt mua bổ sung tháng 6' },
    ],
    purchaseReturns: [],
    purchaseDiscounts: [],
    employees: [
      { id: 'nv1', code: 'NV00001', name: 'Nguyễn Thị Hoa', phone: '0903111222', position: 'Quản lý cửa hàng',
        salaryBase: 5500000, allowResp: 4500000, allowTransport: 1500000, allowLunch: 1500000, allowSeniority: 500000 },
      { id: 'nv2', code: 'NV00002', name: 'Trần Văn Nam', phone: '0903333444', position: 'Nhân viên bán hàng',
        salaryBase: 5000000, allowResp: 0, allowTransport: 1500000, allowLunch: 1500000, allowSeniority: 0 },
      { id: 'nv3', code: 'NV00003', name: 'Lê Thị Mai', phone: '0903555666', position: 'Kế toán',
        salaryBase: 5000000, allowResp: 0, allowTransport: 1500000, allowLunch: 1500000, allowSeniority: 0 },
    ],
    productGroups: [
      { id: 'g1', name: 'Bóng bay' }, { id: 'g2', name: 'Trang trí' },
      { id: 'g3', name: 'Phụ kiện' }, { id: 'g4', name: 'Quà tặng' },
    ],
    units: [
      { id: 'u1', name: 'Cái' }, { id: 'u2', name: 'Gói' }, { id: 'u3', name: 'Set' },
      { id: 'u4', name: 'Cuộn' }, { id: 'u5', name: 'Hộp' }, { id: 'u6', name: 'Chiếc' },
    ],
    warehouses: [
      { id: 'w1', code: 'KHO00001', name: 'Kho chính', address: 'Cửa hàng DALI' },
    ],
    expenseItems: [
      { id: 'e1', name: 'Chi phí vận chuyển' }, { id: 'e2', name: 'Chi phí mặt bằng' },
      { id: 'e3', name: 'Lương nhân viên' }, { id: 'e4', name: 'Chi phí điện nước' },
      { id: 'e5', name: 'Chi phí marketing' }, { id: 'e6', name: 'Chi phí khác' },
    ],
    paymentTerms: [
      { id: 't0', name: 'Trả ngay', days: 0 }, { id: 't1', name: 'Nợ 15 ngày', days: 15 },
      { id: 't2', name: 'Nợ 30 ngày', days: 30 }, { id: 't3', name: 'Nợ 45 ngày', days: 45 },
    ],
    partnerGroups: [
      { id: 'pg1', name: 'Khách lẻ' }, { id: 'pg2', name: 'Đại lý' },
      { id: 'pg3', name: 'Cộng tác viên (CTV)' }, { id: 'pg4', name: 'Khách sỉ' },
    ],
    payrolls: [],
    productionOrders: [
      { id: 'sx1', code: 'SX00001', date: d('2026-05-22'), productId: 'p1', qty: 50,
        materials: [{ productId: 'p7', qty: 60 }, { productId: 'p5', qty: 15 }, { productId: 'p4', qty: 50 }, { productId: 'p10', qty: 50 }],
        laborCost: 750000, otherCost: 50000, note: 'Sản xuất tranh 40x50 đợt 1' },
    ],
    stockAdjustments: [],
    productivityEntries: [
      { id: 'ns1', date: d('2026-06-02'), employeeId: 'nv1', pha: 5, tranhRot: 40, mauRot: 520, sx: 0, note: '' },
      { id: 'ns2', date: d('2026-06-02'), employeeId: 'nv2', pha: 0, tranhRot: 0, mauRot: 0, sx: 30, note: 'Sản xuất tranh' },
      { id: 'ns3', date: d('2026-06-03'), employeeId: 'nv1', pha: 6, tranhRot: 35, mauRot: 480, sx: 0, note: '' },
      { id: 'ns4', date: d('2026-06-03'), employeeId: 'nv3', pha: 0, tranhRot: 22, mauRot: 300, sx: 0, note: '' },
    ],
    channels: [
      { id: 'ch_le', name: 'Bán lẻ', feePercent: 0, isPlatform: false },
      { id: 'ch_dl', name: 'Đại lý / Sỉ', feePercent: 0, isPlatform: false },
      { id: 'ch_shopee', name: 'Shopee', feePercent: 11, isPlatform: true },
      { id: 'ch_fahasa', name: 'Fahasa (ký gửi)', feePercent: 30, isPlatform: true },
      { id: 'ch_tiktok', name: 'TikTok Shop', feePercent: 8, isPlatform: true },
    ],
  };
};

/* ============================================================
   SỔ TRỐNG cho CƠ SỞ KINH DOANH MỚI (vd Bóng bay)
   Không có sample tranh — chỉ vài danh mục nền tối thiểu để dùng ngay.
   Đặt sẵn cờ seededNvlGroups/migratedSizeGroups=true để _normalize KHÔNG
   thêm nhóm NVL theo kích thước tranh (20x20…) vào cơ sở không phải tranh.
   ============================================================ */
PW.seedEmpty = function (name) {
  const uid = () => PW.uid();
  return {
    meta: { companyName: name || 'Cơ sở mới', counters: {}, seededNvlGroups: true, migratedSizeGroups: true },
    cashAccounts: [{ id: uid(), name: 'Tiền mặt', type: 'cash', opening: 0 }],
    products: [], customers: [], suppliers: [],
    receipts: [], payments: [], salesInvoices: [], purchases: [],
    quotations: [], salesOrders: [], salesReturns: [], salesDiscounts: [],
    purchaseOrders: [], purchaseReturns: [], purchaseDiscounts: [],
    employees: [], payrolls: [], productionOrders: [], stockAdjustments: [],
    productivityEntries: [], productAliases: [], taxInvoices: [], activityLog: [], cashCounts: [],
    capitalMembers: [], capitalContributions: [], capitalWithdrawals: [], profitShares: [], fixedAssets: [],
    productGroups: [],
    units: [
      { id: uid(), name: 'Cái' }, { id: uid(), name: 'Gói' }, { id: uid(), name: 'Bộ' },
      { id: uid(), name: 'Chiếc' }, { id: uid(), name: 'Hộp' }, { id: uid(), name: 'Túi' },
    ],
    warehouses: [{ id: uid(), code: 'KHO00001', name: 'Kho chính', address: '' }],
    expenseItems: [
      { id: uid(), name: 'Chi phí vận chuyển' }, { id: uid(), name: 'Chi phí mặt bằng' },
      { id: uid(), name: 'Lương nhân viên' }, { id: uid(), name: 'Chi phí khác' },
    ],
    paymentTerms: [
      { id: uid(), name: 'Trả ngay', days: 0 }, { id: uid(), name: 'Nợ 15 ngày', days: 15 },
      { id: uid(), name: 'Nợ 30 ngày', days: 30 },
    ],
    partnerGroups: [
      { id: uid(), name: 'Khách lẻ' }, { id: uid(), name: 'Đại lý' }, { id: uid(), name: 'Khách sỉ' },
    ],
    channels: [
      { id: uid(), name: 'Bán lẻ', feePercent: 0, isPlatform: false },
      { id: uid(), name: 'Sỉ / Đại lý', feePercent: 0, isPlatform: false },
    ],
  };
};

/* ============================================================
   ĐA CƠ SỞ: danh sách / thêm / chuyển cơ sở
   ============================================================ */
// Nạp danh sách cơ sở (server: từ bảng workspaces; offline: từ localStorage).
PW.wsList = async function () {
  PW.wsListLoaded = false;
  if (PW.mode === 'server') {
    const r = await PW.api('data.php?action=ws_list');
    if (r.status === 200 && r.data && Array.isArray(r.data.workspaces) && r.data.workspaces.length) {
      PW.workspaces = r.data.workspaces;
      PW.wsListLoaded = true;   // CHỈ khi tải được danh sách THẬT -> mới cho phép reset cơ sở đã chọn
    }
    // Lỗi tạm (500/mạng): giữ nguyên PW.workspaces + wsListLoaded=false -> boot KHÔNG đụng lựa chọn
    return PW.workspaces;
  }
  try { const arr = JSON.parse(localStorage.getItem(PW.WS_LIST_KEY) || 'null'); if (Array.isArray(arr) && arr.length) PW.workspaces = arr; } catch (e) {}
  if (!PW.workspaces.some(w => w.id === 1)) PW.workspaces.unshift({ id: 1, name: 'Cơ sở chính' });
  PW.wsListLoaded = true;       // offline: danh sách luôn xác định (localStorage)
  return PW.workspaces;
};
// Thêm cơ sở mới -> trả về id cơ sở mới (KHÔNG tự chuyển; caller quyết định).
PW.wsAdd = async function (name) {
  name = String(name || '').trim();
  if (!name) throw new Error('Thiếu tên cơ sở');
  if (PW.mode === 'server') {
    const r = await PW.api('data.php?action=ws_add', { method: 'POST', body: JSON.stringify({ name }) });
    if (r.status === 200 && r.data && r.data.ok) { PW.workspaces.push({ id: r.data.id, name: r.data.name }); return r.data.id; }
    throw new Error((r.data && r.data.error) || 'Không tạo được cơ sở');
  }
  const maxId = PW.workspaces.reduce((m, w) => Math.max(m, w.id), 0);
  const id = maxId + 1;
  PW.workspaces.push({ id, name });
  try { localStorage.setItem(PW.WS_LIST_KEY, JSON.stringify(PW.workspaces)); } catch (e) {}
  return id;
};
// Chuyển sang cơ sở khác: lưu nốt cơ sở hiện tại -> ghi nhớ lựa chọn -> tải lại trang.
PW.switchWorkspace = async function (id) {
  id = parseInt(id, 10);
  if (!(id >= 1) || id === PW.ws) return;
  if (PW.mode === 'server') { try { await PW.saveNow(); } catch (e) {} }
  try { localStorage.setItem(PW.WS_KEY, String(id)); } catch (e) {}
  location.reload();
};

/* ---------- Truy vấn nhanh (bổ sung) ---------- */
PW.quotation = id => PW.data.quotations.find(x => x.id === id);
PW.salesOrder = id => PW.data.salesOrders.find(x => x.id === id);
PW.purchaseOrder = id => PW.data.purchaseOrders.find(x => x.id === id);

/* ============================================================
   KÊ KHAI THUẾ GTGT (tờ khai 01/GTGT, phương pháp khấu trừ)

   Nguồn số liệu là PW.data.taxInvoices — hóa đơn kéo từ cổng hóa đơn điện tử
   của Tổng cục Thuế, KHÔNG phải sổ bán hàng. Lý do: cơ quan thuế đối chiếu
   theo hóa đơn đã phát hành; sổ nội bộ còn chứa phiếu giao ký gửi, đơn gộp,
   chứng từ nội bộ... nên lấy sổ đi kê khai là sai ngay từ gốc.
   Chênh lệch giữa hai bên được bày ra ở màn hình tờ khai để soát, chứ không
   tự ý lấy bên nào đè bên nào.
   ============================================================ */

// Kỳ tính thuế -> khoảng ngày. kieu: 'quy' | 'thang'
PW.taxKy = function (kieu, ky, nam) {
  ky = Number(ky); nam = Number(nam);
  const hai = n => String(n).padStart(2, '0');
  if (kieu === 'thang') {
    const cuoi = new Date(nam, ky, 0).getDate();
    return { from: nam + '-' + hai(ky) + '-01', to: nam + '-' + hai(ky) + '-' + hai(cuoi),
             ten: 'Tháng ' + ky + '/' + nam, ma: nam + 'T' + hai(ky) };
  }
  const td = (ky - 1) * 3 + 1, tc = ky * 3;
  const cuoi = new Date(nam, tc, 0).getDate();
  return { from: nam + '-' + hai(td) + '-01', to: nam + '-' + hai(tc) + '-' + hai(cuoi),
           ten: 'Quý ' + ky + '/' + nam, ma: nam + 'Q' + ky };
};

// Kỳ liền trước (để lấy số thuế còn được khấu trừ chuyển sang)
PW.taxKyTruoc = function (kieu, ky, nam) {
  if (kieu === 'thang') return ky > 1 ? { kieu: kieu, ky: ky - 1, nam: nam } : { kieu: kieu, ky: 12, nam: nam - 1 };
  return ky > 1 ? { kieu: kieu, ky: ky - 1, nam: nam } : { kieu: kieu, ky: 4, nam: nam - 1 };
};

/* Chuẩn hóa thuế suất về nhãn dùng trong tờ khai.
   Hóa đơn ghi nhiều kiểu: 8, '8%', 'KCT', 'KKKNT', '\' (không kê khai), null. */
PW.taxSuat = function (v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (!s || s === 'KCT' || s === 'KHONG' || s === 'KHÔNG') return 'KCT';
  if (s === 'KKKNT' || s === String.fromCharCode(92) || s === '-') return 'KKKNT';
  const n = parseFloat(s.replace('%', '').replace(',', '.'));
  if (!isFinite(n)) return 'KCT';
  if (n === 0) return '0%';
  return n + '%';
};

/* Tổng hợp hóa đơn thuế trong kỳ, tách theo chiều và theo thuế suất.
   Bỏ hóa đơn đã bị thay thế / đã bị hủy (không còn hiệu lực). Hóa đơn "đã bị
   điều chỉnh" thì GIỮ: hóa đơn điều chỉnh chỉ ghi phần chênh nên bản gốc vẫn
   còn hiệu lực, bỏ đi là mất doanh thu. */
PW.TAX_BO_TRANG_THAI = ['đã bị thay thế', 'đã bị hủy', 'da bi thay the', 'da bi huy'];
PW.taxConHieuLuc = function (inv) {
  const t = String(inv.status == null ? '' : inv.status).toLowerCase();
  if (inv.tthai === 4 || inv.tthai === 6) return false;
  return !PW.TAX_BO_TRANG_THAI.some(x => t.indexOf(x) >= 0);
};

PW.vatTongHop = function (fromYmd, toYmd) {
  const trong = d => (!fromYmd || d >= fromYmd) && (!toYmd || d <= toYmd);
  const rong = () => ({ n: 0, base: 0, vat: 0, theoSuat: {} });
  const ra = rong(), vao = rong();
  (PW.data.taxInvoices || []).forEach(inv => {
    if (!trong(inv.date) || !PW.taxConHieuLuc(inv)) return;
    const o = inv.direction === 'in' ? vao : ra;
    const s = PW.taxSuat(inv.vatRate);
    const b = Number(inv.base) || 0, v = Number(inv.vat) || 0;
    o.n++; o.base += b; o.vat += v;
    if (!o.theoSuat[s]) o.theoSuat[s] = { n: 0, base: 0, vat: 0 };
    o.theoSuat[s].n++; o.theoSuat[s].base += b; o.theoSuat[s].vat += v;
  });
  return { ra: ra, vao: vao, phatSinh: ra.vat - vao.vat };
};

/* Số liệu tương ứng lấy từ SỔ (hóa đơn bán + phiếu nhập mua) — chỉ để đối chiếu,
   không dùng để kê khai. */
PW.vatTheoSo = function (fromYmd, toYmd) {
  const trong = d => (!fromYmd || d >= fromYmd) && (!toYmd || d <= toYmd);
  let raBase = 0, raVat = 0, vaoBase = 0, vaoVat = 0;
  PW.data.salesInvoices.filter(si => trong(si.date)).forEach(si => {
    const t = PW.invoiceTotal(si);
    raBase += t; raVat += t * (Number(si.vatRate) || 0) / 100;
  });
  PW.data.purchases.filter(pu => trong(pu.date)).forEach(pu => {
    const t = (pu.items || []).reduce((s, it) => s + Number(it.qty || 0) * Number(it.cost || 0), 0);
    vaoBase += t; vaoVat += t * (Number(pu.vatRate) || 0) / 100;
  });
  return { raBase: raBase, raVat: raVat, vaoBase: vaoBase, vaoVat: vaoVat };
};

// Tờ khai đã lưu của một kỳ
PW.taxReturnOf = function (ma) { return (PW.data.taxReturns || []).find(t => t.ma === ma); };

/* Thuế còn được khấu trừ chuyển sang kỳ này = chỉ tiêu [43] của kỳ trước.
   Chưa có tờ khai kỳ trước thì bằng 0 (phải tự nhập nếu thực tế có). */
PW.taxKhauTruKyTruoc = function (kieu, ky, nam) {
  const t = PW.taxKyTruoc(kieu, ky, nam);
  const tk = PW.taxReturnOf(PW.taxKy(t.kieu, t.ky, t.nam).ma);
  return tk ? Number(tk.ct43 || 0) : 0;
};

/* Tính các chỉ tiêu tờ khai 01/GTGT.
   [22] khấu trừ kỳ trước chuyển sang · [23][24] mua vào · [25] được khấu trừ kỳ này
   [26] bán ra không chịu thuế · [27][28] bán ra chịu thuế · [34][35] tổng
   [36] thuế phát sinh = [35]-[25] · [40a] phải nộp · [43] còn khấu trừ chuyển kỳ sau */
PW.taxTinhToKhai = function (kieu, ky, nam, opts) {
  opts = opts || {};
  const kyInfo = PW.taxKy(kieu, ky, nam);
  const th = PW.vatTongHop(kyInfo.from, kyInfo.to);
  const ct22 = opts.ct22 != null ? Number(opts.ct22) : PW.taxKhauTruKyTruoc(kieu, ky, nam);
  const ct23 = th.vao.base, ct24 = th.vao.vat;
  const ct25 = opts.ct25 != null ? Number(opts.ct25) : ct24;   // mặc định khấu trừ toàn bộ
  const kct = th.ra.theoSuat['KCT'] || { base: 0, vat: 0 };
  const kkknt = th.ra.theoSuat['KKKNT'] || { base: 0, vat: 0 };
  const ct26 = kct.base + kkknt.base;
  const chiuThue = Object.keys(th.ra.theoSuat)
    .filter(k => k !== 'KCT' && k !== 'KKKNT')
    .reduce((s, k) => { const o = th.ra.theoSuat[k]; s.base += o.base; s.vat += o.vat; return s; }, { base: 0, vat: 0 });
  const ct27 = chiuThue.base, ct28 = chiuThue.vat;
  const ct34 = ct26 + ct27, ct35 = ct28;
  const ct36 = ct35 - (ct22 + ct25);
  const ct40a = ct36 > 0 ? ct36 : 0;
  const ct43 = ct36 < 0 ? -ct36 : 0;
  return {
    kieu: kieu, ky: ky, nam: nam, ma: kyInfo.ma, ten: kyInfo.ten, from: kyInfo.from, to: kyInfo.to,
    soHdRa: th.ra.n, soHdVao: th.vao.n, theoSuatRa: th.ra.theoSuat, theoSuatVao: th.vao.theoSuat,
    ct22: ct22, ct23: ct23, ct24: ct24, ct25: ct25, ct26: ct26, ct27: ct27, ct28: ct28,
    ct34: ct34, ct35: ct35, ct36: ct36, ct40a: ct40a, ct43: ct43,
  };
};
