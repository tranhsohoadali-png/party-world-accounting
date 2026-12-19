"""
MCP Server cho Party World Accounting
======================================
Server này chạy trên VPS Hostinger, làm cầu nối giữa Claude.ai và Party World API.

Chạy:  uvicorn server:app --host 127.0.0.1 --port 8765
Nginx proxy: https://ketoan.tranhdali.vn/mcp → 127.0.0.1:8765

Đăng ký với Claude.ai:
  Settings → Connectors → Add custom connector
  URL: https://ketoan.tranhdali.vn/mcp
"""
from __future__ import annotations

import os
import json
from datetime import date as Date
from typing import Any, Optional
import httpx

from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings


# ============ CONFIG ============
PARTY_WORLD_API = os.getenv("PW_API_BASE", "https://ketoan.tranhdali.vn/api/v1")
PARTY_WORLD_TOKEN = os.getenv("PW_API_TOKEN", "")
HTTP_TIMEOUT = 15.0

# ============ DANH TÍNH SỔ ============
# Nhiều instance MCP chạy song song, MỖI CÁI MỘT BỘ SỔ RIÊNG (xem deploy/MCP-365-trien-khai.md).
# Trước đây tên sổ bị ghi cứng là "Dali" nên bản thứ hai cũng tự xưng là sổ tranh -> claude.ai
# không phân biệt được và đã ghi nhầm 18 bút toán sang sai sổ (27/07/2026).
# Nay tên sổ lấy từ biến môi trường và được IN VÀO MỌI kết quả, để ghi nhầm cửa lộ ra ngay.
BOOK_NAME = os.getenv("PW_BOOK_NAME", "Tranh số hóa DALI")
BOOK_SLUG = os.getenv("PW_BOOK_SLUG", "ketoan-tranhdali")

if not PARTY_WORLD_TOKEN:
    raise RuntimeError(
        "PW_API_TOKEN environment variable is required. "
        "Set it in /etc/systemd/system/mcp-ketoan-dali.service.d/override.conf"
    )

mcp = FastMCP(
    name=BOOK_SLUG,
    instructions=(
        f"⚠️ ĐÂY LÀ SỔ KẾ TOÁN: « {BOOK_NAME} ». CHỈ ghi những khoản thuộc đúng sổ này.\n"
        f"Có thể còn sổ khác (cơ sở kinh doanh khác) dùng bộ công cụ TÊN GIỐNG HỆT nhưng "
        f"là CSDL hoàn toàn tách biệt. Nếu khoản cần ghi không thuộc « {BOOK_NAME} », "
        f"ĐỪNG ghi — hãy hỏi lại người dùng xem nên dùng sổ nào.\n"
        "Dùng để ghi nhận chi phí, doanh thu, công nợ, và biến động tồn kho từ ảnh "
        "hóa đơn / sao kê ngân hàng / đơn hàng. "
        "Tất cả số tiền mặc định bằng VND. Ngày dùng định dạng YYYY-MM-DD."
    ),
    # Chống DNS-rebinding của MCP SDK chỉ cho localhost mặc định -> phải khai báo
    # host công khai, nếu không sẽ trả "421 Invalid Host header" qua reverse proxy.
    transport_security=TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=[
            "ketoan.tranhdali.vn", "ketoan.tranhdali.vn:*",
            "127.0.0.1:*", "localhost:*",
        ],
        allowed_origins=[
            "https://ketoan.tranhdali.vn", "https://ketoan.tranhdali.vn:*",
            "https://claude.ai", "https://claude.com",
        ],
    ),
)


# ============ HTTP CLIENT ============
def _headers() -> dict:
    return {
        "Authorization": f"Bearer {PARTY_WORLD_TOKEN}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }


async def _api_post(path: str, body: dict) -> dict:
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
        r = await client.post(f"{PARTY_WORLD_API}{path}", json=body, headers=_headers())
        r.raise_for_status()
        return r.json()


async def _api_get(path: str, params: Optional[dict] = None) -> dict:
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
        r = await client.get(f"{PARTY_WORLD_API}{path}", params=params, headers=_headers())
        r.raise_for_status()
        return r.json()


async def _api_put(path: str, body: dict) -> dict:
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
        r = await client.put(f"{PARTY_WORLD_API}{path}", json=body, headers=_headers())
        r.raise_for_status()
        return r.json()


async def _api_delete(path: str) -> dict:
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
        r = await client.request("DELETE", f"{PARTY_WORLD_API}{path}", headers=_headers())
        r.raise_for_status()
        return r.json()


# ============ TOOLS: CHI PHÍ ============
@mcp.tool()
async def add_expense(
    entry_date: str,
    description: str,
    amount: float,
    category: Optional[str] = None,
    counterparty_name: Optional[str] = None,
    payment_method: Optional[str] = None,
    inventory_item_code: Optional[str] = None,
    quantity: Optional[float] = None,
    notes: Optional[str] = None,
) -> str:
    """
    Ghi nhận một khoản CHI PHÍ vào sổ kế toán.

    Dùng cho: tiền NVL, lương nhân viên, thuế, dịch vụ, sửa chữa, vận chuyển...

    Args:
        entry_date: Ngày phát sinh chi phí, định dạng YYYY-MM-DD (vd "2026-06-10")
        description: Mô tả ngắn gọn nội dung chi (vd "Mua dây cáp máy in", "TT lương cô Thim")
        amount: Số tiền VND (số dương)
        category: Danh mục chi phí. Khuyến nghị một trong:
            "NVL" (nguyên vật liệu), "Lương", "Thuế-BHXH", "Vận chuyển",
            "Tiện ích" (điện/nước/mạng), "Thiết bị-Sửa chữa", "Phần mềm",
            "Marketing", "Văn phòng phẩm", "Khác"
        counterparty_name: Tên nhà cung cấp / người nhận tiền (nếu có)
        payment_method: Hình thức chi tiền — "cash" (tiền mặt) hoặc "bank" (chuyển khoản),
            "ewallet" (ví), "other". Cần khai báo để get_cash_position tính đúng quỹ.
        inventory_item_code: Mã NVL/hàng đã có trong kho. Nếu khai báo kèm `quantity`,
            hệ thống TỰ ĐỘNG tạo phiếu NHẬP KHO (inventory_in) liên kết -> tồn kho tăng.
        quantity: Số lượng nhập kho (dùng cùng inventory_item_code)
        notes: Ghi chú thêm (số HĐ, ảnh, mã giao dịch...)
    """
    body = {
        "entry_type": "expense",
        "entry_date": entry_date,
        "description": description,
        "amount": amount,
        "category": category,
        "counterparty_name": counterparty_name,
        "payment_method": payment_method,
        "source": "mcp",
    }
    if inventory_item_code and quantity:
        body["inventory_item_code"] = inventory_item_code
        body["quantity"] = quantity
    if notes:
        body["data"] = {"notes": notes}
    result = await _api_post("/entries", body)
    return _format_result(result, "chi phí")


# ============ TOOLS: DOANH THU ============
@mcp.tool()
async def add_income(
    entry_date: str,
    description: str,
    amount: float,
    category: Optional[str] = None,
    counterparty_name: Optional[str] = None,
    payment_method: Optional[str] = None,
    inventory_item_code: Optional[str] = None,
    quantity: Optional[float] = None,
    notes: Optional[str] = None,
) -> str:
    """
    Ghi nhận một khoản DOANH THU (tiền vào).

    Dùng cho: đơn hàng Shopee, doanh thu Fahasa, bán lẻ, thanh toán từ khách...

    Args:
        entry_date: Ngày YYYY-MM-DD
        description: Mô tả (vd "Đơn Shopee #SPX123 - tranh CG013 40x50")
        amount: Số tiền nhận được (VND)
        category: "Shopee", "Fahasa", "Bán lẻ kho", "METIS ART", "Khác"
        counterparty_name: Tên khách hàng (nếu có)
        payment_method: Hình thức nhận tiền — "cash" (tiền mặt) / "bank" (chuyển khoản) /
            "ewallet" / "other". Cần khai báo để get_cash_position tính đúng quỹ.
        inventory_item_code: Mã tranh/hàng đã có trong kho. Nếu khai báo kèm `quantity`,
            hệ thống TỰ ĐỘNG tạo phiếu XUẤT KHO (inventory_out) liên kết -> tồn kho giảm.
        quantity: Số lượng bán/xuất kho (dùng cùng inventory_item_code)
        notes: Ghi chú
    """
    body = {
        "entry_type": "income",
        "entry_date": entry_date,
        "description": description,
        "amount": amount,
        "category": category,
        "counterparty_name": counterparty_name,
        "counterparty_type": "customer",
        "payment_method": payment_method,
        "source": "mcp",
    }
    if inventory_item_code and quantity:
        body["inventory_item_code"] = inventory_item_code
        body["quantity"] = quantity
    if notes:
        body["data"] = {"notes": notes}
    result = await _api_post("/entries", body)
    return _format_result(result, "doanh thu")


# ============ TOOLS: CÔNG NỢ ============
@mcp.tool()
async def add_receivable(
    entry_date: str,
    counterparty_name: str,
    amount: float,
    description: str,
    due_date: Optional[str] = None,
) -> str:
    """
    Ghi nhận PHẢI THU (khách nợ mình). Tăng số dư nợ của KH.

    Args:
        entry_date: Ngày phát sinh
        counterparty_name: Tên khách hàng (sẽ tự tạo nếu chưa có)
        amount: Số tiền KH còn nợ
        description: Mô tả khoản nợ (vd "Bán tranh 50x65 chưa thu tiền")
        due_date: Hạn thanh toán (YYYY-MM-DD, không bắt buộc)
    """
    body = {
        "entry_type": "receivable",
        "entry_date": entry_date,
        "description": description,
        "amount": amount,
        "counterparty_name": counterparty_name,
        "counterparty_type": "customer",
        "source": "mcp",
    }
    if due_date:
        body["data"] = {"due_date": due_date}
    result = await _api_post("/entries", body)
    return _format_result(result, "công nợ phải thu")


@mcp.tool()
async def add_payable(
    entry_date: str,
    counterparty_name: str,
    amount: float,
    description: str,
    due_date: Optional[str] = None,
) -> str:
    """
    Ghi nhận PHẢI TRẢ (mình nợ nhà cung cấp). Tăng số dư nợ phải trả.

    Args:
        entry_date: Ngày phát sinh
        counterparty_name: Tên nhà cung cấp
        amount: Số tiền còn nợ NCC
        description: Mô tả khoản nợ
        due_date: Hạn thanh toán (YYYY-MM-DD)
    """
    body = {
        "entry_type": "payable",
        "entry_date": entry_date,
        "description": description,
        "amount": amount,
        "counterparty_name": counterparty_name,
        "counterparty_type": "supplier",
        "source": "mcp",
    }
    if due_date:
        body["data"] = {"due_date": due_date}
    result = await _api_post("/entries", body)
    return _format_result(result, "công nợ phải trả")


# ============ TOOLS: TỒN KHO ============
@mcp.tool()
async def add_inventory_movement(
    entry_date: str,
    movement: str,
    inventory_item_code: str,
    quantity: float,
    description: str,
    amount: float = 0,
) -> str:
    """
    Ghi nhận biến động TỒN KHO (nhập hoặc xuất kho).

    Args:
        entry_date: Ngày YYYY-MM-DD
        movement: "in" (nhập kho) hoặc "out" (xuất kho)
        inventory_item_code: Mã item (vd "BVB.11", "canvas-kansai")
        quantity: Số lượng nhập/xuất (số dương)
        description: Lý do (vd "Nhập hàng từ TQ", "Xuất bán đơn Shopee #123")
        amount: Giá trị giao dịch (tùy chọn, dùng cho nhập kho)
    """
    if movement not in ("in", "out"):
        return "❌ Lỗi: movement phải là 'in' hoặc 'out'"
    body = {
        "entry_type": f"inventory_{movement}",
        "entry_date": entry_date,
        "description": description,
        "amount": amount,
        "inventory_item_code": inventory_item_code,
        "quantity": quantity,
        "source": "mcp",
    }
    result = await _api_post("/entries", body)
    return _format_result(result, f"biến động tồn kho ({movement})")


@mcp.tool()
async def create_inventory_item(
    code: str,
    name: str,
    unit: str = "cái",
    category: Optional[str] = None,
    initial_qty: float = 0,
    cost_per_unit: Optional[float] = None,
) -> str:
    """
    Tạo MỘT ITEM tồn kho mới (mã tranh, NVL...).

    Args:
        code: Mã unique (vd "BVB.11", "canvas-kansai-100m")
        name: Tên đầy đủ
        unit: Đơn vị tính (cái, kg, m, lít, bộ, vỉ...)
        category: "Tranh thành phẩm", "NVL canvas", "NVL khung", "Sơn", "Phụ liệu"...
        initial_qty: Tồn kho khởi tạo
        cost_per_unit: Giá vốn / đơn vị
    """
    body = {
        "code": code,
        "name": name,
        "unit": unit,
        "category": category,
        "current_qty": initial_qty,
        "cost_per_unit": cost_per_unit,
    }
    result = await _api_post("/inventory", body)
    return f"✅ Đã tạo item '{code}' - {name} (id={result.get('id')})"


# ============ TOOLS: SỬA / XÓA ============
@mcp.tool()
async def update_entry(
    entry_id: int,
    entry_date: Optional[str] = None,
    description: Optional[str] = None,
    amount: Optional[float] = None,
    category: Optional[str] = None,
    payment_method: Optional[str] = None,
    notes: Optional[str] = None,
) -> str:
    """
    SỬA một entry đã ghi (chi/thu/công nợ/tồn kho). Chỉ truyền trường cần đổi.

    Dùng khi nhập sai ngày, số tiền, mô tả, danh mục, hình thức thanh toán...
    Tìm entry_id qua list_recent_entries trước.

    Args:
        entry_id: ID của entry cần sửa (bắt buộc)
        entry_date: Ngày mới YYYY-MM-DD (nếu đổi)
        description: Mô tả mới (nếu đổi)
        amount: Số tiền mới VND (nếu đổi)
        category: Danh mục mới (nếu đổi)
        payment_method: Hình thức thanh toán mới: cash/bank/ewallet/other
        notes: Ghi chú mới (gộp vào data, không xoá các ghi chú cũ)
    """
    body = {}
    if entry_date is not None: body["entry_date"] = entry_date
    if description is not None: body["description"] = description
    if amount is not None: body["amount"] = amount
    if category is not None: body["category"] = category
    if payment_method is not None: body["payment_method"] = payment_method
    if notes is not None: body["data"] = {"notes": notes}
    if not body:
        return "❌ Không có trường nào để cập nhật. Truyền ít nhất 1 trường (vd amount, entry_date...)."
    result = await _api_put(f"/entries/{entry_id}", body)
    n = result.get("updated", 0)
    return f"✅ Đã cập nhật entry #{entry_id}." if n else f"⚠️ Không tìm thấy / không thay đổi entry #{entry_id}."


@mcp.tool()
async def delete_entry(entry_id: int) -> str:
    """
    XÓA một entry khỏi sổ kế toán (không khôi phục được).

    Dùng khi ghi nhầm / trùng. Hệ thống TỰ ĐỘNG hoàn tác ảnh hưởng:
      - inventory_in/out   -> trả lại current_qty của item;
      - receivable/payable -> trả lại current_balance của đối tác;
      - nếu xóa income/expense có liên kết tồn kho tự động thì entry tồn kho con
        cũng được xóa & hoàn kho theo.
    Tìm entry_id qua list_recent_entries.

    Args:
        entry_id: ID của entry cần xóa
    """
    result = await _api_delete(f"/entries/{entry_id}")
    n = result.get("deleted", 0)
    return f"✅ Đã xóa entry #{entry_id}." if n else f"⚠️ Không tìm thấy entry #{entry_id} để xóa."


# ============ TOOLS: QUERY / VERIFICATION ============
@mcp.tool()
async def list_recent_entries(
    entry_type: Optional[str] = None,
    days: int = 7,
    limit: int = 20,
) -> str:
    """
    Liệt kê các entry gần đây để kiểm tra / xác nhận.

    Args:
        entry_type: Lọc theo loại: "expense", "income", "receivable", "payable",
                    "inventory_in", "inventory_out". Để trống = tất cả.
        days: Số ngày lùi lại (mặc định 7)
        limit: Số dòng tối đa trả về
    """
    from datetime import date, timedelta
    to_date = date.today().isoformat()
    from_date = (date.today() - timedelta(days=days)).isoformat()
    params = {"from": from_date, "to": to_date, "limit": limit}
    if entry_type:
        params["type"] = entry_type
    result = await _api_get("/entries", params)
    entries = result.get("entries", [])
    if not entries:
        return f"Không có entry nào trong {days} ngày gần nhất."

    lines = [f"📊 [SỔ: {BOOK_NAME}] {len(entries)} entry gần nhất (tổng: {result.get('total_amount', 0):,.0f}đ):"]
    for e in entries:
        lines.append(
            f"  • {e['entry_date']} | {e['entry_type']} | "
            f"{e['amount']:>15,.0f}đ | {e['description'][:60]}"
        )
    return "\n".join(lines)


@mcp.tool()
async def get_summary_report(from_date: Optional[str] = None, to_date: Optional[str] = None) -> str:
    """
    Lấy báo cáo P&L tóm tắt (tổng thu, tổng chi, lãi/lỗ) trong khoảng thời gian.

    Args:
        from_date: Ngày bắt đầu YYYY-MM-DD (mặc định: đầu năm hiện tại)
        to_date: Ngày kết thúc YYYY-MM-DD (mặc định: hôm nay)
    """
    params = {}
    if from_date:
        params["from"] = from_date
    if to_date:
        params["to"] = to_date
    result = await _api_get("/reports/summary", params)
    p = result["period"]
    return (
        f"📈 [SỔ: {BOOK_NAME}] Báo cáo {p['from']} → {p['to']}:\n"
        f"  • Doanh thu: {result['income']:>15,.0f}đ\n"
        f"  • Chi phí:   {result['expense']:>15,.0f}đ\n"
        f"  • Lãi/Lỗ:    {result['net_profit']:>15,.0f}đ"
    )


@mcp.tool()
async def get_cash_position() -> str:
    """
    Xem TÌNH HÌNH TIỀN hiện tại: số dư tiền mặt + tiền gửi ngân hàng (+ ví, khác).

    = Số dư đầu kỳ (đặt bằng set_cash_opening) + tổng tiền vào - tổng tiền ra,
    tách theo hình thức thanh toán (payment_method) của các khoản thu/chi.
    Nếu số chưa đúng: kiểm tra các khoản chưa khai payment_method (mục cảnh báo).
    """
    result = await _api_get("/reports/cash-position")
    b = result["balances"]; o = result["opening"]; u = result.get("unclassified", {})
    lines = [
        "💵 Tình hình tiền (số dư hiện tại):",
        f"  • Tiền mặt:        {b['cash']:>16,.0f}đ",
        f"  • Tiền gửi (NH):   {b['bank']:>16,.0f}đ",
    ]
    if b.get("ewallet"): lines.append(f"  • Ví điện tử:      {b['ewallet']:>16,.0f}đ")
    if b.get("other"):   lines.append(f"  • Khác:            {b['other']:>16,.0f}đ")
    lines.append("  ──────────────────────────────────")
    lines.append(f"  • TỔNG QUỸ:        {b['total']:>16,.0f}đ")
    od = f", từ {o['as_of']}" if o.get("as_of") else ""
    lines.append(f"  (Số dư đầu kỳ: tiền mặt {o['cash']:,.0f}đ · NH {o['bank']:,.0f}đ{od})")
    if u.get("income") or u.get("expense"):
        lines.append(
            f"  ⚠️ Chưa rõ hình thức TT: thu {u.get('income', 0):,.0f}đ / chi {u.get('expense', 0):,.0f}đ"
            " — bổ sung payment_method (cash/bank) để tính chính xác."
        )
    return "\n".join(lines)


@mcp.tool()
async def set_cash_opening(
    cash: Optional[float] = None,
    bank: Optional[float] = None,
    as_of: Optional[str] = None,
) -> str:
    """
    Đặt SỐ DƯ ĐẦU KỲ tiền mặt / ngân hàng để get_cash_position tính đúng quỹ thực tế.

    Làm 1 lần khi bắt đầu dùng (vd lấy số từ MISA): cash=833000000, bank=4662000000,
    as_of="2026-01-01". Sau đó get_cash_position = số dư đầu kỳ + thu - chi (từ ngày as_of).

    Args:
        cash: Số dư tiền mặt đầu kỳ (VND)
        bank: Số dư tiền gửi ngân hàng đầu kỳ (VND)
        as_of: Mốc ngày của số dư đầu kỳ YYYY-MM-DD (dòng tiền tính từ ngày này trở đi)
    """
    body = {}
    if cash is not None: body["cash"] = cash
    if bank is not None: body["bank"] = bank
    if as_of is not None: body["as_of"] = as_of
    if not body:
        return "❌ Cần ít nhất cash hoặc bank."
    result = await _api_post("/reports/cash-opening", body)
    o = result["opening"]
    od = f" (từ {o['as_of']})" if o.get("as_of") else ""
    return f"✅ Đã đặt số dư đầu kỳ: tiền mặt {o['cash']:,.0f}đ · ngân hàng {o['bank']:,.0f}đ{od}."


@mcp.tool()
async def list_outstanding_debts() -> str:
    """Liệt kê tất cả công nợ chưa tất toán (phải thu + phải trả)."""
    result = await _api_get("/counterparties/debts")
    lines = [
        f"💰 Công nợ tổng quan:",
        f"  • Tổng phải thu: {result['total_receivable']:>15,.0f}đ",
        f"  • Tổng phải trả: {result['total_payable']:>15,.0f}đ",
        f"  • Net:           {result['net']:>15,.0f}đ",
        "",
        "Chi tiết:",
    ]
    for c in result.get("counterparties", [])[:30]:
        sign = "📥" if c["current_balance"] > 0 else "📤"
        lines.append(
            f"  {sign} {c['name'][:40]:40s} {c['current_balance']:>15,.0f}đ"
        )
    return "\n".join(lines)


@mcp.tool()
async def search_inventory(query: Optional[str] = None, category: Optional[str] = None) -> str:
    """
    Tìm item tồn kho theo mã, tên, hoặc danh mục.

    Args:
        query: Từ khoá (vd "BVB", "canvas")
        category: Lọc danh mục
    """
    params = {}
    if query:
        params["q"] = query
    if category:
        params["category"] = category
    result = await _api_get("/inventory", params)
    items = result.get("items", [])
    if not items:
        return "Không tìm thấy item nào."
    lines = [f"📦 {len(items)} item:"]
    for i in items[:30]:
        lines.append(f"  • {i['code']:20s} | {i['name'][:40]:40s} | tồn: {i['current_qty']:.2f} {i['unit']}")
    return "\n".join(lines)


# ============ HELPER ============
def _format_result(result: dict, what: str) -> str:
    # Luôn kèm tên sổ: nếu Claude gọi nhầm connector, người dùng thấy ngay ở dòng đầu.
    if result.get("duplicate"):
        return f"⚠️ [SỔ: {BOOK_NAME}] Entry '{what}' đã tồn tại (id={result['id']}). Không tạo trùng."
    msg = f"✅ [SỔ: {BOOK_NAME}] Đã ghi nhận {what} (id={result.get('id')})."
    mv = result.get("inventory_movement")
    if mv:
        kind = "nhập kho" if mv.get("type") == "inventory_in" else "xuất kho"
        msg += f" + tự động {kind} {mv.get('quantity')} đơn vị (movement id={mv.get('id')})."
    return msg


# ============ EXPOSE ASGI APP ============
# FastMCP có sẵn ASGI app cho HTTP transport
import hmac

# Bảo vệ /mcp: MẶC ĐỊNH dựa vào nginx allowlist IP outbound của Anthropic
# (160.79.104.0/21). claude.ai connector dùng OAuth — KHÔNG gửi được Bearer tĩnh,
# nên nếu bật lớp Bearer sẽ chặn luôn claude.ai. Chỉ bật khi đặt MCP_REQUIRE_BEARER=1.
MCP_AUTH_TOKEN = os.getenv("MCP_AUTH_TOKEN") or PARTY_WORLD_TOKEN
MCP_REQUIRE_BEARER = (os.getenv("MCP_REQUIRE_BEARER") or "").strip().lower() in ("1", "true", "yes")


class BearerAuthASGI:
    """ASGI middleware thuần: chặn request /mcp thiếu/sai Bearer token.
    Dùng ASGI cấp thấp (không phải BaseHTTPMiddleware) để KHÔNG đệm/đứt
    luồng streaming (SSE) của MCP. Chỉ chặn ở scope http; lifespan đi qua."""

    def __init__(self, app, token: str):
        self.app = app
        self.token = token or ""

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            headers = dict(scope.get("headers") or [])
            auth = headers.get(b"authorization", b"").decode("latin-1")
            tok = auth[7:] if auth.startswith("Bearer ") else ""
            if not (self.token and tok and hmac.compare_digest(tok, self.token)):
                await send({"type": "http.response.start", "status": 401,
                            "headers": [(b"content-type", b"application/json")]})
                await send({"type": "http.response.body",
                            "body": b'{"error":"unauthorized"}'})
                return
        await self.app(scope, receive, send)



# ============================================================
# ĐỌC SỔ THẬT (app_data) — thêm 12/2026
#
# Các công cụ phía trên ghi/đọc bảng accounting_entries, là bộ sổ thu chi đơn
# giản chạy song song. Nhóm dưới đây đọc SỔ MÀ XƯỞNG DÙNG HẰNG NGÀY: hóa đơn
# bán có dòng hàng, số hóa đơn thuế, danh mục khách và hàng hóa.
#
# CHỈ ĐỌC. Phần ghi chờ tầng `records` (GĐ 0) xong mới mở — ghi theo kiểu cả
# khối JSON sẽ tranh chấp với trình duyệt đang mở và gây lỗi 409 mất dữ liệu.
# ============================================================

def _tien(n) -> str:
    """Định dạng tiền kiểu Việt Nam: 1.234.567"""
    try:
        return f"{int(round(float(n))):,}".replace(",", ".")
    except (TypeError, ValueError):
        return str(n)


@mcp.tool()
async def so_tong_quan(ws: int = 1) -> str:
    """
    Tổng quan SỔ THẬT: phiên bản dữ liệu, sửa lần cuối lúc nào, và số lượng
    bản ghi từng mục (hóa đơn bán, hàng hóa, khách hàng, phiếu thu/chi...).

    Dùng khi cần biết sổ đang có gì trước khi tra cứu sâu hơn.
    ws: cơ sở kinh doanh (1 = sổ gốc).
    """
    r = await _api_get("/reports/so-tong-quan", {"ws": ws})
    sl = r.get("so_luong", {})
    chinh = ["salesInvoices", "purchases", "receipts", "payments", "products",
             "customers", "suppliers", "salesReturns", "payrolls"]
    dong = [f"  {k}: {sl[k]}" for k in chinh if k in sl]
    khac = {k: v for k, v in sl.items() if k not in chinh and v}
    return (f"SỔ « {BOOK_NAME} » (cơ sở #{ws})\n"
            f"Phiên bản {r.get('version')} · sửa lúc {r.get('sua_luc')} bởi {r.get('sua_boi')}\n"
            f"Kích thước dữ liệu: {_tien(r.get('kich_thuoc_byte'))} byte\n"
            + "\n".join(dong)
            + ("\n  (mục khác: " + ", ".join(f"{k} {v}" for k, v in sorted(khac.items())) + ")" if khac else ""))


@mcp.tool()
async def so_tim_hoa_don(
    tu_ngay: Optional[str] = None,
    den_ngay: Optional[str] = None,
    khach: Optional[str] = None,
    so_thue: Optional[str] = None,
    ws: int = 1,
) -> str:
    """
    Tìm HÓA ĐƠN BÁN trong sổ thật.

    tu_ngay / den_ngay: YYYY-MM-DD.
    khach: lọc theo tên khách, không cần dấu (vd "ha noi", "fahasa").
    so_thue: lọc theo số hóa đơn GTGT, khớp một phần (vd "1C26TSK-43").
    ws: cơ sở kinh doanh (1 = sổ gốc).

    Số tiền trả về là TRƯỚC thuế (cộng số lượng × đơn giá từng dòng).
    """
    p = {"ws": ws}
    if tu_ngay: p["tu"] = tu_ngay
    if den_ngay: p["den"] = den_ngay
    if khach: p["khach"] = khach
    if so_thue: p["so_thue"] = so_thue
    r = await _api_get("/reports/so-hoa-don", p)
    hd = r.get("hoa_don", [])
    if not hd:
        return f"SỔ « {BOOK_NAME} »: không có hóa đơn nào khớp."
    dong = [f"  {h['ma']} | {h['ngay']} | {h.get('so_thue') or '-'} | "
            f"{(h.get('khach') or '?')[:30]} | {h['so_dong']} dòng | {_tien(h['truoc_thue'])}"
            for h in hd]
    return (f"SỔ « {BOOK_NAME} »: {r['tim_thay']} hóa đơn, tổng trước thuế {_tien(r['tong_truoc_thue'])} đ\n"
            + "\n".join(dong))


@mcp.tool()
async def so_xem_chung_tu(ma: Optional[str] = None, so_thue: Optional[str] = None, ws: int = 1) -> str:
    """
    Xem CHI TIẾT TỪNG DÒNG HÀNG của một hóa đơn bán trong sổ thật.

    ma: mã chứng từ trong sổ (vd "HD00511").
    so_thue: hoặc tra theo số hóa đơn GTGT (vd "1C26TSK-431").
    Phải có ít nhất một trong hai.
    """
    p = {"ws": ws}
    if ma: p["ma"] = ma
    if so_thue: p["so_thue"] = so_thue
    r = await _api_get("/reports/so-chung-tu", p)
    dong = [f"  {d.get('hang') or '?'} | SL {d['sl']} × {_tien(d['don_gia'])} = {_tien(d['thanh_tien'])}"
            for d in r.get("dong", [])]
    return (f"SỔ « {BOOK_NAME} » · {r['ma']} ngày {r['ngay']}\n"
            f"Hóa đơn GTGT: {r.get('so_thue') or '-'} · thuế suất {r.get('thue_suat')}%\n"
            f"Khách: {r.get('khach') or '?'}\n"
            f"Ghi chú: {r.get('ghi_chu') or '-'}\n"
            + "\n".join(dong)
            + f"\n  TỔNG TRƯỚC THUẾ: {_tien(r['truoc_thue'])} đ")


@mcp.tool()
async def so_thieu_so_thue(tu: int = 1, den: int = 0, ws: int = 1) -> str:
    """
    Liệt kê những SỐ HÓA ĐƠN GTGT còn khuyết trong sổ — việc đầu tiên cần làm
    mỗi đợt nhập hóa đơn từ cổng thuế, để biết phải lấy từ số nào.

    tu / den: khoảng số cần soát. den=0 nghĩa là tới số cao nhất đang có.
    Lưu ý: số khuyết chưa chắc là thiếu — có thể là hóa đơn đã hủy hoặc bị
    thay thế, phải đối chiếu với cổng thuế mới kết luận được.
    """
    r = await _api_get("/reports/so-thieu-so-thue", {"ws": ws, "tu": tu, "den": den})
    thieu = r.get("thieu", [])
    return (f"SỔ « {BOOK_NAME} »: đã có {r['da_co']} hóa đơn thuế, số cao nhất {r.get('cao_nhat')}\n"
            f"Khoảng soát {r.get('khoang')}: "
            + (f"khuyết {len(thieu)} số -> " + ", ".join(str(x) for x in thieu) if thieu else "không khuyết số nào"))


@mcp.tool()
async def so_tra_cuu(tu_khoa: str = "", loai: str = "hang", ws: int = 1) -> str:
    """
    Tra DANH MỤC trong sổ thật: hàng hóa, khách hàng hoặc nhà cung cấp.
    Tìm không dấu, khớp một phần cả tên lẫn mã.

    loai: "hang" (mặc định) | "khach" | "ncc".
    tu_khoa: để trống thì trả về danh sách đầu tiên.
    """
    r = await _api_get("/reports/so-tra-cuu", {"ws": ws, "loai": loai, "q": tu_khoa})
    kq = r.get("ket_qua", [])
    if not kq:
        return f"SỔ « {BOOK_NAME} »: không tìm thấy « {tu_khoa} » trong danh mục {loai}."
    if loai == "hang":
        dong = [f"  {k.get('ma') or '-'} | {k.get('ten')} | {k.get('dvt') or ''} | "
                f"giá {_tien(k.get('gia'))} | giá vốn {_tien(k.get('gia_von'))}" for k in kq]
    else:
        dong = [f"  {k.get('ma') or '-'} | {k.get('ten')} | MST {k.get('mst') or '-'}" for k in kq]
    return f"SỔ « {BOOK_NAME} »: {r['tim_thay']} kết quả cho « {tu_khoa} »\n" + "\n".join(dong)


app = mcp.streamable_http_app()
if MCP_REQUIRE_BEARER:
    app = BearerAuthASGI(app, MCP_AUTH_TOKEN)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8765)
