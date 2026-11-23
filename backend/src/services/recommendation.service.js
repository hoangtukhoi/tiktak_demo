/**
 * Feed "Dành cho bạn" — gợi ý cá nhân hoá (giai đoạn 1).
 *
 *   Lấy ứng viên ─→ Chấm điểm ─→ Xếp lại (đa dạng + khám phá) ─→ Danh sách lưu Redis ─→ cắt theo trang
 *
 * 1. Ứng viên: video mới, video nhiều tương tác, video có hashtag hợp sở thích, video của người đang theo dõi.
 * 2. Điểm (0..1 mỗi thành phần):
 *      có hồ sơ sở thích:  0.45·hợp sở thích + 0.30·chất lượng + 0.15·độ mới + 0.10·thân với tác giả
 *      chưa có (khách / người mới): 0.60·chất lượng + 0.30·độ mới + 0.10·thân với tác giả
 *    Chất lượng dùng TỈ LỆ (xem hết / lượt xem, thích / lượt xem...) có làm mượt Bayes
 *    để video ít lượt xem không được điểm ảo.
 * 3. Xếp lại: không 2 video cùng tác giả liền nhau, mỗi 10 video tối đa 4 video cùng chủ đề (khách /
 *    người mới: 2 → thấy đủ các chủ đề), chèn video đang thử nghiệm (nhóm lượt xem 0/1) vào các vị trí
 *    khám phá. Video đã xem trong 7 ngày và video của chính mình xuống cuối danh sách (không bỏ hẳn,
 *    để kho ít video vẫn lướt được). Video đã bấm "Không quan tâm" bị loại hẳn.
 *
 * Người xem: tài khoản (userId), khách có mã X-Guest-Id ({ guestId }) hoặc khách không mã (null).
 *
 * Phân trang: lần đầu (trang 0) tính sẵn danh sách id đã xếp hạng, lưu Redis theo người xem;
 * các trang sau cắt từ danh sách đó → không lặp, không sót khi điểm thay đổi giữa 2 lần cuộn.
 * Trang 0 dùng lại danh sách nếu mới tính trong FEED_CACHE_TTL giây (mặc định 60).
 */
const mongoose = require('mongoose');
const Video = require('../models/Video');
const Follow = require('../models/Follow');
const ViewEvent = require('../models/ViewEvent');
const redis = require('../config/redis');
const access = require('../utils/videoAccess');
const interest = require('./interest.service');

const FEED_CACHE_TTL = () => Number(process.env.FEED_CACHE_TTL) || 60; // giây — trang 0 dùng lại danh sách
const LIST_TTL = 30 * 60; // giây — giữ danh sách để cuộn tiếp
const LIST_MAX = 400; // số video tối đa mỗi đợt; hết thì tính đợt mới (bỏ video đã có)
const CANDIDATES = { recent: 300, popular: 200, interest: 300, following: 100 };
const HALF_LIFE_H = 72;
const SEEN_DAYS = 7;
// Nhóm lượt xem: video ở nhóm L cần đủ POOL_STEPS[L] lượt xem (có ghi thời gian) để được xét lên nhóm.
// Video nhóm 0/1 chưa đủ lượt xem → vào vị trí khám phá. Đổi bằng POOL_STEPS="50,500,5000" trong .env.
const POOL_STEPS = (process.env.POOL_STEPS || '50,500,5000').split(',').map(Number).filter((n) => n > 0);
const EXPLORE_MAX_AGE_H = 30 * 24;
const STOPPED_PENALTY = 0.15; // video bị dừng đẩy (nhóm −1) vẫn có thể hiện, nhưng điểm thấp hơn
const MAX_SAME_TOPIC_PER_10 = 4; // đã có hồ sơ sở thích
const MAX_SAME_TOPIC_COLD = 2; // khách / người mới: mỗi 10 video tối đa 2 cùng chủ đề → thấy đủ các chủ đề
const LOOKAHEAD = 30;
const MIN_EVENTS_FOR_PROFILE = 3;

const WEIGHTS_PERSONAL = { interest: 0.45, quality: 0.3, fresh: 0.15, creator: 0.1 };
const WEIGHTS_COLD = { interest: 0, quality: 0.6, fresh: 0.3, creator: 0.1 };

const PROJECTION = 'userId hashtags likeCount viewCount commentCount shareCount saveCount watchStats poolLevel createdAt';
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const baseMatch = () => ({ ...access.publicMatch(), moderationStatus: { $in: ['approved', 'pending'] } });

// ─── Chấm điểm ──────────────────────────────────────────────────────────────

/** Chất lượng 0..1 từ tỉ lệ xem hết, tỉ lệ đã xem, thích/lượt xem, (lưu+chia sẻ+bình luận)/lượt xem */
function qualityScore(v) {
  const ws = v.watchStats || {};
  const views = ws.views || 0;
  const completeRate = ((ws.completes || 0) + 1) / (views + 5); // prior 20%
  const avgRatio = ((ws.ratioSum || 0) + 0.4 * 5) / (views + 5); // prior 40%
  const viewCount = Math.max(v.viewCount || 0, views);
  const likeRate = ((v.likeCount || 0) + 0.5) / (viewCount + 10);
  const deepRate = ((v.shareCount || 0) + (v.saveCount || 0) + 0.5 * (v.commentCount || 0) + 0.2) / (viewCount + 20);
  return (
    0.35 * Math.min(1, completeRate / 0.6) +
    0.25 * avgRatio +
    0.25 * Math.min(1, likeRate / 0.2) +
    0.15 * Math.min(1, deepRate / 0.1)
  );
}

const ageHours = (v, now) => Math.max(0, (now - new Date(v.createdAt)) / 3.6e6);
const freshScore = (v, now) => Math.exp((-Math.LN2 / HALF_LIFE_H) * ageHours(v, now));

/** Mức "đáng kể" của hồ sơ: trung bình 5 hashtag mạnh nhất (để chuẩn hoá điểm hợp sở thích) */
function profileNorm(profile) {
  const top = Object.values(profile?.tags || {}).filter((x) => x > 0).sort((a, b) => b - a).slice(0, 5);
  return top.length ? top.reduce((s, x) => s + x, 0) / top.length : 0;
}

function interestScore(v, profile, norm) {
  if (!profile || !norm) return 0;
  const sum = interest.topicTags(v.hashtags).reduce((s, t) => s + (profile.tags[t] || 0), 0);
  return clamp(sum / (norm * 2), -1, 1);
}

function creatorScore(v, profile, followingSet) {
  const id = String(v.userId);
  if (followingSet.has(id)) return 1;
  return clamp((profile?.creators?.[id] || 0) / 10, -1, 1);
}

function scoreVideo(v, ctx) {
  const w = ctx.personal ? WEIGHTS_PERSONAL : WEIGHTS_COLD;
  return (
    w.interest * interestScore(v, ctx.profile, ctx.norm) +
    w.quality * qualityScore(v) +
    w.fresh * freshScore(v, ctx.now) +
    w.creator * creatorScore(v, ctx.profile, ctx.followingSet) -
    (v.poolLevel === -1 ? STOPPED_PENALTY : 0)
  );
}

const ctxHasTags = (profile) => Object.values(profile?.tags || {}).some((s) => s > 0);
const topicOf = (v) => interest.topicTags(v.hashtags)[0] || null;
/** Video đang thử nghiệm (nhóm 0/1, chưa đủ lượt xem của nhóm) → ứng viên vị trí khám phá */
const isExploreCandidate = (v, now) => {
  const level = v.poolLevel ?? 0;
  return (level === 0 || level === 1) && (v.watchStats?.views || 0) < POOL_STEPS[level] && ageHours(v, now) < EXPLORE_MAX_AGE_H;
};

// ─── Xếp lại ────────────────────────────────────────────────────────────────

/**
 * Xếp lại danh sách đã chấm điểm:
 *  - vị trí khám phá (slots, tính trong mỗi 10 video) lấy từ nhóm video mới
 *  - các vị trí khác lấy video điểm cao nhất thoả: khác tác giả video trước, chủ đề chưa quá 4/10 video gần nhất
 *    (xét tối đa LOOKAHEAD video tiếp theo; không có video nào thoả thì lấy video điểm cao nhất)
 * @param {Array<{v, score, explore}>} items  đã sắp theo điểm giảm dần
 */
function rerank(items, exploreSlots, maxSameTopic = MAX_SAME_TOPIC_PER_10) {
  const exploreQueue = items.filter((x) => x.explore).sort((a, b) => b.exploreScore - a.exploreScore);
  const used = new Set();
  const out = [];
  let mainIdx = 0;
  const lastCreator = () => (out.length ? String(out[out.length - 1].v.userId) : null);
  const topicCount = (topic) => out.slice(-9).filter((x) => topic && topicOf(x.v) === topic).length;
  const ok = (x) => String(x.v.userId) !== lastCreator() && topicCount(topicOf(x.v)) < maxSameTopic;

  while (out.length < items.length) {
    let pick = null;
    if (exploreSlots.includes(out.length % 10)) {
      pick = exploreQueue.find((x) => !used.has(x) && ok(x)) || null;
    }
    if (!pick) {
      while (mainIdx < items.length && used.has(items[mainIdx])) mainIdx += 1;
      let firstFree = null;
      for (let i = mainIdx, seen = 0; i < items.length && seen < LOOKAHEAD; i += 1) {
        if (used.has(items[i])) continue;
        seen += 1;
        if (!firstFree) firstFree = items[i];
        if (ok(items[i])) {
          pick = items[i];
          break;
        }
      }
      pick = pick || firstFree;
    }
    used.add(pick);
    out.push(pick);
  }
  return out.map((x) => x.v);
}

// ─── Lấy ứng viên + dựng danh sách ──────────────────────────────────────────

/** Video người xem đã xem trong SEEN_DAYS ngày (tài khoản theo viewerId, khách theo guestId) */
async function seenVideoIds(viewer, now) {
  const who = viewer.guestId ? { guestId: viewer.guestId } : { viewerId: new mongoose.Types.ObjectId(String(viewer)) };
  const rows = await ViewEvent.aggregate([
    { $match: { ...who, createdAt: { $gte: new Date(now - SEEN_DAYS * 864e5) } } },
    { $sort: { createdAt: -1 } },
    { $limit: 3000 },
    { $group: { _id: '$videoId' } },
  ]);
  return new Set(rows.map((r) => String(r._id)));
}

/**
 * Tính danh sách id video đã xếp hạng cho 1 người xem.
 * @param {*} viewer  userId | { guestId } | null (khách không có mã)
 * @returns {Promise<{ ids: string[], more: boolean }>}  more = còn ứng viên chưa đưa vào (bị cắt ở LIST_MAX)
 */
async function buildRankedIds(viewer, exclude = new Set(), now = new Date()) {
  const userId = viewer && !viewer.guestId ? viewer : null;
  const [profile, follows, seen] = await Promise.all([
    viewer ? interest.getProfile(viewer, now) : null,
    userId ? Follow.find({ followerId: userId }).select('followingId').lean() : [],
    viewer ? seenVideoIds(viewer, now) : new Set(),
  ]);
  // Video đã bấm "Không quan tâm" → không bao giờ gợi ý lại
  exclude = new Set([...exclude, ...(profile?.hidden || [])]);
  const followingIds = follows.map((f) => f.followingId);
  const topTags = Object.entries(profile?.tags || {})
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([t]) => t);

  const match = baseMatch();
  const q = (extra, sort, limit) => Video.find({ ...match, ...extra }).sort(sort).limit(limit).select(PROJECTION).lean();
  const pools = await Promise.all([
    q({}, { createdAt: -1 }, CANDIDATES.recent),
    q({}, { likeCount: -1, viewCount: -1 }, CANDIDATES.popular),
    topTags.length ? q({ hashtags: { $in: topTags } }, { createdAt: -1 }, CANDIDATES.interest) : [],
    followingIds.length ? q({ userId: { $in: followingIds } }, { createdAt: -1 }, CANDIDATES.following) : [],
  ]);

  const byId = new Map();
  for (const v of pools.flat()) {
    const id = String(v._id);
    if (!exclude.has(id) && !byId.has(id)) byId.set(id, v);
  }

  const ctx = {
    now,
    profile,
    norm: profileNorm(profile),
    // Đủ tín hiệu, hoặc đã chọn chủ đề ở màn hình chào → dùng điểm hợp sở thích
    personal: Boolean(profile) && (profile.eventCount >= MIN_EVENTS_FOR_PROFILE || (Boolean(profile.onboardedAt) && ctxHasTags(profile))),
    followingSet: new Set(followingIds.map(String)),
  };
  // Hồ sơ còn mới → khám phá nhiều (3/10), quen rồi → 1/10
  const exploreSlots = ctx.personal && profile.eventCount >= 50 ? [6] : [2, 5, 8];

  const fresh = [];
  const later = []; // đã xem gần đây / video của chính mình → cuối danh sách
  for (const v of byId.values()) {
    const item = { v, score: scoreVideo(v, ctx) };
    const own = userId && String(v.userId) === String(userId);
    if (own || seen.has(String(v._id))) {
      item.score -= own ? 2 : 1;
      later.push(item);
    } else {
      item.explore = isExploreCandidate(v, now);
      // Thứ tự thử video mới: một nửa hợp sở thích + độ mới, một nửa ngẫu nhiên (để chủ đề lạ cũng có cơ hội)
      item.exploreScore = 0.5 * (0.6 * freshScore(v, now) + 0.4 * Math.max(0, interestScore(v, profile, ctx.norm))) + 0.5 * Math.random();
      fresh.push(item);
    }
  }
  const byScore = (a, b) => b.score - a.score || String(b.v._id).localeCompare(String(a.v._id));
  fresh.sort(byScore);
  later.sort(byScore);

  const ranked = [...rerank(fresh, exploreSlots, ctx.personal ? MAX_SAME_TOPIC_PER_10 : MAX_SAME_TOPIC_COLD), ...later.map((x) => x.v)];
  return { ids: ranked.slice(0, LIST_MAX).map((v) => String(v._id)), more: ranked.length > LIST_MAX };
}

// ─── Feed theo trang ────────────────────────────────────────────────────────

/** Khách không có mã dùng chung 1 danh sách; khách có mã và tài khoản có danh sách riêng */
const listKey = (viewer) => `feed:foryou:${viewer?.guestId ? `g:${viewer.guestId}` : viewer || 'guest'}`;

/** Xoá danh sách đã xếp sẵn → lần tải feed sau tính lại (sau khi chọn sở thích / gộp hồ sơ khách) */
const resetFeed = (viewer) => redis.del(listKey(viewer)).catch(() => {});

async function readList(key) {
  try {
    const raw = await redis.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.warn('[feed] Redis cache read failed:', err.message);
    return null;
  }
}

function writeList(key, list) {
  return redis
    .set(key, JSON.stringify(list), 'EX', LIST_TTL)
    .catch((err) => console.warn('[feed] Redis cache write failed:', err.message));
}

/** Lấy video đầy đủ theo danh sách id (giữ thứ tự), kiểm tra lại quyền xem tại thời điểm đọc */
async function hydrate(ids) {
  if (!ids.length) return [];
  const docs = await Video.find({ _id: { $in: ids }, ...baseMatch() })
    .select('-watchStats')
    .populate('userId', 'username avatarUrl isVerified')
    .lean();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  return ids.map((id) => byId.get(id)).filter((d) => d && d.userId);
}

/**
 * @param {*} viewer      userId | { guestId } | null
 * @param {number} page   số trang (0-based)
 * @param {number} limit  đã chuẩn hoá 1..50
 * @returns {Promise<{ videos: object[], nextCursor: string|null }>}
 */
async function getForYouFeed(viewer, page, limit) {
  const key = listKey(viewer);
  let list = await readList(key);
  const stale = !list || (page === 0 && Date.now() - list.builtAt > FEED_CACHE_TTL() * 1000);
  let changed = false;
  if (stale) {
    const { ids, more } = await buildRankedIds(viewer);
    list = { builtAt: Date.now(), ids, more };
    changed = true;
  }
  const start = page * limit;
  // Cuộn tới cuối đợt hiện tại mà còn video → tính đợt tiếp (bỏ những video đã có trong danh sách)
  if (list.more && start + limit >= list.ids.length) {
    const next = await buildRankedIds(viewer, new Set(list.ids));
    list = { ...list, ids: [...list.ids, ...next.ids], more: next.more };
    changed = true;
  }
  if (changed) await writeList(key, list);

  const slice = list.ids.slice(start, start + limit);
  const videos = await hydrate(slice);
  const hasMore = list.ids.length > start + limit || list.more;
  return { videos, nextCursor: hasMore ? String(page + 1) : null };
}

module.exports = {
  POOL_STEPS,
  getForYouFeed,
  buildRankedIds,
  resetFeed,
  hydrate,
  // xuất ra cho test
  qualityScore,
  freshScore,
  interestScore,
  profileNorm,
  rerank,
};
