/** Khoá vượt giới hạn cho test tải: chỉ có tác dụng khi đặt LOADTEST_KEY đủ dài và gửi đúng */
const { isLoadTest } = require('../../../src/middlewares/rateLimit.middleware');

const req = (key) => ({ get: (h) => (h === 'x-loadtest-key' ? key : undefined) });

afterEach(() => { delete process.env.LOADTEST_KEY; });

test('không đặt LOADTEST_KEY → không ai vượt được', () => {
  expect(isLoadTest(req('bat_ky_gia_tri_nao_1234'))).toBe(false);
});

test('đúng khoá → vượt; sai / thiếu → không', () => {
  process.env.LOADTEST_KEY = 'k6_khoa_bi_mat_0123456789';
  expect(isLoadTest(req('k6_khoa_bi_mat_0123456789'))).toBe(true);
  expect(isLoadTest(req('k6_khoa_bi_mat_0123456780'))).toBe(false);
  expect(isLoadTest(req(undefined))).toBe(false);
});

test('khoá quá ngắn (< 16 ký tự) bị bỏ qua để tránh đặt nhầm khoá dễ đoán', () => {
  process.env.LOADTEST_KEY = 'ngan';
  expect(isLoadTest(req('ngan'))).toBe(false);
});
