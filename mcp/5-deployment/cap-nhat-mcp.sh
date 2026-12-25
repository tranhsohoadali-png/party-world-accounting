#!/usr/bin/env bash
# ============================================================
# Cập nhật máy chủ MCP + khóa cửa bằng địa chỉ bí mật.  CHẠY TRÊN VPS:
#
#   cd /var/www/ketoan && git pull
#   sudo bash mcp/5-deployment/cap-nhat-mcp.sh          # sổ tranh (Ke toan DALI)
#   sudo bash mcp/5-deployment/cap-nhat-mcp.sh 365      # sổ bóng bay (Chi tieu 365)
#
# Sau khi chạy, cửa MCP dời sang /mcp-<khóa>; địa chỉ cũ trả 404. Khóa sinh ngay trên VPS, chỉ in ra
# màn hình này, KHÔNG đưa vào repo.
#
# Chạy lại bao nhiêu lần cũng được: khóa cũ giữ nguyên. Muốn ĐỔI khóa (lỡ lộ): thêm chữ doi-khoa.
# Kiểm không đạt thì tự trả lại bản cũ.
# ============================================================
set -Eeuo pipefail

SO=tranh; DOI_KHOA=0
for a in "$@"; do case "$a" in
  365) SO=365 ;;
  doi-khoa) DOI_KHOA=1 ;;
  *) echo "Tham số lạ: $a (chỉ nhận: 365, doi-khoa)"; exit 2 ;;
esac; done

WEB=${WEB:-/var/www/ketoan}; HETHONG=${HETHONG:-/etc/systemd/system}; SAOLUU=${SAOLUU:-/root/backups}
MIEN=ketoan.tranhdali.vn
if [ "$SO" = 365 ]; then
  DV=mcp-365; OPT=${OPT:-/opt/mcp-365}; CONG=8766; CUA=/mcp-365; API=""; SO_THAT=0; TEN="Chi tieu 365"
else
  DV=mcp-ketoan-dali; OPT=${OPT:-/opt/mcp-ketoan-dali}; CONG=8765; CUA=/mcp; API=$WEB/api/v1; SO_THAT=1; TEN="Ke toan DALI"
fi
NGUON=$WEB/mcp; DROP=$HETHONG/$DV.service.d; CONF=$DROP/khoa-cua.conf
BK=$SAOLUU/$(date +%Y%m%d-%H%M%S)-$DV

loi() { echo "❌ $*" >&2; exit 1; }
[ -w "$HETHONG" ] || loi "Phải chạy bằng sudo."
[ -d "$OPT" ] || loi "Không thấy $OPT. Dịch vụ $DV chưa được cài trên máy này."

echo "1. Kiểm mã nguồn mới"
grep -q MCP_SECRET_PATH "$NGUON/3-mcp-server/server.py" || loi "Mã nguồn còn cũ. Chạy: cd $WEB && git pull"
PY=$OPT/venv/bin/python3; [ -x "$PY" ] || PY=python3
"$PY" -c 'import ast,sys; ast.parse(open(sys.argv[1],encoding="utf-8").read())' "$NGUON/3-mcp-server/server.py"
if [ -n "$API" ]; then for f in so_tinh reports; do php -l "$NGUON/2-php-api/api/v1/$f.php" >/dev/null || loi "$f.php sai cú pháp"; done; fi

echo "2. Sao lưu bản đang chạy vào $BK"
mkdir -p "$BK" "$DROP"; chmod 700 "$BK"
cp -p "$OPT/server.py" "$BK/"
if [ -n "$API" ]; then for f in so_tinh reports; do [ -f "$API/$f.php" ] && cp -p "$API/$f.php" "$BK/" || true; done; fi
[ -f "$CONF" ] && cp -p "$CONF" "$BK/" || true

quay_lui() {
  trap - ERR
  echo "↩️  Không đạt, đang trả lại bản cũ..." >&2
  cp -p "$BK/server.py" "$OPT/"
  if [ -n "$API" ]; then
    # reports.php TRƯỚC: bản cũ không cần so_tinh.php, nên để file thừa đó lại cũng vô hại
    for f in reports so_tinh; do [ -f "$BK/$f.php" ] && cp -p "$BK/$f.php" "$API/" || true; done
  fi
  if [ -f "$BK/khoa-cua.conf" ]; then cp -p "$BK/khoa-cua.conf" "$CONF"; else rm -f "$CONF"; fi
  systemctl daemon-reload; systemctl restart "$DV" || true
  echo "❌ Đã trả lại bản cũ, sổ vẫn dùng như trước. Gửi nội dung màn hình này lại để xem lỗi." >&2
  exit 1
}
trap quay_lui ERR

echo "3. Chép bản mới"
if [ -n "$API" ]; then   # so_tinh.php TRƯỚC, vì reports.php cần nó
  for f in so_tinh reports; do install -m 644 "$NGUON/2-php-api/api/v1/$f.php" "$API/$f.php"; done
fi
install -m 644 "$NGUON/3-mcp-server/server.py" "$OPT/server.py"

echo "4. Khóa cửa"
KHOA=$(sed -n 's/^Environment="MCP_SECRET_PATH=\(.*\)"$/\1/p' "$CONF" 2>/dev/null || true)
if [ -z "$KHOA" ] || [ "$DOI_KHOA" = 1 ]; then KHOA=$(openssl rand -hex 24); fi
( umask 077; printf '[Service]\nEnvironment="MCP_SECRET_PATH=%s"\nEnvironment="PW_SO_THAT=%s"\n' "$KHOA" "$SO_THAT" > "$CONF" )
systemctl daemon-reload
systemctl restart "$DV"

echo "5. Kiểm"
BAT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"kiem","version":"1"}}}'
goi() { curl -sk -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$MIEN:443:127.0.0.1" -X POST "$1" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d "$BAT" || true; }
MA=000
for _ in $(seq 1 20); do MA=$(goi "http://127.0.0.1:$CONG/mcp-$KHOA"); [ "$MA" = 200 ] && break; sleep 1; done
[ "$MA" = 200 ] || { echo "   Máy chủ MCP không trả lời đúng (mã $MA). Xem: journalctl -u $DV -n 30" >&2; false; }
echo "   ✓ máy chủ chạy"
MA=$(goi "https://$MIEN$CUA-$KHOA")
[ "$MA" = 200 ] || { echo "   Đi qua nginx bằng địa chỉ mới không được (mã $MA)" >&2; false; }
echo "   ✓ địa chỉ mới đi qua nginx được"
MA=$(goi "https://$MIEN$CUA")
[ "$MA" = 404 ] || { echo "   Địa chỉ cũ $CUA đáng lẽ phải trả 404, đang trả $MA" >&2; false; }
echo "   ✓ địa chỉ cũ đã đóng"
trap - ERR

cat <<HET

✅ XONG. Bản cũ lưu ở $BK

Vào claude.ai > Settings > Connectors: xóa connector "$TEN" cũ, rồi thêm lại
(Add custom connector) với đúng tên cũ và địa chỉ này:

    https://$MIEN$CUA-$KHOA

⚠️  Địa chỉ này LÀ chìa khóa của sổ: đừng gửi cho ai, đừng dán vào chat, đừng chụp màn hình phần này.
HET
