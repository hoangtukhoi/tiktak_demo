/**
 * Tìm kiếm video cá nhân hoá + lịch sử / gợi ý từ khoá.
 *
 * Ứng viên (searchEngine.service):
 *   - khớp chữ: không dấu, gõ dở, từ đồng nghĩa; Atlas Search thêm chịu lỗi gõ (SEARCH_ENGINE=atlas)
 *   - theo ý nghĩa: vector nội dung (ai-service /embed), chỉ lấy video đủ gần
 *   - đúng hashtag (gõ "bún bò" → #búnbò) và chỉ mục $text cũ (video chưa kịp lập chỉ mục)
 * Độ liên quan (0..1) = điểm khớp chữ; khớp cả chữ lẫn ý nghĩa được cộng thêm; chỉ khớp ý nghĩa tối đa 0.7;
 *   đúng hashtag = 1 (gõ "#tag") / 0.9 (gõ "tag"); video hay được bấm với từ khoá này được cộng tới 25%.
 * Xếp hạng: điểm = độ liên quan × (1 + 0.3·hợp sở thích + 0.3·chất lượng) + 0.1·độ mới
 *   (hợp sở thích, chất lượng, độ mới dùng chung công thức với feed — recommendation.service).
 * Ít hơn 3 kết quả → thử sửa lỗi gõ: 0 kết quả thì tự tìm theo từ đã sửa, có ít thì gợi ý "Có phải bạn muốn tìm".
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
const engine = require('./searchEngine.service');

const CANDIDATES = 300;
const LIST_TTL = 60; // giây
const DEDUPE_MS = 10 * 60 * 1000; // cùng người tìm lại cùng từ khoá trong 10 phút → không ghi thêm
const CLICK_WINDOW_MS = 30 * 60 * 1000;
const SIGNAL_TOP = 20;
const LOG_RESULTS = 20; // lưu id các kết quả đầu vào SearchLog → tính vị trí video được bấm
const CLICK_DAYS = 30;
const STRONG_REL = 0.5;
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

const matchOf = () => ({ ...access.publicMatch(), moderationStatus: { $in: ['approved', 'pending'] } });

/** Từ khoá này trong 30 ngày: số lượt tìm + số lượt bấm từng video */
async function clickStats(norm) {
  const rows = await SearchLog.aggregate([
    { $match: { norm, createdAt: { $gte: new Date(Date.now() - CLICK_DAYS * 864e5) } } },
    { $facet: { searches: [{ $count: 'n' }], clicks: [{ $unwind: '$clicks' }, { $group: { _id: '$clicks', n: { $sum: 1 } } }] } },
  ]);
  const r = rows[0] || {};
  return { searches: r.searches?.[0]?.n || 0, clicks: new Map((r.clicks || []).map((c) => [String(c._id), c.n])) };
}

/** Độ liên quan của kết quả theo ý nghĩa: 0.35..0.7 theo mức nổi trội (z) */
const semanticRel = ({ z }) => 0.35 + 0.35 * (z == null ? 0.5 : Math.min(1, Math.max(0, (z - 1.5) / 2)));
const SEMANTIC_ONLY_MAX = 8; // kết quả chỉ khớp ý nghĩa: tối đa 8, và chỉ khi khớp chữ có ít hơn 5 video

async function rankVideos(viewer, q) {
  const term = q.replace(/^[#@]+/, '').trim();
  const typedTag = q.startsWith('#');
  const tag = asTag(q);
  const match = matchOf();

  const [lex, textDocs, tagDocs, sem, profile, clicks] = await Promise.all([
    engine.lexical(match, term),
    // Chỉ mục $text cũ: chỉ cho video vừa sửa mà vòng quét chưa kịp lập lại chỉ mục
    Video.find({ ...match, searchIndexedAt: null, $text: { $search: term } }, { ...PROJECTION, score: { $meta: 'textScore' } })
      .sort({ score: { $meta: 'textScore' } })
      .limit(100)
      .lean(),
    /^[\p{L}\p{N}_]{1,50}$/u.test(tag) ? Video.find({ ...match, hashtags: tag }, PROJECTION).sort({ createdAt: -1 }).limit(CANDIDATES).lean() : [],
    typedTag ? [] : engine.semantic(match, term).catch((err) => {
      console.warn('[search] Tìm theo ý nghĩa lỗi:', err.message);
      return [];
    }),
    viewer ? interest.getProfile(viewer) : null,
    clickStats(normalize(q)).catch(() => ({ searches: 0, clicks: new Map() })),
  ]);

  const byId = new Map();
  const put = (v, rel) => {
    const id = String(v._id);
    const cur = byId.get(id);
    if (!cur) byId.set(id, { v, rel });
    else cur.rel = Math.max(cur.rel, rel);
  };
  for (const x of lex.items) put(x.v, x.rel);
  const maxText = Math.max(0, ...textDocs.map((d) => d.score || 0)) || 1;
  for (const d of textDocs) put(d, 0.8 * ((d.score || 0) / maxText));
  // Theo ý nghĩa: khớp cả chữ → cộng thêm; chỉ khớp ý nghĩa → tối đa 0.7, chỉ khi khớp chữ ra ít
  const lexicalCount = byId.size;
  let semanticOnly = 0;
  for (const x of sem) {
    const s = semanticRel(x);
    const cur = byId.get(String(x.v._id));
    if (cur) cur.rel = Math.min(1, cur.rel + 0.2 * s);
    else if (lexicalCount < 5 && semanticOnly < SEMANTIC_ONLY_MAX) {
      byId.set(String(x.v._id), { v: x.v, rel: s });
      semanticOnly += 1;
    }
  }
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

  // Video hay được bấm khi tìm từ khoá này (cần ≥ 5 lượt tìm để tránh nhiễu)
  if (clicks.searches >= 5) {
    for (const [id, x] of byId) {
      const n = clicks.clicks.get(id);
      if (n) x.rel *= 1 + 0.25 * Math.min(1, n / clicks.searches);
    }
  }

  const hidden = new Set(profile?.hidden || []);
  const norm = reco.profileNorm(profile);
  const now = new Date();
  const ranked = [];
  for (const [id, { v, rel }] of byId) {
    if (hidden.has(id)) continue;
    const fit = Math.max(-0.5, reco.interestScore(v, profile, norm));
    const score = rel * (1 + 0.3 * fit + 0.3 * reco.qualityScore(v)) + 0.1 * reco.freshScore(v, now);
    ranked.push({ id, v, score, rel });
  }
  ranked.sort((a, b) => b.score - a.score || b.id.localeCompare(a.id));
  return { ranked, engine: lex.engine, semantic: sem.length };
}

/** Từ khoá trùng hashtag của các kết quả đầu → cộng điểm sở thích cho các hashtag đó */
async function learnFromQuery(viewer, q, ranked) {
  if (!viewer || !ranked.length) return;
  const tokens = new Set([asTag(q), ...normalize(q).replace(/^[#@]+/, '').split(' ')].filter(Boolean));
  const seen = new Set(ranked.slice(0, SIGNAL_TOP).flatMap((x) => interest.topicTags(x.v.hashtags)));
  const matched = [...tokens].filter((t) => seen.has(t));
  if (matched.length) await interest.recordSignal(viewer, { hashtags: matched }, 'search');
}

async function logSearch(viewer, q, resultCount, extra = {}) {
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
    ...extra,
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

  const key = `search:v2:${viewerKey(viewer)}:${normalize(q)}`;
  let list = null;
  if (page > 0) {
    try {
      list = JSON.parse((await redis.get(key)) || 'null');
    } catch {
      list = null;
    }
  }
  if (!list) {
    let r = await rankVideos(viewer, q);
    let correctedTo = null;
    let suggestion = null;
    // Ít kết quả khớp chắc chắn → thử sửa lỗi gõ ("bonh da" → "bóng đá").
    // Kết quả chỉ khớp nhờ chịu lỗi gõ của Atlas (độ liên quan ≤ 0.5, VD "bonh" ~ "bình") không tính là chắc chắn.
    const strong = (x) => x.ranked.filter((y) => y.rel > STRONG_REL).length;
    if (strong(r) < 3 && !q.startsWith('#')) {
      const term = q.replace(/^[#@]+/, '').trim();
      const fix = await engine.correct(matchOf(), term).catch(() => null);
      if (fix && normalize(fix) !== normalize(term)) {
        if (!strong(r)) {
          const r2 = await rankVideos(viewer, fix);
          if (strong(r2)) {
            r = r2;
            correctedTo = fix;
          }
        } else suggestion = fix;
      }
    }
    const { ranked } = r;
    list = { ids: ranked.map((x) => x.id), correctedTo, suggestion };
    redis.set(key, JSON.stringify(list), 'EX', LIST_TTL).catch(() => {});
    // Lượt tìm mới (trang đầu) → ghi lịch sử + học sở thích. Lỗi không làm hỏng kết quả tìm kiếm.
    if (page === 0) {
      const extra = { results: list.ids.slice(0, LOG_RESULTS), engine: r.engine, semanticHits: r.semantic, correctedTo };
      await Promise.all([logSearch(viewer, q, list.ids.length, extra), learnFromQuery(viewer, correctedTo || q, ranked)]).catch((err) =>
        console.warn('[search] Ghi lịch sử / sở thích lỗi:', err.message)
      );
    }
  }
  const { ids } = list;
  const start = page * limit;
  const videos = await reco.hydrate(ids.slice(start, start + limit));
  return {
    videos,
    nextCursor: ids.length > start + limit ? String(page + 1) : null,
    correctedTo: list.correctedTo || null,
    suggestion: list.suggestion || null,
  };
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
