/**
 * Hộp thư kiểm duyệt: gom mọi việc cần người xử lý vào một danh sách, cũ nhất lên đầu.
 *
 *  held            video AI giữ lại (moderationHold + flagged) — đang ẩn khỏi mọi người
 *  videoReports    video bị người dùng báo cáo (gom theo video) — vẫn hiển thị
 *  comments        bình luận chờ duyệt (model / bộ lọc chấm điểm nghi vấn) — đang ẩn
 *  contentReports  bình luận / tài khoản bị báo cáo (gom theo đối tượng)
 *  scanning        video đang được quét (chỉ để theo dõi, không tính là việc cần làm)
 *
 * Nội dung đã bị chủ xoá (video status 'deleted', bình luận isDeleted) không bao giờ vào hộp thư.
 * Mỗi nguồn lấy tối đa SOURCE_CAP mục rồi gộp, sắp xếp và cắt trang trong bộ nhớ (dữ liệu đồ án nhỏ).
 */
const Video = require('../models/Video');
const User = require('../models/User');
const Comment = require('../models/Comment');
const Report = require('../models/Report');
const ContentReport = require('../models/ContentReport');
const { isLive } = require('../utils/videoAccess');

const SOURCE_CAP = 300;
const TYPES = ['all', 'held', 'videoReports', 'comments', 'contentReports', 'scanning'];
const KIND_GROUP = { held: 'held', video_report: 'videoReports', comment: 'comments', comment_report: 'contentReports', user_report: 'contentReports', scanning: 'scanning' };

const AUTHOR_FIELDS = 'username displayName avatarUrl isVerified bannedAt';
const idStr = (x) => String(x?._id || x);
const countReasons = (reasons) => reasons.reduce((acc, r) => ({ ...acc, [r]: (acc[r] || 0) + 1 }), {});

/** Báo cáo đang mở gom theo đối tượng: { _id, count, firstAt, lastAt, reasons, latest[5] } */
const groupOpen = (Model, match, key) =>
  Model.aggregate([
    { $match: { ...match, status: { $ne: 'resolved' } } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: key,
        count: { $sum: 1 },
        firstAt: { $min: '$createdAt' },
        lastAt: { $max: '$createdAt' },
        reasons: { $push: '$reason' },
        latest: { $push: { _id: '$_id', reason: '$reason', note: '$note', reporterId: '$reporterId', createdAt: '$createdAt' } },
      },
    },
    { $sort: { firstAt: 1 } },
    { $limit: SOURCE_CAP },
    { $project: { count: 1, firstAt: 1, lastAt: 1, reasons: 1, latest: { $slice: ['$latest', 5] } } },
  ]);

/** Thông tin báo cáo gắn vào 1 mục */
const reportInfo = (g, reporterById) =>
  g
    ? {
      openReports: g.count,
      lastReportedAt: g.lastAt,
      reasonCounts: countReasons(g.reasons),
      reports: g.latest.map((r) => ({ ...r, reporterId: reporterById.get(String(r.reporterId)) || null })),
    }
    : { openReports: 0, lastReportedAt: null, reasonCounts: {}, reports: [] };

const videoBrief = (v) => v && {
  _id: v._id,
  title: v.title,
  thumbnailUrl: v.thumbnailUrl,
  author: v.userId && typeof v.userId === 'object' ? { _id: v.userId._id, username: v.userId.username } : null,
};

async function loadSources() {
  const [held, scanning, videoGroups, pendingComments, commentGroups, userGroups] = await Promise.all([
    Video.find({ moderationHold: true, moderationStatus: 'flagged', status: { $ne: 'deleted' } })
      .sort({ createdAt: 1 }).limit(SOURCE_CAP).populate('userId', AUTHOR_FIELDS).lean(),
    Video.find({ moderationStatus: 'pending', status: 'processing' })
      .sort({ createdAt: 1 }).limit(SOURCE_CAP).populate('userId', AUTHOR_FIELDS).lean(),
    groupOpen(Report, {}, '$videoId'),
    Comment.find({ moderationStatus: 'pending', isDeleted: false })
      .sort({ createdAt: 1 }).limit(SOURCE_CAP)
      .populate('userId', AUTHOR_FIELDS)
      .populate({ path: 'videoId', select: 'title thumbnailUrl status userId', populate: { path: 'userId', select: 'username' } })
      .lean(),
    groupOpen(ContentReport, { targetType: 'comment' }, '$targetId'),
    groupOpen(ContentReport, { targetType: 'user' }, '$targetId'),
  ]);

  // Tải đối tượng của các nhóm báo cáo
  const [reportedVideos, reportedComments, reportedUsers] = await Promise.all([
    Video.find({ _id: { $in: videoGroups.map((g) => g._id) }, status: { $ne: 'deleted' } }).populate('userId', AUTHOR_FIELDS).lean(),
    Comment.find({ _id: { $in: commentGroups.map((g) => g._id) }, isDeleted: false })
      .populate('userId', AUTHOR_FIELDS)
      .populate({ path: 'videoId', select: 'title thumbnailUrl status userId', populate: { path: 'userId', select: 'username' } })
      .lean(),
    User.find({ _id: { $in: userGroups.map((g) => g._id) }, bannedAt: null })
      .select('username displayName avatarUrl isVerified role bannedAt followerCount videoCount createdAt').lean(),
  ]);
  const reporterIds = [...new Set([...videoGroups, ...commentGroups, ...userGroups].flatMap((g) => g.latest.map((r) => String(r.reporterId))))];
  const reporters = await User.find({ _id: { $in: reporterIds } }).select('username avatarUrl').lean();
  const reporterById = new Map(reporters.map((u) => [String(u._id), u]));

  const videoGroupById = new Map(videoGroups.map((g) => [String(g._id), g]));
  const commentGroupById = new Map(commentGroups.map((g) => [String(g._id), g]));
  const userGroupById = new Map(userGroups.map((g) => [String(g._id), g]));
  const heldIds = new Set(held.map((v) => String(v._id)));
  const pendingIds = new Set();

  const items = [];

  held.forEach((v) => {
    items.push({
      kind: 'held',
      id: v._id,
      waitingSince: v.createdAt,
      visible: false,
      title: v.title,
      author: v.userId,
      reason: v.flagReason,
      score: v.moderation?.score ?? null,
      scoreSource: v.moderation?.source || null,
      thumbnailUrl: v.thumbnailUrl,
      video: videoBrief(v),
      moderationStatus: v.moderationStatus,
      ...reportInfo(videoGroupById.get(String(v._id)), reporterById),
    });
  });

  const videoById = new Map(reportedVideos.map((v) => [String(v._id), v]));
  videoGroups.forEach((g) => {
    const v = videoById.get(String(g._id));
    if (!v || heldIds.has(String(v._id))) return; // đã xoá / đã nằm trong mục "AI giữ lại"
    items.push({
      kind: 'video_report',
      id: v._id,
      waitingSince: g.firstAt,
      visible: isLive(v),
      title: v.title,
      author: v.userId,
      reason: null,
      score: v.moderation?.score ?? null,
      scoreSource: v.moderation?.source || null,
      thumbnailUrl: v.thumbnailUrl,
      video: videoBrief(v),
      moderationStatus: v.moderationStatus,
      ...reportInfo(g, reporterById),
    });
  });

  pendingComments.forEach((c) => {
    if (c.videoId && c.videoId.status === 'deleted') return; // video chứa bình luận đã bị xoá
    pendingIds.add(String(c._id));
    items.push({
      kind: 'comment',
      id: c._id,
      waitingSince: c.createdAt,
      visible: false,
      title: c.content,
      author: c.userId,
      reason: c.moderation?.label || null,
      score: c.moderation?.score ?? null,
      scoreSource: c.moderation?.source || null,
      thumbnailUrl: null,
      video: videoBrief(c.videoId),
      moderationStatus: c.moderationStatus,
      ...reportInfo(commentGroupById.get(String(c._id)), reporterById),
    });
  });

  reportedComments.forEach((c) => {
    if (pendingIds.has(String(c._id))) return; // đã có trong "bình luận chờ duyệt" (kèm báo cáo)
    if (c.videoId && c.videoId.status === 'deleted') return;
    const g = commentGroupById.get(String(c._id));
    items.push({
      kind: 'comment_report',
      id: c._id,
      waitingSince: g.firstAt,
      visible: c.moderationStatus !== 'rejected' && !c.authorBanned,
      title: c.content,
      author: c.userId,
      reason: null,
      score: c.moderation?.score ?? null,
      scoreSource: c.moderation?.source || null,
      thumbnailUrl: null,
      video: videoBrief(c.videoId),
      moderationStatus: c.moderationStatus,
      ...reportInfo(g, reporterById),
    });
  });

  reportedUsers.forEach((u) => {
    const g = userGroupById.get(String(u._id));
    items.push({
      kind: 'user_report',
      id: u._id,
      waitingSince: g.firstAt,
      visible: true,
      title: u.username,
      author: u,
      user: u,
      reason: null,
      score: null,
      scoreSource: null,
      thumbnailUrl: null,
      video: null,
      ...reportInfo(g, reporterById),
    });
  });

  scanning.forEach((v) => {
    items.push({
      kind: 'scanning',
      id: v._id,
      waitingSince: v.createdAt,
      visible: false,
      title: v.title,
      author: v.userId,
      reason: null,
      score: null,
      scoreSource: null,
      thumbnailUrl: v.thumbnailUrl,
      video: videoBrief(v),
      moderationStatus: v.moderationStatus,
      openReports: 0,
      reasonCounts: {},
      reports: [],
    });
  });

  items.sort((a, b) => new Date(a.waitingSince) - new Date(b.waitingSince));
  return items;
}

/** Số mục và thời điểm của mục cũ nhất theo từng nhóm lọc */
function summarize(items) {
  const counts = { all: 0, held: 0, videoReports: 0, comments: 0, contentReports: 0, scanning: 0 };
  const oldest = {};
  items.forEach((it) => {
    const g = KIND_GROUP[it.kind];
    counts[g] += 1;
    if (g !== 'scanning') counts.all += 1;
    if (!oldest[g] || it.waitingSince < oldest[g]) oldest[g] = it.waitingSince;
  });
  return { counts, oldest };
}

const matchesSearch = (it, q) => {
  const hay = [it.title, it.author?.username, it.author?.displayName, it.video?.title, it.reason]
    .filter(Boolean).join(' ').toLowerCase();
  return hay.includes(q);
};

/**
 * @param {{ type?: string, page?: number, limit?: number, search?: string }} opts
 * @returns {{ items, counts, page, limit, total, totalPages }}
 */
async function getInbox({ type = 'all', page = 1, limit = 20, search = '' } = {}) {
  const t = TYPES.includes(type) ? type : 'all';
  const all = await loadSources();
  const { counts } = summarize(all);
  const q = String(search || '').trim().toLowerCase().slice(0, 100);
  const shown = all.filter((it) => {
    const g = KIND_GROUP[it.kind];
    if (t === 'all' ? g === 'scanning' : g !== t) return false;
    return !q || matchesSearch(it, q);
  });
  const total = shown.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const p = Math.min(Math.max(1, page), totalPages);
  return {
    items: shown.slice((p - 1) * limit, p * limit),
    counts,
    page: p,
    limit,
    total,
    totalPages,
  };
}

/** Việc cần làm cho trang Tổng quan: { heldVideos, pendingComments, openReports, scanning } — mỗi mục { count, oldestAt } */
async function getTodo() {
  const { counts, oldest } = summarize(await loadSources());
  const minDate = (...ds) => ds.filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0] || null;
  return {
    total: counts.all,
    heldVideos: { count: counts.held, oldestAt: oldest.held || null },
    pendingComments: { count: counts.comments, oldestAt: oldest.comments || null },
    openReports: {
      count: counts.videoReports + counts.contentReports,
      oldestAt: minDate(oldest.videoReports, oldest.contentReports),
      videos: counts.videoReports,
      content: counts.contentReports,
    },
    scanning: { count: counts.scanning, oldestAt: oldest.scanning || null },
  };
}

module.exports = { getInbox, getTodo, TYPES, _internals: { loadSources, summarize, idStr } };
