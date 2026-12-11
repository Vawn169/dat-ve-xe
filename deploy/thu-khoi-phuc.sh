#!/usr/bin/env bash
# Thử khôi phục một bản sao lưu vào database TẠM (datve_thu_khoi_phuc), đếm dữ liệu rồi xóa database tạm.
# Không đụng database đang chạy. Dùng: deploy/thu-khoi-phuc.sh [file.dump]  (bỏ trống = bản mới nhất)
set -euo pipefail
BACKUP_DIR=${BACKUP_DIR:-/var/backups/datve}
DIR=$(cd "$(dirname "$0")/.." && pwd)
set -a; . "$DIR/deploy/db.env"; set +a
PG_CONTAINER=${PG_CONTAINER:-$(docker ps --filter "label=com.docker.compose.service=postgres" --format '{{.Names}}' | head -1)}
FILE=${1:-$(ls -t "$BACKUP_DIR"/datve-*.dump | head -1)}
TMP=datve_thu_khoi_phuc
psql() { docker exec -i "$PG_CONTAINER" psql -U "$POSTGRES_USER" -v ON_ERROR_STOP=1 -qtA "$@"; }

echo "Thử khôi phục: $FILE"
psql -d postgres -c "DROP DATABASE IF EXISTS $TMP" -c "CREATE DATABASE $TMP"
trap 'psql -d postgres -c "DROP DATABASE IF EXISTS $TMP" >/dev/null' EXIT
docker exec -i "$PG_CONTAINER" pg_restore -U "$POSTGRES_USER" -d "$TMP" --no-owner --exit-on-error < "$FILE"
for t in users trips bookings payments refunds; do
  printf '%-10s %s dòng\n' "$t" "$(psql -d "$TMP" -c "SELECT COUNT(*) FROM $t")"
done
echo "Đơn mới nhất trong bản sao lưu: $(psql -d "$TMP" -c "SELECT MAX(created_at) FROM bookings")"
echo "KHÔI PHỤC THỬ ĐẠT"
