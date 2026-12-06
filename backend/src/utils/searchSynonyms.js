/**
 * Từ đồng nghĩa / viết tắt / tiếng Anh tương đương cho tìm kiếm.
 * Mỗi nhóm là các cách gọi cùng một thứ; viết KHÔNG DẤU (so khớp sau khi fold).
 * Từ khoá chứa một cách gọi (nguyên từ) → tìm thêm các cách gọi còn lại.
 * Thêm nhóm mới: chỉ cần sửa danh sách này. Tránh từ một âm tiết dễ trùng sau khi bỏ dấu
 * ("mèo" / "mẹo" đều thành "meo", "chó" / "cho", "hài" / "hai") → dùng cụm hai từ.
 */
const { fold } = require('./textFold');

const GROUPS = [
  ['khong', 'ko', 'hok'],
  ['dien thoai', 'dt', 'smartphone', 'phone'],
  ['bong da', 'da bong', 'football', 'soccer'],
  ['bong ro', 'basketball'],
  ['con meo', 'cat', 'meow'],
  ['con cho', 'dog', 'cun con', 'puppy'],
  ['nau an', 'nau nuong', 'cooking', 'lam bep'],
  ['am thuc', 'do an', 'mon an', 'food'],
  ['du lich', 'travel', 'phuot'],
  ['am nhac', 'nhac', 'music', 'bai hat', 'song'],
  ['nhay', 'dance', 'vu dao'],
  ['hai huoc', 'funny', 'comedy'],
  ['tro choi', 'game', 'gaming', 'choi game'],
  ['hoc tap', 'study', 'giao duc'],
  ['lam dep', 'trang diem', 'makeup', 'beauty'],
  ['thoi trang', 'fashion', 'outfit', 'ootd'],
  ['the thao', 'sport', 'sports'],
  ['tap gym', 'gym', 'the hinh', 'workout'],
  ['oto', 'o to', 'xe hoi', 'car'],
  ['xe may', 'motorbike', 'moto'],
  ['cong nghe', 'tech', 'technology'],
  ['huong dan', 'tutorial', 'cach lam', 'how to'],
  ['dang yeu', 'de thuong', 'cute'],
  ['ha noi', 'hn', 'hanoi'],
  ['sai gon', 'sg', 'tphcm', 'hcm', 'ho chi minh'],
  ['viet nam', 'vn', 'vietnam'],
  ['tieng anh', 'english'],
  ['phim', 'movie', 'film'],
  ['review', 'danh gia'],
].map((g) => g.map(fold));

const MAX_VARIANTS = 4;

/**
 * Các cách viết khác của từ khoá (đã fold), gồm cả bản gốc ở đầu.
 *   variants('đt samsung') → ['dt samsung', 'dien thoai samsung', 'smartphone samsung', 'phone samsung']
 */
function variants(q) {
  const base = fold(q);
  const out = [base];
  const padded = ` ${base} `;
  for (const group of GROUPS) {
    const hit = group.find((term) => padded.includes(` ${term} `));
    if (!hit) continue;
    for (const alt of group) {
      if (alt === hit) continue;
      const v = padded.replace(` ${hit} `, ` ${alt} `).trim();
      if (!out.includes(v)) out.push(v);
      if (out.length >= MAX_VARIANTS) return out;
    }
  }
  return out;
}

module.exports = { variants, GROUPS };
