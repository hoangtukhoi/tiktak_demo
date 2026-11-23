const mongoose = require('mongoose');

/**
 * Hồ sơ sở thích của người dùng — dùng cho feed "Dành cho bạn".
 *   tags:     { hashtag: điểm }   (âm = không thích)
 *   creators: { userId: điểm }    (mức thân với từng tác giả)
 * Điểm giảm dần theo thời gian (xem interest.service.js), mỗi map chỉ giữ các mục mạnh nhất.
 */
const userInterestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    tags: { type: mongoose.Schema.Types.Mixed, default: {} },
    creators: { type: mongoose.Schema.Types.Mixed, default: {} },
    // Số tín hiệu đã ghi — hồ sơ mới (< WARMUP_EVENTS) học nhanh hơn, feed khám phá nhiều hơn
    eventCount: { type: Number, default: 0 },
    // Mốc tính suy giảm điểm
    decayedAt: { type: Date, default: Date.now },
    // Video đã bấm "Không quan tâm" (không bao giờ gợi ý lại; giữ 300 video gần nhất)
    hidden: [{ type: mongoose.Schema.Types.ObjectId }],
    // Đã chọn sở thích ở màn hình chào (hoặc bỏ qua) → không hỏi lại
    onboardedAt: { type: Date, default: null },
  },
  { timestamps: true, minimize: false }
);

module.exports = mongoose.model('UserInterest', userInterestSchema);
