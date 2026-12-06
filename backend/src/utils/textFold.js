/**
 * Chuẩn hoá chữ cho tìm kiếm: chữ thường, bỏ dấu tiếng Việt (đ → d), bỏ ký tự đặc biệt.
 *   fold('Bún bò Huế!!') → 'bun bo hue'
 * Dùng chung cho chỉ mục tìm kiếm (Video.searchText) và từ khoá người dùng gõ → gõ có dấu
 * hay không dấu đều khớp.
 */
const fold = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Các từ (đã fold) của một chuỗi */
const words = (s) => fold(s).split(' ').filter(Boolean);

/** Khoảng cách Levenshtein (số lần thêm / xoá / thay 1 ký tự) — dừng sớm khi vượt `max` */
function levenshtein(a, b, max = Infinity) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

module.exports = { fold, words, levenshtein };
