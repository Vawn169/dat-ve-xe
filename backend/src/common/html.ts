const MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Vô hiệu hóa HTML trong dữ liệu do người dùng nhập trước khi ghép vào email (chống chèn link lừa đảo) */
export const escapeHtml = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => MAP[c]);
