const mongoose = require('mongoose');

const videoSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 2000, default: '' },
    hashtags: [{ type: String, lowercase: true }],
    // URLs
    originalUrl: { type: String, default: null },  // file gốc trên S3
    hlsUrl: { type: String, default: null },        // master.m3u8
    thumbnailUrl: { type: String, default: null },
    // Người đăng tự chọn ảnh bìa → bước transcode không tự tạo ảnh bìa đè lên
    customThumbnail: { type: Boolean, default: false },
    // Metadata
    durationMs: { type: Number, default: 0 },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    sizeBytes: { type: Number, default: 0 },
    // Lần đầu xử lý xong (quét + nén) — đo thời gian chuyển mã; video cũ không có trường này
    processedAt: { type: Date, default: null },
    // Trạng thái xử lý
    status: {
      type: String,
      enum: ['uploading', 'processing', 'ready', 'failed', 'deleted'],
      default: 'uploading',
    },
    // Kiểm duyệt
    moderationStatus: {
      type: String,
      enum: ['pending', 'approved', 'removed', 'flagged'],
      default: 'pending',
    },
    flagReason: { type: String, default: null },
    // Lý do admin gỡ video (hiện cho chủ video trong thông báo)
    removeReason: { type: String, default: null, maxlength: 300 },
    // Chủ video đang bị khoá tài khoản → video ẩn với mọi người (đặt lúc khoá / gỡ lúc mở khoá)
    authorBanned: { type: Boolean, default: false },
    // Kiểm duyệt tự động giữ lại (chờ duyệt / bị chặn) → chỉ chủ video và admin xem được, gỡ khi admin duyệt.
    // Khác với 'flagged' do báo cáo: video bị báo cáo vẫn xem được cho tới khi admin gỡ.
    moderationHold: { type: Boolean, default: false },
    moderation: {
      // Điểm NSFW cao nhất trong các khung hình (0–1)
      score: { type: Number, default: null },
      // model | none (chưa quét được)
      source: { type: String, default: null },
    },
    reportCount: { type: Number, default: 0 },
    // Tương tác
    viewCount: { type: Number, default: 0 },
    likeCount: { type: Number, default: 0 },
    commentCount: { type: Number, default: 0 },
    shareCount: { type: Number, default: 0 },
    saveCount: { type: Number, default: 0 },
    repostCount: { type: Number, default: 0 },
    // Thống kê thời gian xem (không tính chủ video tự xem) — feed "Dành cho bạn" dùng để chấm chất lượng:
    // views = số lượt xem có ghi thời gian, completes = số lượt xem hết, ratioSum = tổng tỉ lệ đã xem (0..1)
    watchStats: {
      views: { type: Number, default: 0 },
      completes: { type: Number, default: 0 },
      ratioSum: { type: Number, default: 0 },
    },
    // Nhóm lượt xem cho video mới (cold start): 0 → 1 → 2 → 3 (đã qua thử nghiệm), −1 = dừng đẩy.
    // Video ở nhóm 0/1 chưa đủ lượt xem của nhóm được chèn vào vị trí khám phá của feed;
    // đủ lượt xem thì job (jobs/videoPool.job.js) so chất lượng với mặt bằng chung để lên / dừng.
    poolLevel: { type: Number, default: 0, min: -1, max: 3 },
    poolUpdatedAt: { type: Date, default: null },
    // Người được tag trong mô tả video (@username)
    mentions: [
      {
        _id: false,
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        username: String,
      },
    ],
    // Cài đặt
    // Ai được xem: public = mọi người | friends = bạn bè (theo dõi lẫn nhau) | private = chỉ mình tôi.
    // isPrivate được tự đồng bộ = (visibility !== 'public') để mọi truy vấn "công khai" cũ
    // (isPrivate: false) tự loại video bạn bè / riêng tư khỏi feed, tìm kiếm...
    visibility: { type: String, enum: ['public', 'friends', 'private'], default: undefined },
    isPrivate: { type: Boolean, default: false },
    // Bản nháp: chỉ chủ video thấy (tab "Bản nháp" trên hồ sơ)
    isDraft: { type: Boolean, default: false },
    // Hẹn giờ đăng: trước thời điểm này video chỉ chủ video thấy; null = đăng ngay
    scheduledAt: { type: Date, default: null },
    // Đã gửi thông báo tag (@) cho video hẹn giờ lúc tới giờ đăng chưa
    scheduledNotifiedAt: { type: Date, default: null },
    // Tuỳ chọn AI khi tải lên
    // Ngôn ngữ nói trong video: AI tự nhận diện khi tạo phụ đề gốc (models/Caption.js),
    // trừ khi người đăng tự chọn lúc tải lên (sourceLangManual = true)
    sourceLang: { type: String, default: 'vi', maxlength: 10 },
    sourceLangManual: { type: Boolean, default: false },
    autoCaption: { type: Boolean, default: false },
    dubLangs: [{ type: String, maxlength: 10 }],
    // Ghim lên đầu hồ sơ (tối đa 3 video / người); null = không ghim
    pinnedAt: { type: Date, default: null },
    allowComment: { type: Boolean, default: true },
    allowDuet: { type: Boolean, default: true },
    // Duet
    duetOfVideoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Video', default: null },
    // Audio tracks đã dịch (tham chiếu sang AudioTrack)
    audioTracks: [{ type: mongoose.Schema.Types.ObjectId, ref: 'AudioTrack' }],

    // ── Tìm kiếm (searchIndex.service tự cập nhật, không sửa tay) ──
    // Chữ thường, bỏ dấu: tiêu đề | hashtag | tác giả | mô tả | đầu phụ đề → tìm không dấu, gõ dở
    searchText: { type: String, default: null, select: false },
    captionText: { type: String, default: null, select: false }, // đầu phụ đề gốc (Atlas Search)
    authorName: { type: String, default: null }, // username tác giả lúc lập chỉ mục
    searchIndexedAt: { type: Date, default: null },
    // Vector nội dung (multilingual-e5-small, 384 số) — tìm theo ý nghĩa
    embedding: { type: [Number], default: undefined, select: false },
    embeddingHash: { type: String, default: null, select: false }, // băm văn bản đã nhúng → biết khi nào cần làm lại
    embeddingTriedAt: { type: Date, default: null, select: false },
  },
  { timestamps: true }
);

/**
 * Đồng bộ visibility ↔ isPrivate:
 *  - có visibility → isPrivate = visibility !== 'public'
 *  - video cũ chỉ có isPrivate → visibility = private | public
 */
videoSchema.statics.syncVisibility = function syncVisibility(doc) {
  if (doc.visibility) doc.isPrivate = doc.visibility !== 'public';
  else if (typeof doc.isPrivate === 'boolean') doc.visibility = doc.isPrivate ? 'private' : 'public';
  return doc;
};
videoSchema.pre('validate', function syncVisibilityHook(next) {
  if (this.isModified('visibility') || this.isNew) {
    if (!this.visibility) this.visibility = this.isPrivate ? 'private' : 'public';
    this.isPrivate = this.visibility !== 'public';
  } else if (this.isModified('isPrivate')) {
    this.visibility = this.isPrivate ? 'private' : 'public';
  }
  next();
});

// ── Giữ chỉ mục tìm kiếm khớp với nội dung (services/searchIndex.service.js) ──
const TEXT_FIELDS = ['title', 'description', 'hashtags'];
// Tạo / lưu video: tính chữ tìm kiếm ngay (để video vừa đăng tìm được luôn)
videoSchema.pre('save', async function indexForSearch(next) {
  if (!this.isNew && !TEXT_FIELDS.some((f) => this.isModified(f))) return next();
  try {
    if (!this.authorName && this.userId) {
      const u = await mongoose.model('User').findById(this.userId).select('username').lean();
      this.authorName = u?.username || null;
    }
    const { buildSearchText } = require('../services/searchIndex.service');
    this.searchText = buildSearchText(this, this.authorName, this.captionText);
    this.searchIndexedAt = new Date();
    // Nội dung đổi → vòng quét tạo lại vector (vector cũ vẫn dùng tới khi có vector mới)
    if (!this.isNew) { this.embeddingHash = null; this.embeddingTriedAt = null; }
  } catch (err) {
    console.warn('[Video] Lập chỉ mục tìm kiếm lỗi:', err.message);
  }
  return next();
});
// Sửa tiêu đề / mô tả / hashtag bằng update → đánh dấu để làm lại chỉ mục
const touchesText = (u) => u && TEXT_FIELDS.some((f) => f in u || (u.$set && f in u.$set) || (u.$push && f in u.$push) || (u.$addToSet && f in u.$addToSet) || (u.$pull && f in u.$pull));
videoSchema.pre(['findOneAndUpdate', 'updateOne', 'updateMany'], function markSearchStale(next) {
  const u = this.getUpdate();
  if (touchesText(u)) {
    this.setUpdate({ ...u, $set: { ...(u.$set || {}), searchIndexedAt: null } });
    this._searchStale = true;
  }
  next();
});
// findOneAndUpdate (sửa video) → làm lại ngay, không chờ vòng quét
videoSchema.post('findOneAndUpdate', function reindexEdited(doc) {
  if (!doc || !this._searchStale) return;
  require('../services/searchIndex.service').refreshVideo(doc._id).catch(() => {});
});

// Index tìm kiếm
videoSchema.index({ title: 'text', description: 'text', hashtags: 'text' });
videoSchema.index({ userId: 1 });
videoSchema.index({ userId: 1, pinnedAt: -1, _id: -1 });
videoSchema.index({ status: 1, isPrivate: 1, createdAt: -1 });
videoSchema.index({ hashtags: 1 });
videoSchema.index({ searchIndexedAt: 1 });

module.exports = mongoose.model('Video', videoSchema);
