#!/usr/bin/env bash
# Sao lưu database hằng ngày (chạy bằng cron, xem DEPLOY.md mục 6).
#   BACKUP_DIR  thư mục chứa bản sao lưu (mặc định /var/backups/datve)
#   KEEP_DAYS   giữ bao nhiêu ngày (mặc định 14)
#   PG_CONTAINER tên container Postgres (mặc định: container của dịch vụ postgres trong docker-compose.prod.yml)
set -euo pipefail
BACKUP_DIR=${BACKUP_DIR:-/var/backups/datve}
KEEP_DAYS=${KEEP_DAYS:-14}
DIR=$(cd "$(dirname "$0")/.." && pwd)
set -a; . "$DIR/deploy/db.env"; set +a
PG_CONTAINER=${PG_CONTAINER:-$(docker ps --filter "label=com.docker.compose.service=postgres" --format '{{.Names}}' | head -1)}
[ -n "$PG_CONTAINER" ] || { echo "Không tìm thấy container Postgres đang chạy" >&2; exit 1; }

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
FILE="$BACKUP_DIR/datve-$(date +%Y%m%d-%H%M%S).dump"
# -Fc: định dạng nén của pg_dump, khôi phục bằng pg_restore. Ghi ra file tạm rồi mới đổi tên: không để lại bản dở dang.
docker exec "$PG_CONTAINER" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$FILE.tmp"
[ -s "$FILE.tmp" ] || { echo "Bản sao lưu rỗng" >&2; rm -f "$FILE.tmp"; exit 1; }
mv "$FILE.tmp" "$FILE"; chmod 600 "$FILE"
find "$BACKUP_DIR" -name 'datve-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) Đã sao lưu $FILE ($(du -h "$FILE" | cut -f1))"
