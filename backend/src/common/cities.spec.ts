import { findCitiesInText, resolveCities } from './cities';

const ORIGINS = ['TP. Hồ Chí Minh', 'Hà Nội'];
const DESTS = ['Đà Lạt', 'Nha Trang', 'Cần Thơ', 'TP. Hồ Chí Minh', 'Vũng Tàu', 'Sa Pa', 'Hải Phòng'];

describe('Nhận tên thành phố khi tìm chuyến', () => {
  it.each([
    ['sai gon', ORIGINS, ['TP. Hồ Chí Minh']],
    ['Sài Gòn', ORIGINS, ['TP. Hồ Chí Minh']],
    ['tp hcm', ORIGINS, ['TP. Hồ Chí Minh']],
    ['Hồ Chí Minh', ORIGINS, ['TP. Hồ Chí Minh']],
    ['hn', ORIGINS, ['Hà Nội']],
    ['da lat', DESTS, ['Đà Lạt']],
    ['dalat', DESTS, ['Đà Lạt']],
    ['vung tau', DESTS, ['Vũng Tàu']],
    ['hai phong', DESTS, ['Hải Phòng']],
    ['sapa', DESTS, ['Sa Pa']],
    ['Đà Nẵng', DESTS, []],
  ])('"%s" khớp đúng', (q, all, want) => expect(resolveCities(q, all)).toEqual(want));

  it('để trống thì lấy mọi nơi', () => expect(resolveCities('  ', DESTS)).toEqual(DESTS));
});

describe('Chatbot nhận thành phố trong câu', () => {
  it('Vũng Tàu và Hải Phòng', () => {
    expect(findCitiesInText('mai co xe sai gon di vung tau khong')).toEqual(['ho chi minh', 'vung tau']);
    expect(findCitiesInText('Hà Nội về Hải Phòng tối nay')).toEqual(['ha noi', 'hai phong']);
  });
});
