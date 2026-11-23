const videoService = require('../services/video.service');
const interest = require('../services/interest.service');
const recommendation = require('../services/recommendation.service');
const { TOPICS } = require('../utils/topics');
const { viewerOf } = require('../utils/guest');
const { success, error, paginated } = require('../utils/apiResponse');

/**
 * GET /api/feed/for-you?cursor=&limit=
 *
 * "Dành cho bạn": feed cá nhân hoá (recommendation.service). Người xem là tài khoản đang đăng nhập,
 * khách có mã `X-Guest-Id` (feed học theo khách) hoặc khách không mã (feed chung).
 *
 * Query params:
 *   cursor {string}  — số trang (bỏ trống ở trang đầu)
 *   limit  {number}  — số video mỗi trang (mặc định 20, tối đa 50)
 */
exports.getForYouFeed = async (req, res) => {
  const { cursor } = req.query;
  const limit = Math.min(Number(req.query.limit) || 20, 50);
  const userId = req.user?._id;

  const result = await videoService.getForYouFeed(viewerOf(req), cursor, limit);
  result.videos = await videoService.removeBlocked(result.videos, userId);
  // Danh sách xếp hạng dùng chung giữa các trang → gắn cờ thích/lưu của người xem sau khi đọc
  await videoService.attachViewerFlags(result.videos, userId);

  paginated(res, result.videos, { nextCursor: result.nextCursor });
};

/**
 * GET /api/feed/following?cursor=&limit=
 *
 * Shows the most recent videos from accounts the authenticated user follows,
 * sorted newest-first with cursor-based pagination.
 *
 * Query params:
 *   cursor {string}  — last _id from the previous page (omit for first page)
 *   limit  {number}  — number of items to return (default 20)
 */
exports.getFollowingFeed = async (req, res) => {
  const { cursor } = req.query;
  const limit = Math.min(Number(req.query.limit) || 20, 50);

  const result = await videoService.getFollowingFeed(req.user._id, cursor, limit);
  result.videos = await videoService.removeBlocked(result.videos, req.user._id);
  await videoService.attachViewerFlags(result.videos, req.user._id);

  paginated(res, result.videos, { nextCursor: result.nextCursor });
};

/** GET /api/feed/topics — các chủ đề cho màn hình "Chọn sở thích" */
exports.getTopics = async (req, res) => {
  success(res, TOPICS.map(({ key, name, emoji }) => ({ key, name, emoji })));
};

/**
 * GET /api/feed/interests — { shouldAsk }: có nên hiện màn hình chọn sở thích không
 * (chưa từng chọn / bỏ qua và chưa có mấy tương tác). Khách không có mã → không hỏi.
 */
exports.getInterests = async (req, res) => {
  const viewer = viewerOf(req);
  success(res, { shouldAsk: viewer ? await interest.shouldAskTopics(viewer) : false });
};

/**
 * POST /api/feed/interests  { topics: ["dulich", "amthuc", ...] }  — mảng rỗng = bỏ qua
 * Cộng sẵn điểm cho hashtag của các chủ đề đã chọn, tính lại feed ngay.
 */
exports.saveInterests = async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer) return error(res, 'Cần đăng nhập hoặc gửi kèm mã khách (X-Guest-Id)', 400);
  const raw = req.body?.topics;
  if (raw !== undefined && !Array.isArray(raw)) return error(res, 'topics phải là mảng', 400);
  const topics = await interest.chooseTopics(viewer, raw || []);
  await recommendation.resetFeed(viewer);
  success(res, { topics }, 200, topics.length ? 'Đã lưu sở thích' : 'Đã bỏ qua');
};
