const mongoose = require('mongoose');

/**
 * Lịch sử tìm kiếm — dùng cho: "Tìm kiếm gần đây", gợi ý từ khoá (của mình + phổ biến),
 * học sở thích từ từ khoá và từ video được bấm vào trong kết quả.
 * Tài khoản theo userId, khách theo guestId (X-Guest-Id). Tự xoá sau 180 ngày.
 */
const TTL_DAYS = 180;

const searchLogSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    guestId: { type: String, default: null, maxlength: 64 },
    query: { type: String, required: true, maxlength: 100 }, // như người dùng gõ (đã trim)
    norm: { type: String, required: true, maxlength: 100 }, // chữ thường, gộp khoảng trắng — để gom / so khớp
    resultCount: { type: Number, default: 0 },
    // Video bấm vào từ trang kết quả (trong 30 phút sau khi tìm)
    clicks: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Video' }],
    // Người dùng xoá khỏi "Tìm kiếm gần đây" → ẩn khỏi lịch sử, vẫn tính vào thống kê từ khoá phổ biến
    hiddenAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

searchLogSchema.index({ userId: 1, createdAt: -1 });
searchLogSchema.index({ guestId: 1, createdAt: -1 }, { partialFilterExpression: { guestId: { $type: 'string' } } });
searchLogSchema.index({ norm: 1, createdAt: -1 });
searchLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: TTL_DAYS * 24 * 3600 });

module.exports = mongoose.model('SearchLog', searchLogSchema);
