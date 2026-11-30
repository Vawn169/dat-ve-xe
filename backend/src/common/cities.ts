/**
 * Nhận diện tên thành phố: bỏ dấu, bỏ "TP.", hiểu tên gọi khác (Sài Gòn = TP. Hồ Chí Minh).
 * Dùng chung cho ô tìm chuyến (F05) và chatbot (F27).
 */

/** Bỏ dấu tiếng Việt, chữ thường, gộp khoảng trắng */
export const stripVN = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Bỏ tiền tố hành chính để "TP. Hồ Chí Minh", "Thành phố Hồ Chí Minh", "Hồ Chí Minh" coi như một */
const core = (s: string) => stripVN(s).replace(/^(thanh pho|tp|tinh) /, '');

/** Tên gọi khác (đã bỏ dấu). Khóa là tên lõi của thành phố trong dữ liệu. */
export const CITY_ALIASES: { key: string; names: string[] }[] = [
  { key: 'ho chi minh', names: ['ho chi minh', 'tp hcm', 'tphcm', 'hcm', 'sai gon', 'saigon', 'sg', 'thanh pho ho chi minh'] },
  { key: 'ha noi', names: ['ha noi', 'hanoi', 'hn', 'thu do'] },
  { key: 'da lat', names: ['da lat', 'dalat', 'lam dong'] },
  { key: 'can tho', names: ['can tho', 'cantho', 'tay do'] },
  { key: 'nha trang', names: ['nha trang', 'nhatrang', 'khanh hoa'] },
  { key: 'sa pa', names: ['sa pa', 'sapa', 'lao cai'] },
  { key: 'vung tau', names: ['vung tau', 'vungtau', 'vt', 'ba ria vung tau', 'brvt'] },
  { key: 'hai phong', names: ['hai phong', 'haiphong', 'hp', 'dat cang'] },
];

/** Tên lõi của các thành phố khớp với chữ khách gõ (có/không dấu, tên gọi khác, gõ một phần) */
export function matchCityKeys(query: string): string[] {
  const q = core(query);
  if (!q) return [];
  const keys = new Set<string>();
  for (const c of CITY_ALIASES) {
    if (c.names.some((n) => n === q) || c.key.includes(q) || (q.length >= 4 && c.names.some((n) => n.startsWith(q)))) keys.add(c.key);
  }
  if (!keys.size) keys.add(q); // thành phố chưa có trong danh sách: so trực tiếp tên đã bỏ dấu
  return [...keys];
}

/** Lọc trong danh sách tên thành phố có thật trong dữ liệu những tên khớp với chữ khách gõ */
export function resolveCities(query: string, allCities: string[]): string[] {
  if (!core(query)) return allCities; // để trống: mọi nơi
  const keys = matchCityKeys(query);
  return allCities.filter((c) => {
    const k = core(c);
    return keys.some((q) => k === q || k.includes(q));
  });
}

/** Tìm các thành phố được nhắc tới trong một câu (chatbot), theo thứ tự xuất hiện */
export function findCitiesInText(text: string): string[] {
  const t = ` ${stripVN(text)} `;
  const found: { key: string; at: number }[] = [];
  for (const c of CITY_ALIASES) {
    let best = -1;
    for (const n of c.names) {
      const i = t.indexOf(` ${n} `);
      if (i >= 0 && (best < 0 || i < best)) best = i;
    }
    if (best >= 0) found.push({ key: c.key, at: best });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.key);
}

/** Tên hiển thị có dấu của tên lõi */
export const CITY_LABEL: Record<string, string> = {
  'ho chi minh': 'TP. Hồ Chí Minh', 'ha noi': 'Hà Nội', 'da lat': 'Đà Lạt', 'can tho': 'Cần Thơ',
  'nha trang': 'Nha Trang', 'sa pa': 'Sa Pa', 'vung tau': 'Vũng Tàu', 'hai phong': 'Hải Phòng',
};
