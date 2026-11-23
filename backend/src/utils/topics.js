/**
 * Chủ đề cho màn hình "Chọn sở thích" (cold start). Chọn 1 chủ đề → cộng sẵn điểm cho các hashtag
 * của chủ đề đó trong hồ sơ sở thích. Hashtag khớp với video mẫu (`npm run seed:videos`).
 */
const TOPICS = [
  { key: 'dulich', name: 'Du lịch', emoji: '✈️', tags: ['dulich', 'travel', 'vietnam', 'phuot', 'checkin'] },
  { key: 'amthuc', name: 'Ẩm thực', emoji: '🍜', tags: ['amthuc', 'food', 'monngon', 'nauan', 'cooking'] },
  { key: 'thucung', name: 'Thú cưng', emoji: '🐶', tags: ['thucung', 'pet', 'cute', 'meo', 'cho'] },
  { key: 'thethao', name: 'Thể thao & Gym', emoji: '💪', tags: ['thethao', 'gym', 'fitness', 'workout', 'bongda'] },
  { key: 'thiennhien', name: 'Thiên nhiên', emoji: '🌿', tags: ['thiennhien', 'nature', 'chualanh', 'relax'] },
  { key: 'congnghe', name: 'Công nghệ', emoji: '💻', tags: ['congnghe', 'tech', 'laptrinh', 'coding', 'setup'] },
  { key: 'thoitrang', name: 'Thời trang', emoji: '👗', tags: ['thoitrang', 'fashion', 'ootd', 'phoido', 'makeup'] },
  { key: 'amnhac', name: 'Âm nhạc & Nhảy', emoji: '🎵', tags: ['amnhac', 'music', 'dance', 'cover', 'nhay'] },
  { key: 'xeco', name: 'Xe cộ', emoji: '🚗', tags: ['xeco', 'car', 'oto', 'xemay', 'motorbike'] },
  { key: 'doisong', name: 'Đời sống', emoji: '🌤️', tags: ['doisong', 'lifestyle', 'vlog', 'dailyvlog', 'sinhvien'] },
];

const byKey = new Map(TOPICS.map((t) => [t.key, t]));

module.exports = { TOPICS, getTopic: (key) => byKey.get(key) || null };
