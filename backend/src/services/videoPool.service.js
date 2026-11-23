/**
 * Nhóm lượt xem cho video mới (cold start phía video):
 *
 *   nhóm 0 (mới đăng) ──đủ 50 lượt xem──▶ xét ──tốt──▶ nhóm 1 ──đủ 500──▶ xét ──tốt──▶ nhóm 2 ──đủ 5000──▶ xét ──▶ nhóm 3
 *                                           └─kém──▶ −1 (dừng đẩy: chỉ còn hiện qua tìm kiếm, hồ sơ, người theo dõi,
 *                                                         và trong feed với điểm thấp hơn)
 *
 * "Tốt" = điểm chất lượng (tỉ lệ xem hết, thích / lượt xem...) ≥ 95% mặt bằng chung
 * (trung vị điểm chất lượng của các video đã có ≥ 20 lượt xem). Video nhóm 0/1 chưa đủ lượt xem
 * được feed chèn vào vị trí khám phá (recommendation.service) để có đủ người xem mà xét.
 * Ngưỡng lượt xem: POOL_STEPS trong .env (mặc định "50,500,5000").
 */
const Video = require('../models/Video');
const { POOL_STEPS, qualityScore } = require('./recommendation.service');

const BASELINE_MIN_VIEWS = 20;
const BASELINE_MIN_VIDEOS = 5;
const BASELINE_FALLBACK = 0.3; // ≈ điểm của video chưa có dữ liệu — dùng khi còn quá ít video để so
const PASS_RATIO = 0.95;

/** Mặt bằng chất lượng: trung vị điểm của các video đủ lượt xem */
async function qualityBaseline() {
  const docs = await Video.find({ status: 'ready', 'watchStats.views': { $gte: BASELINE_MIN_VIEWS } })
    .select('likeCount viewCount commentCount shareCount saveCount watchStats')
    .sort({ 'watchStats.views': -1 })
    .limit(2000)
    .lean();
  if (docs.length < BASELINE_MIN_VIDEOS) return BASELINE_FALLBACK;
  const scores = docs.map(qualityScore).sort((a, b) => a - b);
  const mid = Math.floor(scores.length / 2);
  return scores.length % 2 ? scores[mid] : (scores[mid - 1] + scores[mid]) / 2;
}

/**
 * Xét lên / dừng nhóm cho mọi video đủ lượt xem của nhóm hiện tại.
 * @returns {Promise<{ baseline: number, promoted: number, stopped: number }>}
 */
async function evaluatePools(now = new Date()) {
  const baseline = await qualityBaseline();
  let promoted = 0;
  let stopped = 0;
  for (let level = 0; level < POOL_STEPS.length; level += 1) {
    const levelMatch = level === 0 ? { $in: [0, null] } : level; // video cũ chưa có trường poolLevel = nhóm 0
    const due = await Video.find({ status: 'ready', poolLevel: levelMatch, 'watchStats.views': { $gte: POOL_STEPS[level] } })
      .select('likeCount viewCount commentCount shareCount saveCount watchStats')
      .lean();
    const up = [];
    const down = [];
    for (const v of due) (qualityScore(v) >= baseline * PASS_RATIO ? up : down).push(v._id);
    if (up.length) await Video.updateMany({ _id: { $in: up } }, { $set: { poolLevel: level + 1, poolUpdatedAt: now } });
    if (down.length) await Video.updateMany({ _id: { $in: down } }, { $set: { poolLevel: -1, poolUpdatedAt: now } });
    promoted += up.length;
    stopped += down.length;
  }
  return { baseline, promoted, stopped };
}

module.exports = { evaluatePools, qualityBaseline, PASS_RATIO };
