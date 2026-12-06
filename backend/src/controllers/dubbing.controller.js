const mongoose = require('mongoose');
const AudioTrack = require('../models/AudioTrack');
const Caption = require('../models/Caption');
const Video = require('../models/Video');
const captionsService = require('../services/captions.service');
const { success, error } = require('../utils/apiResponse');
const { dubbingQueue } = require('../jobs/queue');
const { SUPPORTED_LANGS } = require('../utils/constants');

const LANG_CODES = SUPPORTED_LANGS.map((l) => l.code);

const videoAccess = require('../utils/videoAccess');

const isStaff = (user) => user && (user.role === 'admin' || user.role === 'moderator');

/** Bản lồng tiếng chỉ xem được khi xem được video gốc */
async function canViewVideo(videoId, user) {
  const video = await Video.findById(videoId)
    .select('userId status visibility isPrivate isDraft scheduledAt moderationStatus moderationHold authorBanned')
    .lean();
  return videoAccess.canView(video, user?._id, user?.role);
}

exports.requestDubbing = async (req, res) => {
  // Ngôn ngữ nguồn KHÔNG lấy từ trình duyệt: AI tự nhận diện (phụ đề gốc). `sourceLang` gửi lên bị bỏ qua.
  const { videoId, targetLang } = req.body || {};
  // force=true: tạo lại bản lồng tiếng đã xong (VD bản cũ bị lỗi tiếng). Vẫn chỉ chủ video / admin gọi được.
  const force = req.body?.force === true;

  if (!mongoose.Types.ObjectId.isValid(videoId)) return error(res, 'Invalid videoId', 400);
  if (!LANG_CODES.includes(targetLang)) {
    return error(res, `targetLang không hợp lệ. Hỗ trợ: ${LANG_CODES.join(', ')}`, 400);
  }

  const video = await Video.findById(videoId).select('userId status moderationStatus moderationHold sourceLang sourceLangManual').lean();
  if (!video) return error(res, 'Video not found', 404);
  // Chỉ chủ video (hoặc admin/moderator) được yêu cầu lồng tiếng — tác vụ AI tốn tài nguyên
  if (String(video.userId) !== String(req.user._id) && !isStaff(req.user)) {
    return error(res, 'Bạn chỉ có thể lồng tiếng video của mình', 403);
  }
  if (video.status !== 'ready') return error(res, 'Video chưa xử lý xong', 409);
  if (video.moderationStatus === 'removed') return error(res, 'Video đã bị gỡ', 409);
  if (video.moderationHold) return error(res, 'Video đang chờ kiểm duyệt', 409);

  const caption = await Caption.findOne({ videoId }).select('status lang').lean();
  if (caption?.status === 'none') return error(res, 'Video không có lời thoại để dịch', 409);
  const sourceLang = caption?.lang || (video.sourceLangManual ? video.sourceLang : null);
  if (sourceLang && sourceLang === targetLang) return error(res, 'Đây là ngôn ngữ gốc của video', 400);

  const existing = await AudioTrack.findOne({ videoId, targetLang });
  if (existing && existing.status === 'done' && !force) return success(res, existing, 200, 'Đã có bản dịch');
  if (existing && !['failed', 'done'].includes(existing.status)) {
    return success(res, { trackId: existing._id, jobId: existing.jobId, status: existing.status }, 202, 'Đang xử lý lồng tiếng');
  }

  const track = await AudioTrack.findOneAndUpdate(
    { videoId, targetLang },
    // Chưa nhận diện xong ngôn ngữ → job lồng tiếng tự nhận diện rồi ghi lại sourceLang đúng
    { sourceLang: sourceLang || video.sourceLang || 'vi', status: 'pending', error: null },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  // attempts/backoff đã được cấu hình mặc định trong jobs/queue.js
  const job = await dubbingQueue.add('dubbing', { audioTrackId: track._id.toString() });
  track.jobId = job.id;
  await track.save();
  success(res, { trackId: track._id, jobId: job.id, status: 'pending' }, 202, 'Đang xử lý lồng tiếng');
};

exports.getDubbingStatus = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.trackId)) return error(res, 'Invalid trackId', 400);
  const track = await AudioTrack.findById(req.params.trackId);
  if (!track || !(await canViewVideo(track.videoId, req.user))) return error(res, 'Track not found', 404);
  success(res, track);
};

exports.getVideoTracks = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.videoId)) return error(res, 'Invalid videoId', 400);
  if (!(await canViewVideo(req.params.videoId, req.user))) return error(res, 'Video not found', 404);
  // Trả cả track đang xử lý để frontend hiển thị trạng thái
  const tracks = await AudioTrack.find({ videoId: req.params.videoId }).select('-transcript');
  success(res, tracks);
};

// ── Phụ đề gốc ───────────────────────────────────────────────────────────────

// GET /api/dubbing/captions/:videoId — phụ đề gốc + ngôn ngữ AI nhận diện (status 'missing' = chưa tạo)
exports.getCaptions = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.videoId)) return error(res, 'Invalid videoId', 400);
  if (!(await canViewVideo(req.params.videoId, req.user))) return error(res, 'Video not found', 404);
  const caption = await Caption.findOne({ videoId: req.params.videoId }).lean();
  success(res, captionsService.toPublic(caption));
};

// POST /api/dubbing/captions/:videoId — tạo phụ đề gốc nếu chưa có (ai xem được video cũng gọi được:
// mỗi video chỉ tạo 1 lần). force=true (tạo lại, VD nhận dạng sai): chỉ chủ video / admin.
exports.requestCaptions = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.videoId)) return error(res, 'Invalid videoId', 400);
  if (!(await canViewVideo(req.params.videoId, req.user))) return error(res, 'Video not found', 404);
  const video = await Video.findById(req.params.videoId).select('userId status moderationStatus moderationHold').lean();
  if (video.status !== 'ready') return error(res, 'Video chưa xử lý xong', 409);
  if (video.moderationStatus === 'removed') return error(res, 'Video đã bị gỡ', 409);
  if (video.moderationHold) return error(res, 'Video đang chờ kiểm duyệt', 409);
  const force = req.body?.force === true;
  if (force && !(req.user && (String(video.userId) === String(req.user._id) || isStaff(req.user)))) {
    return error(res, 'Chỉ chủ video mới tạo lại được phụ đề', 403);
  }
  const caption = await captionsService.queueCaptions(video, { force });
  success(res, captionsService.toPublic(caption), 202);
};

// GET /api/dubbing/health — kiểm tra nhanh AI service có chạy không
exports.getAiHealth = async (req, res) => {
  const { health } = require('../services/ai/aiClient');
  success(res, await health());
};

exports.getSupportedLanguages = async (req, res) => {
  success(res, SUPPORTED_LANGS);
};
