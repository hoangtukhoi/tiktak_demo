/**
 * Trang Tổng quan của quản trị (admin + kiểm duyệt viên):
 *  todo       việc cần làm (từ hộp thư kiểm duyệt) — số lượng + mục chờ lâu nhất
 *  today      hôm nay so với hôm qua (giờ VN)
 *  models     trạng thái các mô hình AI (không bao giờ làm hỏng cả endpoint)
 *  queues     hàng đợi xử lý nền (BullMQ)
 *  recentLogs 6 thao tác quản trị mới nhất (kiểm duyệt viên chỉ thấy thao tác kiểm duyệt)
 */
const AuditLog = require('../models/AuditLog');
const inbox = require('./adminInbox.service');
const analytics = require('./analytics.service');
const aiClient = require('./ai/aiClient');
const commentModeration = require('./commentModeration.service');
const { transcodeQueue, dubbingQueue } = require('../jobs/queue');

const DAY_MS = 24 * 3600 * 1000;
const MODERATION_ACTIONS = ['remove_video', 'approve_video', 'flag_video', 'approve_comment', 'reject_comment', 'dismiss_report'];

const withTimeout = (p, ms, fallback) =>
  Promise.race([p, new Promise((resolve) => { setTimeout(() => resolve(fallback), ms).unref?.(); })]).catch(() => fallback);

async function models() {
  const [health, comment] = await Promise.all([
    withTimeout(aiClient.health(), 6000, { available: false, error: 'timeout' }),
    withTimeout(commentModeration.status(), 6000, null),
  ]);
  if (!health || !health.available) {
    return { available: false, error: health?.error || 'unavailable', comment };
  }
  return {
    available: true,
    mock: Boolean(health.mock),
    device: health.device || null,
    whisper: health.whisper_loaded ?? null,
    whisperMultilingual: health.whisper_multilingual_loaded ?? null,
    translator: health.translator_loaded ?? null,
    tts: health.tts_engine || null,
    nsfw: health.nsfw_loaded ?? null,
    nsfwError: health.nsfw_error || null,
    comment,
  };
}

/** Số job đang chờ / đang chạy / lỗi trong 24 giờ của từng loại việc */
async function queueStats() {
  const since = Date.now() - DAY_MS;
  const failed24h = (jobs, name) => jobs.filter((j) => (!name || j.name === name) && (j.finishedOn || j.timestamp) >= since).length;
  const byName = (jobs, name) => jobs.filter((j) => j.name === name).length;
  try {
    const [tCounts, tFailed, dWaiting, dActive, dFailed] = await Promise.all([
      transcodeQueue.getJobCounts('waiting', 'active', 'delayed'),
      transcodeQueue.getJobs(['failed'], 0, 499),
      dubbingQueue.getJobs(['waiting', 'delayed'], 0, 999),
      dubbingQueue.getJobs(['active'], 0, 199),
      dubbingQueue.getJobs(['failed'], 0, 499),
    ]);
    const clean = (arr) => arr.filter(Boolean);
    const [w, a, f] = [clean(dWaiting), clean(dActive), clean(dFailed)];
    return {
      available: true,
      items: [
        { key: 'transcode', waiting: (tCounts.waiting || 0) + (tCounts.delayed || 0), active: tCounts.active || 0, failed24h: failed24h(clean(tFailed)) },
        { key: 'dubbing', waiting: byName(w, 'dubbing'), active: byName(a, 'dubbing'), failed24h: failed24h(f, 'dubbing') },
        { key: 'caption', waiting: byName(w, 'caption'), active: byName(a, 'caption'), failed24h: failed24h(f, 'caption') },
      ],
    };
  } catch (err) {
    return { available: false, error: err.message, items: [] };
  }
}

async function recentLogs(role) {
  const filter = role === 'admin' ? {} : { action: { $in: MODERATION_ACTIONS } };
  return AuditLog.find(filter).sort({ createdAt: -1 }).limit(6).populate('adminId', 'username avatarUrl role').lean();
}

async function build(role) {
  const [todo, today, m, queues, logs] = await Promise.all([
    inbox.getTodo(),
    analytics.getTodaySummary().catch(() => null),
    models(),
    queueStats(),
    recentLogs(role),
  ]);
  return { generatedAt: new Date().toISOString(), todo, today, models: m, queues, recentLogs: logs };
}

/** Cache 20 giây theo vai trò (kiểm duyệt viên thấy nhật ký khác admin) */
exports.getOverview = (role) => analytics._internals.cached(`admin:overview:v1:${role === 'admin' ? 'admin' : 'mod'}`, 20, () => build(role));
exports.MODERATION_ACTIONS = MODERATION_ACTIONS;
