/**
 * Số liệu tab AI của trang quản trị: các mô hình làm việc thế nào và người kiểm duyệt phải sửa lại bao nhiêu.
 *
 *  - Quét NSFW video   : Video tạo trong kỳ đã được quét (moderation.source)
 *  - Kiểm duyệt bình luận: Comment tạo trong kỳ được chấm điểm (model / keyword)
 *  - Lồng tiếng        : AudioTrack tạo trong kỳ
 *  - Phụ đề gốc        : collection Caption (toàn bộ, không theo kỳ)
 *  - Tìm kiếm          : SearchLog trong kỳ (tỉ lệ có kết quả / có bấm, vị trí bấm, từ khoá không ra gì)
 */
const Video = require('../models/Video');
const Comment = require('../models/Comment');
const AuditLog = require('../models/AuditLog');
const AudioTrack = require('../models/AudioTrack');
const Caption = require('../models/Caption');
const SearchLog = require('../models/SearchLog');
const analytics = require('./analytics.service');
const videoModeration = require('./videoModeration.service');
const commentModeration = require('./commentModeration.service');

// Đọc lúc gọi (không destructure khi nạp module) để test mock analytics.service vẫn nạp được file này
const I = () => analytics._internals;

const LOW_CONFIDENCE = 0.6;
const ids = (rows) => new Set(rows.map((r) => String(r.targetId)));

/** Quét NSFW video */
async function nsfwStats(cur) {
  const videos = await Video.find({ createdAt: cur, 'moderation.source': { $in: ['model', 'none'] }, status: { $ne: 'deleted' } })
    .select('_id moderationStatus moderationHold moderation flagReason')
    .lean();
  const vidIds = videos.map((v) => v._id);
  const logs = vidIds.length
    ? await AuditLog.find({ targetType: 'video', targetId: { $in: vidIds }, action: { $in: ['approve_video', 'remove_video'] } })
      .select('targetId action details createdAt').lean()
    : [];
  // Lần duyệt video từng bị AI giữ lại: log mới ghi wasHeld, log cũ chỉ có previousStatus 'flagged'
  const approvedAfterHold = ids(logs.filter((l) => l.action === 'approve_video'
    && (l.details?.wasHeld === true || (l.details?.wasHeld === undefined && l.details?.previousStatus === 'flagged'))));
  const removedByStaff = ids(logs.filter((l) => l.action === 'remove_video'));

  let passed = 0; let held = 0; let autoRemoved = 0; let notScanned = 0; let heldApproved = 0; let passedThenRemoved = 0;
  videos.forEach((v) => {
    const id = String(v._id);
    if (v.moderation?.source === 'none') { notScanned += 1; return; }
    // Bị AI tự gỡ: đang removed + hold mà không có ai bấm gỡ
    if (v.moderationStatus === 'removed' && v.moderationHold && !removedByStaff.has(id)) { autoRemoved += 1; return; }
    const wasHeld = v.moderationHold || approvedAfterHold.has(id);
    if (wasHeld) {
      held += 1;
      if (approvedAfterHold.has(id)) heldApproved += 1;
    } else {
      passed += 1;
      if (removedByStaff.has(id)) passedThenRemoved += 1;
    }
  });
  const scores = videos.map((v) => v.moderation?.score).filter((s) => typeof s === 'number');
  const cfg = videoModeration.config();
  return {
    scanned: passed + held + autoRemoved,
    passed,
    held,
    autoRemoved,
    notScanned,
    heldApproved,
    heldApprovedRate: held ? Math.round((heldApproved / held) * 1000) / 10 : null,
    passedThenRemoved,
    histogram: histogram(scores),
    config: { mode: cfg.mode, reviewThreshold: cfg.review, rejectThreshold: cfg.reject, rejectRatio: cfg.rejectRatio, fallback: cfg.fallback },
  };
}

/** 10 khoảng điểm 0–10%, 10–20%, … 90–100% */
function histogram(scores) {
  const buckets = Array(10).fill(0);
  scores.forEach((s) => { buckets[Math.min(9, Math.max(0, Math.floor(s * 10)))] += 1; });
  return buckets;
}

/** Kiểm duyệt bình luận */
async function commentStats(cur) {
  const [total, comments, status] = await Promise.all([
    Comment.countDocuments({ createdAt: cur }),
    Comment.find({ createdAt: cur, 'moderation.source': { $in: ['model', 'keyword'] } })
      .select('_id moderationStatus moderation')
      .lean(),
    commentModeration.status(),
  ]);
  const bySource = { model: 0, keyword: 0 };
  let autoHidden = 0;
  let blocked = 0;
  comments.forEach((c) => {
    bySource[c.moderation.source] += 1;
    if (c.moderationStatus === 'rejected' && !c.moderation?.reviewedBy) autoHidden += 1;
    // Bị chặn lúc đăng: điểm vượt ngưỡng chờ duyệt (đang chờ, đã ẩn, hoặc đã được duyệt lại)
    if (typeof c.moderation?.score === 'number' && c.moderation.score >= status.reviewThreshold) blocked += 1;
  });
  const overturned = comments.length
    ? await AuditLog.countDocuments({
      action: 'approve_comment',
      targetId: { $in: comments.map((c) => c._id) },
      'details.previousStatus': { $in: ['rejected', 'pending'] },
    })
    : 0;
  return {
    total,
    scored: comments.length,
    bySource,
    autoHidden,
    blocked,
    overturned,
    overturnedRate: blocked ? Math.round((overturned / blocked) * 1000) / 10 : null,
    histogram: histogram(comments.map((c) => c.moderation?.score).filter((s) => typeof s === 'number')),
    status,
  };
}

/** Lỗi lồng tiếng → nhóm lỗi chuẩn (bỏ id, số, URL) */
function normalizeError(msg) {
  const s = String(msg || '').toLowerCase();
  if (!s) return 'Không rõ';
  if (s.includes('lời thoại') || s.includes('no speech') || s.includes('empty transcript')) return 'Không có lời thoại';
  if (s.includes('connectionclosed') || s.includes('edge-tts') || s.includes('/tts') || s.includes('giọng đọc')) return 'Giọng đọc lỗi / mất kết nối';
  if (s.includes('/translate') || s.includes('dịch')) return 'Dịch máy lỗi';
  if (s.includes('/transcribe') || s.includes('whisper')) return 'Nhận dạng giọng nói lỗi';
  if (s.includes('econnrefused') || s.includes('chưa chạy') || s.includes('không kết nối')) return 'AI service không chạy';
  if (s.includes('hỗ trợ') || s.includes('not supported') || s.includes('unsupported')) return 'Ngôn ngữ chưa hỗ trợ';
  if (s.includes('timeout') || s.includes('etimedout')) return 'Quá thời gian';
  return String(msg)
    .replace(/https?:\/\/\S+/g, '…')
    .replace(/[0-9a-f]{24}/gi, '…')
    .replace(/\d+/g, 'N')
    .slice(0, 60);
}

async function dubbingStats(cur) {
  const tracks = await AudioTrack.find({ createdAt: cur }).select('sourceLang targetLang status error createdAt updatedAt').lean();
  const pairs = new Map();
  const errors = new Map();
  let done = 0; let failed = 0;
  const secs = [];
  tracks.forEach((t) => {
    const key = `${t.sourceLang}→${t.targetLang}`;
    const p = pairs.get(key) || { source: t.sourceLang, target: t.targetLang, total: 0, done: 0, failed: 0 };
    p.total += 1;
    if (t.status === 'done') {
      p.done += 1; done += 1;
      const sec = (t.updatedAt - t.createdAt) / 1000;
      if (sec >= 0 && sec < 6 * 3600) secs.push(sec);
    } else if (t.status === 'failed') {
      p.failed += 1; failed += 1;
      const e = normalizeError(t.error);
      errors.set(e, (errors.get(e) || 0) + 1);
    }
    pairs.set(key, p);
  });
  const finished = done + failed;
  const med = I().median(secs);
  return {
    total: tracks.length,
    done,
    failed,
    inProgress: tracks.length - finished,
    successRate: finished ? Math.round((done / finished) * 1000) / 10 : null,
    medianSec: med === null ? null : Math.round(med),
    pairs: [...pairs.values()].sort((a, b) => b.total - a.total),
    topErrors: [...errors.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 5),
  };
}

/** Phụ đề gốc: độ phủ trên video đang có, phân bố ngôn ngữ, video nhận diện kém chắc chắn */
async function captionStats() {
  const readyIds = await Video.distinct('_id', { status: 'ready', moderationStatus: { $ne: 'removed' } });
  const [byStatus, byLang, lowConf] = await Promise.all([
    Caption.aggregate([{ $match: { videoId: { $in: readyIds } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Caption.aggregate([{ $match: { videoId: { $in: readyIds }, status: 'done' } }, { $group: { _id: '$lang', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Caption.find({ videoId: { $in: readyIds }, status: 'done', langProbability: { $lt: LOW_CONFIDENCE } })
      .sort({ langProbability: 1 })
      .limit(50)
      .populate({ path: 'videoId', select: 'title thumbnailUrl userId', populate: { path: 'userId', select: 'username' } })
      .select('videoId lang langProbability')
      .lean(),
  ]);
  const st = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  const doneCount = st.done || 0;
  return {
    readyVideos: readyIds.length,
    withCaption: doneCount,
    noSpeech: st.none || 0,
    failed: st.failed || 0,
    pending: (st.pending || 0) + (st.processing || 0),
    coverage: readyIds.length ? Math.round((doneCount / readyIds.length) * 1000) / 10 : null,
    langs: byLang.map((r) => ({ lang: r._id || 'unknown', count: r.n, pct: doneCount ? Math.round((r.n / doneCount) * 1000) / 10 : 0 })),
    lowConfidenceThreshold: LOW_CONFIDENCE,
    lowConfidence: lowConf
      .filter((c) => c.videoId)
      .map((c) => ({
        videoId: c.videoId._id,
        title: c.videoId.title,
        thumbnailUrl: c.videoId.thumbnailUrl,
        author: c.videoId.userId?.username || null,
        lang: c.lang,
        langProbability: c.langProbability,
      })),
  };
}

/** Tìm kiếm: chất lượng kết quả + tình trạng chỉ mục */
async function searchStats(cur) {
  const [logs, ready, indexed, withVector] = await Promise.all([
    SearchLog.find({ createdAt: cur }).select('query norm resultCount clicks results correctedTo semanticHits userId guestId').limit(50000).lean(),
    Video.countDocuments({ status: 'ready' }),
    Video.countDocuments({ status: 'ready', searchIndexedAt: { $ne: null } }),
    Video.countDocuments({ status: 'ready', 'embedding.0': { $exists: true } }),
  ]);
  const withResults = logs.filter((l) => l.resultCount > 0);
  const clicked = withResults.filter((l) => l.clicks?.length);
  const positions = [];
  for (const l of clicked) {
    const res = (l.results || []).map(String);
    for (const c of l.clicks) {
      const i = res.indexOf(String(c));
      if (i >= 0) positions.push(i + 1);
    }
  }
  // Gom theo từ khoá: số người (khác nhau) đã tìm
  const group = (rows) => {
    const m = new Map();
    for (const l of rows) {
      const g = m.get(l.norm) || { query: l.query, who: new Set(), searches: 0 };
      g.who.add(String(l.userId || l.guestId || `anon:${l._id}`));
      g.searches += 1;
      m.set(l.norm, g);
    }
    return [...m.values()].map((g) => ({ query: g.query, people: g.who.size, searches: g.searches }))
      .sort((a, b) => b.people - a.people || b.searches - a.searches).slice(0, 8);
  };
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  return {
    total: logs.length,
    noResult: logs.length - withResults.length,
    noResultRate: pct(logs.length - withResults.length, logs.length),
    clickRate: pct(clicked.length, withResults.length),
    avgClickPosition: positions.length ? Math.round((positions.reduce((a, b) => a + b, 0) / positions.length) * 10) / 10 : null,
    corrected: logs.filter((l) => l.correctedTo).length,
    semanticHelped: logs.filter((l) => l.semanticHits > 0).length,
    topQueries: group(logs),
    zeroQueries: group(logs.filter((l) => !l.resultCount)),
    noClickQueries: group(withResults.filter((l) => !l.clicks?.length)).filter((q) => q.searches >= 2),
    index: { engine: require('./searchEngine.service').engineName(), ready, indexed, withVector },
  };
}

async function buildAI(spec) {
  const w = I().windowOf(spec);
  const cur = I().range(w.start, w.end);
  const [nsfw, comments, dubbing, captions, search] = await Promise.all([nsfwStats(cur), commentStats(cur), dubbingStats(cur), captionStats(), searchStats(cur)]);
  return {
    range: w.days,
    period: { from: w.keys[0], to: w.keys[w.keys.length - 1], custom: typeof spec === 'object' },
    generatedAt: new Date().toISOString(),
    nsfw,
    comments,
    dubbing,
    captions,
    search,
  };
}

exports.getAIAnalytics = (spec) => I().cached(`analytics:v2:ai:${I().specKey(spec)}`, 120, () => buildAI(spec));
exports._internals = { normalizeError, histogram };
