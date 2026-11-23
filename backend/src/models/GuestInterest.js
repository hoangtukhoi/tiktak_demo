const mongoose = require('mongoose');

/**
 * Hồ sơ sở thích của KHÁCH chưa đăng nhập (theo mã `X-Guest-Id`) — cùng cấu trúc UserInterest.
 * Tự xoá sau 30 ngày không hoạt động; gộp vào tài khoản khi khách đăng nhập / đăng ký.
 */
const GUEST_TTL_DAYS = 30;

const guestInterestSchema = new mongoose.Schema(
  {
    guestId: { type: String, required: true, unique: true, maxlength: 64 },
    tags: { type: mongoose.Schema.Types.Mixed, default: {} },
    creators: { type: mongoose.Schema.Types.Mixed, default: {} },
    hidden: [{ type: mongoose.Schema.Types.ObjectId }],
    eventCount: { type: Number, default: 0 },
    decayedAt: { type: Date, default: Date.now },
    onboardedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: () => new Date(Date.now() + GUEST_TTL_DAYS * 864e5) },
  },
  { timestamps: true, minimize: false }
);

guestInterestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const GuestInterest = mongoose.model('GuestInterest', guestInterestSchema);
GuestInterest.GUEST_TTL_DAYS = GUEST_TTL_DAYS;
module.exports = GuestInterest;
