const mongoose = require('mongoose');

/**
 * Caption — phụ đề GỐC của video (lời thoại đúng ngôn ngữ người nói), mỗi video 1 bản ghi.
 * Tạo tự động khi video xử lý xong: AI nhận diện ngôn ngữ rồi nhận dạng lời thoại.
 * Bản lồng tiếng dịch từ đây, nên phụ đề gốc đúng thì bản dịch mới đúng.
 */
const captionSchema = new mongoose.Schema(
  {
    videoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Video', required: true, unique: true },
    // pending: chờ xử lý · processing: đang nhận dạng · done: có phụ đề
    // none: video không có lời thoại · failed: lỗi (xem error)
    status: { type: String, enum: ['pending', 'processing', 'done', 'none', 'failed'], default: 'pending' },
    lang: { type: String, default: null }, // mã ngôn ngữ AI nhận diện, VD 'en' (có thể ngoài danh sách hỗ trợ)
    langProbability: { type: Number, default: null }, // độ tin cậy khi nhận diện (1 = người đăng chỉ định)
    text: { type: String, default: null },
    segments: { type: [{ _id: false, start: Number, end: Number, text: String }], default: undefined },
    subtitleUrl: { type: String, default: null }, // file WebVTT
    model: { type: String, default: null },
    error: { type: String, default: null },
    jobId: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Caption', captionSchema);
