/** Nhận tên thành phố khách gõ (không dấu, tên gọi khác) → tên chuẩn có dấu để hiển thị. Khớp với backend/src/common/cities.ts */
export const stripVN = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

const CITIES: { label: string; names: string[] }[] = [
  { label: 'TP. Hồ Chí Minh', names: ['ho chi minh', 'tp hcm', 'tphcm', 'hcm', 'sai gon', 'saigon', 'sg', 'thanh pho ho chi minh', 'tp ho chi minh'] },
  { label: 'Hà Nội', names: ['ha noi', 'hanoi', 'hn', 'thu do'] },
  { label: 'Đà Lạt', names: ['da lat', 'dalat', 'lam dong'] },
  { label: 'Cần Thơ', names: ['can tho', 'cantho', 'tay do'] },
  { label: 'Nha Trang', names: ['nha trang', 'nhatrang', 'khanh hoa'] },
  { label: 'Sa Pa', names: ['sa pa', 'sapa', 'lao cai'] },
  { label: 'Vũng Tàu', names: ['vung tau', 'vungtau', 'vt', 'ba ria vung tau', 'brvt'] },
  { label: 'Hải Phòng', names: ['hai phong', 'haiphong', 'hp', 'dat cang'] },
];

/** Tên chuẩn nếu nhận ra, không thì trả lại chữ khách gõ */
export function cityLabel(input: string): string {
  const q = stripVN(input).replace(/^(thanh pho|tp|tinh) /, '');
  if (!q) return input;
  const hit = CITIES.find((c) => c.names.includes(q) || stripVN(c.label).replace(/^tp /, '') === q || (q.length >= 4 && c.names.some((n) => n.startsWith(q))));
  return hit ? hit.label : input;
}
