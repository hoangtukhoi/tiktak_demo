/**
 * Tìm kiếm video cá nhân hoá + lịch sử / gợi ý từ khoá (giai đoạn 3).
 *
 * Xếp hạng kết quả:
 *   điểm = độ liên quan × (1 + 0.3·hợp sở thích + 0.3·chất lượng) + 0.1·độ mới
 *   - độ liên quan (0..1): điểm $text của MongoDB chia cho điểm cao nhất; video có đúng hashtag đang tìm
 *     được 1 (khi gõ "#tag") hoặc 0.9 (khi gõ "tag").
 *   - hợp sở thích, chất lượng, độ mới: dùng chung công thức với feed (recommendation.service).
 * Danh sách id đã xếp hạng lưu Redis 60 giây theo (người tìm, từ khoá) → các trang sau không lặp / sót.
 *
 * Học sở thích:
 *   - tìm kiếm: từ khoá trùng hashtag của các kết quả đầu → hashtag đó +2
 *   - bấm vào video từ trang kết quả (lượt xem có source = "search") → hashtag của video +3, tác giả +1
 */
const SearchLog = require('../models/SearchLog');
const Video = require('../models/Video');
const redis = require('../config/redis');
const access = require('../utils/videoAccess');
const escapeRegex = require('../utils/escapeRegex');
const interest = require('./interest.service');
const reco = require('./recommendation.service');

const CANDIDATES = 300;
const LIST_TTL = 60; // giây
const DEDUPE_MS = 10 * 60 * 1000; // cùng người tìm lại cùng từ khoá trong 10 phút → không ghi thêm
const CLICK_WINDOW_MS = 30 * 60 * 1000;
const SIGNAL_TOP = 20;
const PROJECTION = { userId: 1, hashtags: 1, likeCount: 1, viewCount: 1, commentCount: 1, shareCount: 1, saveCount: 1, watchStats: 1, createdAt: 1 };

const httpError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const isGuest = (viewer) => Boolean(viewer?.guestId);
const whoFilter = (viewer) => (isGuest(viewer) ? { guestId: viewer.guestId } : { userId: viewer });
const viewerKey = (viewer) => (isGuest(viewer) ? `g:${viewer.guestId}` : viewer ? String(viewer) : 'anon');

/** Unicode dựng sẵn (NFC: bộ gõ tổ hợp gửi "ơ" thành "o" + dấu), bỏ khoảng trắng thừa */
const clean = (q) => String(q || '').normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, 100);
/** Chữ thường, gộp khoảng trắng, tối đa 100 ký tự */
const normalize = (q) => clean(q).toLowerCase();
/** Dạng hashtag của từ khoá: bỏ #/@ đầu, bỏ khoảng trắng ("bún bò" → "búnbò") */
const asTag = (q) => normalize(q).replace(/^[#@]+/, '').replace(/\s+/g, '');

// ─── Tìm video ──────────────────────────────────────────────────────────────

async function rankVideos(viewer, q) {
  const term = q.replace(/^[#@]+/, '').trim();
  const typedTag = q.startsWith('#');
  const tag = asTag(q);
  const match = { ...access.publicMatch(), moderationStatus: { $in: ['approved', 'pending'] } };

  const [textDocs, tagDocs, profile] = await Promise.all([
    Video.find({ ...match, $text: { $search: term } }, { ...PROJECTION, score: { $meta: 'textScore' } })
      .sort({ score: { $meta: 'textScore' } })
      .limit(CANDIDATES)
      .lean(),
    /^[\p{L}\p{N}_]{1,50}$/u.test(tag) ? Video.find({ ...match, hashtags: tag }, PROJECTION).sort({ createdAt: -1 }).limit(CANDIDATES).lean() : [],
    viewer ? interest.getProfile(viewer) : null,
  ]);

  const maxText = Math.max(0, ...textDocs.map((d) => d.score || 0)) || 1;
  const byId = new Map();
  for (const d of textDocs) byId.set(String(d._id), { v: d, rel: (d.score || 0) / maxText });
  const tagIds = new Set();
  for (const d of tagDocs) {
    const id = String(d._id);
    tagIds.add(id);
    const rel = typedTag ? 1 : 0.9;
    const cur = byId.get(id);
    if (!cur) byId.set(id, { v: d, rel });
    else cur.rel = Math.max(cur.rel, rel);
  }
  // Gõ "#tag": video có đúng hashtag xếp trước hẳn video chỉ khớp chữ — chỉ mục $text bỏ qua dấu
  // nên "#meo" còn khớp cả tiêu đề "Mẹo công nghệ"
  if (typedTag && tagIds.size) {
    for (const [id, x] of byId) if (!tagIds.has(id)) x.rel *= 0.5;
  }

  const hidden = new Set(profile?.hidden || []);
  const norm = reco.profileNorm(profile);
  const now = new Date();
  const ranked = [];
  for (const [id, { v, rel }] of byId) {
    if (hidden.has(id)) continue;
    const fit = Math.max(-0.5, reco.interestScore(v, profile, norm));
    const score = rel * (1 + 0.3 * fit + 0.3 * reco.qualityScore(v)) + 0.1 * reco.freshScore(v, now);
    ranked.push({ id, v, score });
  }
  ranked.sort((a, b) => b.score - a.score || b.id.localeCompare(a.id));
  return ranked;
}

/** Từ khoá trùng hashtag của các kết quả đầu → cộng điểm sở thích cho các hashtag đó */
async function learnFromQuery(viewer, q, ranked) {
  if (!viewer || !ranked.length) return;
  const tokens = new Set([asTag(q), ...normalize(q).replace(/^[#@]+/, '').split(' ')].filter(Boolean));
  const seen = new Set(ranked.slice(0, SIGNAL_TOP).flatMap((x) => interest.topicTags(x.v.hashtags)));
  const matched = [...tokens].filter((t) => seen.has(t));
  if (matched.length) await interest.recordSignal(viewer, { hashtags: matched }, 'search');
}

async function logSearch(viewer, q, resultCount) {
  const norm = normalize(q);
  if (!norm) return;
  if (viewer) {
    const last = await SearchLog.findOne(whoFilter(viewer)).sort({ createdAt: -1 }).select('norm createdAt').lean();
    if (last && last.norm === norm && Date.now() - last.createdAt < DEDUPE_MS) return;
  }
  await SearchLog.create({
    userId: viewer && !isGuest(viewer) ? viewer : null,
    guestId: isGuest(viewer) ? viewer.guestId : null,
    query: clean(q),
    norm,
    resultCount,
  });
}

/**
 * @param {*} viewer   userId | { guestId } | null
 * @param {string} rawQ  từ khoá ("#tag" = tìm theo hashtag)
 * @param {number} page  số trang (0-based)
 * @param {number} limit
 */
async function searchVideos(viewer, rawQ, page, limit) {
  const q = clean(rawQ);
  if (!q.replace(/^[#@]+/, '').trim()) throw httpError('Search query is required', 400);

  const key = `search:${viewerKey(viewer)}:${normalize(q)}`;
  let ids = null;
  if (page > 0) {
    try {
      ids = JSON.parse((await redis.get(key)) || 'null');
    } catch {
      ids = null;
    }
  }
  if (!ids) {
    const ranked = await rankVideos(viewer, q);
    ids = ranked.map((x) => x.id);
    redis.set(key, JSON.stringify(ids), 'EX', LIST_TTL).catch(() => {});
    // Lượt tìm mới (trang đầu) → ghi lịch sử + học sở thích. Lỗi không làm hỏng kết quả tìm kiếm.
    if (page === 0) {
      await Promise.all([logSearch(viewer, q, ids.length), learnFromQuery(viewer, q, ranked)]).catch((err) =>
        console.warn('[search] Ghi lịch sử / sở thích lỗi:', err.message)
      );
    }
  }
  const start = page * limit;
  const videos = await reco.hydrate(ids.slice(start, start + limit));
  return { videos, nextCursor: ids.length > start + limit ? String(page + 1) : null };
}

/** Lượt xem đến từ trang kết quả tìm kiếm → ghi video được bấm vào lần tìm gần nhất (trong 30 phút) */
async function recordClick(viewer, videoId) {
  if (!viewer || !videoId) return;
  try {
    const last = await SearchLog.findOne({ ...whoFilter(viewer), createdAt: { $gte: new Date(Date.now() - CLICK_WINDOW_MS) } })
      .sort({ createdAt: -1 })
      .select('_id')
      .lean();
    if (last) await SearchLog.updateOne({ _id: last._id }, { $addToSet: { clicks: videoId } });
  } catch (err) {
    console.warn('[search] Ghi lượt bấm lỗi:', err.message);
  }
}

// ─── Lịch sử / gợi ý / khám phá ─────────────────────────────────────────────

/** "Tìm kiếm gần đây": các từ khoá khác nhau, mới nhất trước */
async function getHistory(viewer, limit = 10) {
  if (!viewer) return [];
  const rows = await SearchLog.aggregate([
    { $match: { ...whoFilter(viewer), hiddenAt: null } },
    { $sort: { createdAt: -1 } },
    { $limit: 200 },
    { $group: { _id: '$norm', query: { $first: '$query' }, at: { $first: '$createdAt' } } },
    { $sort: { at: -1 } },
    { $limit: limit },
  ]);
  return rows.map((r) => r.query);
}

/** Xoá 1 từ khoá (q) hoặc toàn bộ lịch sử khỏi "Tìm kiếm gần đây" */
async function clearHistory(viewer, q) {
  if (!viewer) return 0;
  const filter = { ...whoFilter(viewer), hiddenAt: null };
  if (q) filter.norm = normalize(q);
  const r = await SearchLog.updateMany(filter, { $set: { hiddenAt: new Date() } });
  return r.modifiedCount || 0;
}

/** Hashtag bắt đầu bằng `prefix`, xếp theo số video công khai */
async function hashtagsByPrefix(prefix, limit) {
  const re = new RegExp(`^${escapeRegex(prefix)}`);
  const rows = await Video.aggregate([
    { $match: { ...access.publicMatch(), hashtags: re } },
    { $unwind: '$hashtags' },
    { $match: { hashtags: re } },
    { $group: { _id: '$hashtags', count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
    { $limit: limit },
  ]);
  return rows.filter((r) => !interest.GENERIC_TAGS.has(r._id)).map((r) => ({ tag: r._id, count: r.count }));
}

/** Từ khoá được nhiều người (khác nhau) tìm trong 30 ngày, bắt đầu bằng `prefix` */
async function popularQueries(prefix, limit) {
  const rows = await SearchLog.aggregate([
    { $match: { norm: new RegExp(`^${escapeRegex(prefix)}`), createdAt: { $gte: new Date(Date.now() - 30 * 864e5) }, resultCount: { $gt: 0 } } },
    { $group: { _id: '$norm', query: { $last: '$query' }, who: { $addToSet: { $ifNull: ['$userId', { $ifNull: ['$guestId', 'anon'] }] } } } },
    { $project: { query: 1, people: { $size: '$who' } } },
    { $sort: { people: -1, _id: 1 } },
    { $limit: limit },
  ]);
  return rows.map((r) => r.query);
}

/**
 * Gợi ý khi gõ ô tìm kiếm.
 * @returns {Promise<{ history: string[], queries: string[], hashtags: {tag, count}[] }>}
 */
async function suggest(viewer, prefix) {
  const p = normalize(prefix);
  const history = await getHistory(viewer, p ? 50 : 8);
  if (!p) return { history, queries: [], hashtags: [] };
  const bare = p.replace(/^[#@]+/, '');
  const mine = history.filter((h) => normalize(h).includes(bare)).slice(0, 4);
  if (!bare) return { history: mine, queries: [], hashtags: [] };
  const [queries, hashtags] = await Promise.all([
    p.startsWith('#') ? [] : popularQueries(bare, 6),
    hashtagsByPrefix(bare.replace(/\s+/g, ''), 6),
  ]);
  const mineSet = new Set(mine.map(normalize));
  return { history: mine, queries: queries.filter((x) => !mineSet.has(normalize(x))).slice(0, 4), hashtags };
}

/**
 * Trang Khám phá (chưa gõ gì): lịch sử, hashtag hợp sở thích, hashtag xu hướng 7 ngày.
 * @param {Function} trendingHashtags  videoService.getTrendingHashtags (truyền vào để tránh vòng phụ thuộc)
 */
async function discover(viewer, trendingHashtags) {
  const [history, profile, trending] = await Promise.all([
    getHistory(viewer, 10),
    viewer ? interest.getProfile(viewer) : null,
    trendingHashtags(30),
  ]);
  const forYou = Object.entries(profile?.tags || {})
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([t]) => t);
  const trend = trending
    .map((t) => t.hashtag)
    .filter((t) => !interest.GENERIC_TAGS.has(t) && !forYou.includes(t))
    .slice(0, 12);
  return { history, forYouTags: forYou, trendingTags: trend };
}

module.exports = { normalize, searchVideos, recordClick, getHistory, clearHistory, suggest, discover };
