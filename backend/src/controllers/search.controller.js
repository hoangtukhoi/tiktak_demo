const searchService = require('../services/search.service');
const videoService = require('../services/video.service');
const { viewerOf } = require('../utils/guest');
const { success } = require('../utils/apiResponse');

/** GET /api/search/history — "Tìm kiếm gần đây" (tài khoản hoặc khách có X-Guest-Id; khách không mã → []) */
exports.getHistory = async (req, res) => {
  success(res, await searchService.getHistory(viewerOf(req), 10));
};

/** DELETE /api/search/history?q=  — có q: xoá 1 từ khoá; không có: xoá toàn bộ */
exports.clearHistory = async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const removed = await searchService.clearHistory(viewerOf(req), q);
  success(res, { removed }, 200, q ? 'Đã xoá khỏi lịch sử' : 'Đã xoá lịch sử tìm kiếm');
};

/** GET /api/search/suggest?q=  — gợi ý khi gõ: { history, queries, hashtags } */
exports.suggest = async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
  success(res, await searchService.suggest(viewerOf(req), q));
};

/** GET /api/search/discover — trang Khám phá: { history, forYouTags, trendingTags } */
exports.discover = async (req, res) => {
  success(res, await searchService.discover(viewerOf(req), videoService.getTrendingHashtags));
};
