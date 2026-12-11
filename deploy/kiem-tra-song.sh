#!/usr/bin/env bash
# Ping /api/health (server + PostgreSQL + Redis). Chạy bằng cron mỗi 5 phút, xem DEPLOY.md mục 7.
#   HEALTH_URL           ví dụ https://datve.ten-mien.vn/api/health
#   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID  (tùy chọn) gửi tin báo về Telegram khi server chết / sống lại
set -uo pipefail
HEALTH_URL=${HEALTH_URL:?Đặt HEALTH_URL}
STATE=${STATE_FILE:-/tmp/datve-health.state}
notify() {
  echo "$(date -Is) $1"
  if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
    curl -fsS -m 10 "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" --data-urlencode "text=$1" >/dev/null || true
  fi
}
prev=$(cat "$STATE" 2>/dev/null || echo ok)
if curl -fsS -m 10 "$HEALTH_URL" | grep -q '"status":"ok"'; then
  [ "$prev" = down ] && notify "Web đặt vé đã chạy lại: $HEALTH_URL"
  echo ok > "$STATE"
else
  # Chỉ báo lần đầu phát hiện chết, không báo lặp mỗi 5 phút
  [ "$prev" = ok ] && notify "WEB ĐẶT VÉ KHÔNG PHẢN HỒI: $HEALTH_URL"
  echo down > "$STATE"
  exit 1
fi
