const mongoose = require('mongoose');
const videoService = require('../services/video.service');
const Like = require('../models/Like');
const Video = require('../models/Video');
const Report = require('../models/Report');
const { success, error, paginated } = require('../utils/apiResponse');
const notificationService = require('../services/notification.service');
const interest = require('../services/interest.service');
const { guestIdOf, viewerOf } = require('../utils/guest');

// ─── Video CRUD ───────────────────────────────────────────────────────────────

/**
 * POST /api/videos
 * Video creation is handled by the upload route (multipart/form-data + S3).
 * This stub returns 501 so accidental direct calls fail clearly.
 */
exports.createVideo = async (req, res) => {
  return res.status(400).json({ success: false, message: 'Vui lòng sử dụng endpoint POST /api/upload với định dạng multipart/form-data để tải video lên.' });
};

/**
 * GET /api/videos/:id
 * Fetch a single video. Authenticated users get an isLiked flag.
 */
exports.getVideo = async (req, res) => {
  const video = await videoService.getVideoById(req.params.id, req.user?._id, req.user?.role);
  // Cho giao diện biết người xem có được bình luận không (cài đặt quyền riêng tư của tác giả)
  video.commentPolicy = await require('../services/privacy.service').commentPolicy(req.user, video.userId?._id || video.userId);
  success(res, video);
};

/**
 * PATCH /api/videos/:id
 * Update video metadata. Only the owner may call this.
 */
exports.updateVideo = async (req, res) => {
  const video = await videoService.updateVideo(req.params.id, req.user._id, req.body);
  success(res, video);
};

/**
 * DELETE /api/videos/:id
 * Chỉ chủ video xoá được (xoá mềm). Staff gỡ video của người khác qua DELETE /admin/videos/:id.
 */
exports.deleteVideo = async (req, res) => {
  await videoService.deleteVideo(req.params.id, req.user._id);
  success(res, null, 200, 'Video deleted successfully');
};

// ─── Engagement ───────────────────────────────────────────────────────────────

/**
 * POST /api/videos/:id/like
 * Toggle like on a video.
 *   • Already liked → remove Like doc, decrement likeCount
 *   • Not liked    → create Like doc, increment likeCount, send notification
 */
exports.likeVideo = async (req, res) => {
  const videoId = req.params.id;
  const userId = req.user._id;

  // Kiểm tra video tồn tại và được phép xem TRƯỚC khi tạo Like
  // (tránh Like mồ côi khi videoId sai)
  const target = await videoService.getVideoById(videoId, userId, req.user.role);

  // Check if the user has already liked this video
  const existingLike = await Like.findOne({
    userId,
    targetId: videoId,
    targetType: 'video',
  });

  if (existingLike) {
    // ── Unlike ────────────────────────────────────────────────────────────────
    await existingLike.deleteOne();
    await Video.updateOne({ _id: videoId, likeCount: { $gt: 0 } }, { $inc: { likeCount: -1 } });
    await interest.recordSignal(userId, target, 'unlike');
    return success(res, { liked: false }, 200, 'Like removed');
  }

  // ── Like ──────────────────────────────────────────────────────────────────
  try {
    await Like.create({ userId, targetId: videoId, targetType: 'video' });
  } catch (err) {
    // Bấm like 2 lần liên tiếp (race condition) → coi như đã like
    if (err.code === 11000) return success(res, { liked: true }, 200, 'Already liked');
    throw err;
  }
  const video = await Video.findByIdAndUpdate(
    videoId,
    { $inc: { likeCount: 1 } },
    { new: true }
  ).populate('userId', 'username avatarUrl isVerified');

  if (!video) return error(res, 'Video not found', 404);
  await interest.recordSignal(userId, video, 'like');

  // Send notification to the video owner (skip if liker is the owner)
  if (String(video.userId._id) !== String(userId)) {
    notificationService
      .createNotification(video.userId._id, 'new_like', {
        actorId: userId,
        actorUsername: req.user.username,
        actorAvatar: req.user.avatarUrl,
        videoId: video._id,
        videoThumbnail: video.thumbnailUrl,
      })
      .catch((err) => console.error('[likeVideo] notification error:', err));
  }

  return success(res, { liked: true, likeCount: video.likeCount }, 200, 'Like added');
};

/**
 * POST /api/videos/:id/view
 * Record a view event. Body may contain { watchTimeMs }.
 */
exports.recordView = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return error(res, 'Invalid video id', 400);
  const { watchTimeMs, durationMs, completed, source, audioLang, captionsOn } = req.body || {};
  await videoService.recordView(req.params.id, {
    watchTimeMs,
    durationMs,
    completed,
    source,
    // Bản âm thanh đang nghe (null = gốc) và có bật phụ đề không — validate trong service
    audioLang,
    captionsOn,
    viewerId: req.user?._id,
    guestId: guestIdOf(req),
    role: req.user?.role,
  });
  success(res, null, 200, 'View recorded');
};

/**
 * POST /api/videos/:id/not-interested — "Không quan tâm" (tài khoản hoặc khách có X-Guest-Id)
 * Video không được gợi ý lại; chủ đề (hashtag) và tác giả của video bị trừ điểm trong hồ sơ sở thích.
 */
exports.notInterested = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return error(res, 'Invalid video id', 400);
  const viewer = viewerOf(req);
  if (!viewer) return error(res, 'Cần đăng nhập hoặc gửi kèm mã khách (X-Guest-Id)', 400);
  const video = await videoService.getVideoById(req.params.id, req.user?._id, req.user?.role);
  if (req.user && String(video.userId?._id || video.userId) === String(req.user._id)) {
    return error(res, 'Không áp dụng cho video của chính bạn', 400);
  }
  await interest.markNotInterested(viewer, video);
  success(res, { hidden: true }, 200, 'Sẽ ít gợi ý video như thế này hơn');
};

// ─── Internal (pipeline callback) ────────────────────────────────────────────

/**
 * PATCH /api/videos/:id/urls
 * Called by the transcoding pipeline to update HLS/thumbnail URLs after processing.
 * Not authenticated via user token; protected at the network/API-key layer instead.
 */
exports.updateVideoUrls = async (req, res) => {
  const video = await videoService.updateVideoUrls(req.params.id, req.body);
  success(res, video);
};

// ─── Discovery ────────────────────────────────────────────────────────────────

/**
 * GET /api/videos/search?q=&cursor=&limit=
 * Full-text search with cursor-based pagination.
 */
exports.searchVideos = async (req, res) => {
  const { q, cursor, limit } = req.query;
  const result = await videoService.searchVideos(q, cursor, Math.min(Number(limit) || 12, 50), viewerOf(req));
  result.videos = await videoService.removeBlocked(result.videos, req.user?._id);
  await videoService.attachViewerFlags(result.videos, req.user?._id);
  // correctedTo: đã tự tìm theo từ sửa lỗi gõ · suggestion: "Có phải bạn muốn tìm …"
  paginated(res, result.videos, { nextCursor: result.nextCursor, correctedTo: result.correctedTo || null, suggestion: result.suggestion || null });
};

/**
 * GET /api/videos/hashtags/trending?limit=
 * Return the most-used hashtags in the last 7 days.
 */
exports.getTrendingHashtags = async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 10, 50);
  const hashtags = await videoService.getTrendingHashtags(limit);
  success(res, hashtags);
};

// ─── Moderation ───────────────────────────────────────────────────────────────

/**
 * POST /api/videos/:id/report
 * Submit a report for a video. Body: { reason }
 * A user may only report the same video once.
 */
exports.reportVideo = async (req, res) => {
  const { reason, note } = req.body || {};

  if (!reason) return error(res, 'reason is required', 400);
  if (!Report.REPORT_REASONS.includes(reason)) return error(res, 'Lý do báo cáo không hợp lệ', 400);
  if (note !== undefined && note !== null && typeof note !== 'string') return error(res, 'note phải là chuỗi', 400);
  if (typeof note === 'string' && note.trim().length > 300) return error(res, 'Mô tả tối đa 300 ký tự', 400);
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return error(res, 'Invalid video id', 400);

  const report = await videoService.reportVideo(req.params.id, req.user._id, reason, note);
  // Đã báo cáo → không gợi ý lại video này, giảm điểm chủ đề / tác giả
  const reported = await Video.findById(req.params.id).select('hashtags userId').lean();
  if (reported) await interest.markNotInterested(req.user._id, reported).catch(() => {});
  success(res, report, 201, 'Report submitted');
};

/**
 * POST /api/videos/:id/pin — ghim / bỏ ghim video lên đầu hồ sơ (chủ video, tối đa 3)
 */
exports.togglePin = async (req, res) => {
  const r = await videoService.togglePin(req.params.id, req.user._id);
  success(res, r, 200, r.pinned ? 'Video pinned' : 'Video unpinned');
};

/**
 * POST /api/videos/:id/repost
 * Bật/tắt đăng lại video. Trả { reposted, repostCount }.
 */
exports.toggleRepost = async (req, res) => {
  const r = await videoService.toggleRepost(req.params.id, req.user);
  success(res, r, 200, r.reposted ? 'Video reposted' : 'Repost removed');
};

/**
 * POST /api/videos/:id/save
 * Bật/tắt lưu video (bookmark). Trả { saved, saveCount }.
 */
exports.toggleSave = async (req, res) => {
  const r = await videoService.toggleSave(req.params.id, req.user._id, req.user.role);
  success(res, r, 200, r.saved ? 'Video saved' : 'Video unsaved');
};

/**
 * POST /api/videos/:id/share  Body: { method: 'native' | 'copy_link' | 'facebook' ... }
 * Ghi nhận một lượt chia sẻ (đăng nhập hay không đều được). Mỗi tài khoản chỉ tính 1 lần / video.
 */
exports.shareVideo = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return error(res, 'Invalid video id', 400);
  const r = await videoService.recordShare(req.params.id, { userId: req.user?._id, role: req.user?.role, method: req.body?.method, ip: req.ip });
  success(res, r, 200, r.counted ? 'Share recorded' : 'Already shared');
};
