/**
 * Trang quản trị mới: sửa lỗi logic kiểm duyệt + Tổng quan, Hộp thư kiểm duyệt, AI, Thống kê.
 */
jest.mock('../../src/services/videoModeration.service', () => ({
  moderateVideo: jest.fn(),
  config: () => ({ mode: 'auto', fallback: 'review', review: 0.6, reject: 0.9, rejectRatio: 0.75 }),
}));
jest.mock('fluent-ffmpeg', () => ({ getAvailableFormats: (cb) => cb(new Error('no ffmpeg')) }));

const request = require('supertest');
const app = require('../../src/app');
const Video = require('../../src/models/Video');
const User = require('../../src/models/User');
const Report = require('../../src/models/Report');
const Comment = require('../../src/models/Comment');
const ContentReport = require('../../src/models/ContentReport');
const AuditLog = require('../../src/models/AuditLog');
const AudioTrack = require('../../src/models/AudioTrack');
const Caption = require('../../src/models/Caption');
const ViewEvent = require('../../src/models/ViewEvent');
const { moderateVideo } = require('../../src/services/videoModeration.service');
const { processTranscodeJob } = require('../../src/jobs/transcodeVideo.job');
const { startOfLocalDay } = require('../../src/services/analytics.service')._internals;
const { useTestDb } = require('./helpers/db');
const { createUser, createVideo } = require('./helpers/factory');

useTestDb();

let owner; let other; let admin; let mod;
beforeEach(async () => {
  [owner, other, admin, mod] = [await createUser(), await createUser(), await createUser({ role: 'admin' }), await createUser({ role: 'moderator' })];
});

const report = (u, v, reason = 'spam') => request(app).post(`/api/videos/${v._id}/report`).set(u.auth).send({ reason });
const views = (video, n, at = new Date()) =>
  ViewEvent.insertMany(Array.from({ length: n }, () => ({
    videoId: video._id, creatorId: video.userId, watchTimeMs: 5000, videoDurationMs: 10000, watchedRatio: 0.5, createdAt: at,
  })));

// ── Giai đoạn 1: lỗi logic ────────────────────────────────────────────────────

describe('kết quả quét không ghi đè quyết định của admin', () => {
  let video;
  beforeEach(async () => {
    video = await createVideo(owner.user, { status: 'processing', moderationStatus: 'pending', originalUrl: 'https://cdn.test/a.mp4', hlsUrl: 'https://cdn.test/a.mp4' });
  });
  const runWith = async (verdict, duringScan) => {
    moderateVideo.mockImplementation(async () => { await duringScan(); return { score: 0.95, reason: 'AI nghi ngờ', source: 'model', ...verdict }; });
    await processTranscodeJob({ id: 'j1', data: { videoId: String(video._id), sourceKey: 'a.mp4' }, updateProgress: jest.fn() });
    return Video.findById(video._id).lean();
  };

  test('admin duyệt trong lúc quét, AI nghi ngờ → vẫn là duyệt, không bị giữ lại', async () => {
    const v = await runWith({ status: 'flagged' }, () => request(app).post(`/api/admin/videos/${video._id}/approve`).set(admin.auth));
    expect(v).toMatchObject({ status: 'ready', moderationStatus: 'approved', moderationHold: false });
    expect(v.moderation.score).toBe(0.95); // điểm quét vẫn được lưu để thống kê
  });

  test('admin gỡ trong lúc quét, AI cho qua → vẫn bị gỡ', async () => {
    const v = await runWith({ status: 'approved', score: 0.01 }, () => request(app).delete(`/api/admin/videos/${video._id}`).set(admin.auth));
    expect(v).toMatchObject({ status: 'ready', moderationStatus: 'removed' });
  });

  test('admin duyệt trong lúc quét, AI muốn chặn → không chặn', async () => {
    const v = await runWith({ status: 'removed' }, () => request(app).post(`/api/admin/videos/${video._id}/approve`).set(admin.auth));
    expect(v).toMatchObject({ status: 'ready', moderationStatus: 'approved', moderationHold: false });
  });
});

describe('DELETE /api/videos/:id chỉ cho chủ video', () => {
  test('admin xoá video người khác → 404, video còn nguyên', async () => {
    const v = await createVideo(owner.user);
    expect((await request(app).delete(`/api/videos/${v._id}`).set(admin.auth)).status).toBe(404);
    expect((await request(app).delete(`/api/videos/${v._id}`).set(mod.auth)).status).toBe(404);
    expect(await Video.findById(v._id)).toMatchObject({ status: 'ready' });
  });

  test('admin xoá video của chính mình → xoá mềm', async () => {
    const v = await createVideo(admin.user);
    expect((await request(app).delete(`/api/videos/${v._id}`).set(admin.auth)).status).toBe(200);
    expect(await Video.findById(v._id)).toMatchObject({ status: 'deleted' });
  });

  test('chủ xoá → đóng báo cáo đang mở, video biến khỏi hàng chờ và bộ đếm', async () => {
    const v = await createVideo(owner.user);
    await report(other, v, 'violence');
    await Video.updateOne({ _id: v._id }, { moderationStatus: 'flagged' });
    const before = (await request(app).get('/api/admin/stats').set(admin.auth)).body.data;
    expect(before.pendingReports).toBe(1);

    await request(app).delete(`/api/videos/${v._id}`).set(owner.auth);
    expect(await Report.findOne({ videoId: v._id })).toMatchObject({ status: 'resolved', resolution: 'deleted' });
    const after = (await request(app).get('/api/admin/stats').set(admin.auth)).body.data;
    expect(after).toMatchObject({ pendingReports: 0, flaggedVideos: 0, totalVideos: 0 });
    expect((await request(app).get('/api/admin/videos/flagged').set(admin.auth)).body.data).toHaveLength(0);
    const inbox = (await request(app).get('/api/admin/inbox').set(admin.auth)).body;
    expect(inbox.counts.all).toBe(0);
  });

  test('báo cáo cũ còn mở của video đã xoá (dữ liệu trước khi sửa) không hiện trong danh sách báo cáo', async () => {
    const v = await createVideo(owner.user, { status: 'deleted' });
    const live = await createVideo(owner.user);
    await Report.create([{ videoId: v._id, reporterId: other.user._id, reason: 'spam' }, { videoId: live._id, reporterId: other.user._id, reason: 'spam' }]);
    const res = await request(app).get('/api/admin/reports').set(admin.auth);
    expect(res.body.data.map((x) => String(x._id))).toEqual([String(live._id)]);
    expect(res.body.pagination.total).toBe(1);
  });
});

test('người dùng mới hôm nay tính theo nửa đêm giờ Việt Nam', async () => {
  const start = startOfLocalDay(new Date());
  await User.collection.updateMany({}, { $set: { createdAt: new Date(start.getTime() - 1000) } });
  await createUser({ createdAt: start });
  const res = await request(app).get('/api/admin/stats').set(admin.auth);
  expect(res.body.data.newUsersToday).toBe(1);
});

test('duyệt bình luận → đóng các báo cáo đang mở của bình luận', async () => {
  const v = await createVideo(owner.user);
  const c = await Comment.create({ videoId: v._id, userId: other.user._id, content: 'xin chào', moderationStatus: 'pending' });
  await ContentReport.create({ targetType: 'comment', targetId: c._id, targetUserId: other.user._id, videoId: v._id, reporterId: owner.user._id, reason: 'spam' });
  expect((await request(app).post(`/api/admin/comments/${c._id}/approve`).set(mod.auth)).status).toBe(200);
  expect(await ContentReport.findOne({ targetId: c._id })).toMatchObject({ status: 'resolved', resolution: 'dismissed' });
});

test('giữ video đang bị báo cáo → nhật ký ghi số báo cáo đã bỏ qua', async () => {
  const v = await createVideo(owner.user);
  await report(other, v);
  await request(app).post(`/api/admin/videos/${v._id}/approve`).set(admin.auth);
  const log = await AuditLog.findOne({ action: 'approve_video' }).lean();
  expect(log.details).toMatchObject({ dismissedReports: 1, wasHeld: false });
});

test('không tạo lồng tiếng / phụ đề cho video đã bị gỡ', async () => {
  const v = await createVideo(owner.user, { moderationStatus: 'removed' });
  expect((await request(app).post('/api/dubbing/request').set(admin.auth).send({ videoId: v._id, targetLang: 'en' })).status).toBe(409);
  expect((await request(app).post(`/api/dubbing/captions/${v._id}`).set(admin.auth)).status).toBe(409);
});

test('video bị gỡ không còn nằm trong hashtag thịnh hành', async () => {
  await createVideo(owner.user, { hashtags: ['amthuc'] });
  await createVideo(owner.user, { hashtags: ['amthuc'], moderationStatus: 'removed' });
  const res = await request(app).get('/api/videos/hashtags/trending');
  expect(res.status).toBe(200);
  expect(res.body.data.find((t) => t.hashtag === 'amthuc').count).toBe(1);
});

// ── Thống kê ──────────────────────────────────────────────────────────────────

describe('GET /api/admin/analytics', () => {
  test('top video bỏ video đã gỡ, đã xoá, AI đang giữ', async () => {
    const ok = await createVideo(owner.user, { title: 'OK' });
    const removed = await createVideo(owner.user, { title: 'Gỡ', moderationStatus: 'removed' });
    const deleted = await createVideo(owner.user, { title: 'Xoá', status: 'deleted' });
    const held = await createVideo(owner.user, { title: 'Giữ', moderationStatus: 'flagged', moderationHold: true });
    await Promise.all([views(ok, 1), views(removed, 5), views(deleted, 5), views(held, 5)]);
    const res = await request(app).get('/api/admin/analytics').query({ range: 7 }).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.topVideos.items.map((v) => v.title)).toEqual(['OK']);
  });

  test('top creator bỏ tài khoản đang bị khoá', async () => {
    const banned = await createUser({ bannedAt: new Date() });
    const v1 = await createVideo(owner.user);
    const v2 = await createVideo(banned.user);
    await Promise.all([views(v1, 1), views(v2, 9)]);
    const res = await request(app).get('/api/admin/analytics').query({ range: 7 }).set(admin.auth);
    expect(res.body.data.topCreators.items.map((u) => u.username)).toEqual([owner.user.username]);
  });

  test('khoảng Tùy chọn from/to, kỳ trước liền kề cùng độ dài; ngày sai → 400', async () => {
    const res = await request(app).get('/api/admin/analytics').query({ from: '2026-01-10', to: '2026-01-16' }).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.period).toMatchObject({ from: '2026-01-10', to: '2026-01-16', custom: true });
    expect(res.body.data.previousPeriod).toEqual({ from: '2026-01-03', to: '2026-01-09' });
    expect(res.body.data.series).toHaveLength(7);
    expect((await request(app).get('/api/admin/analytics').query({ from: '2026-02-30', to: '2026-03-01' }).set(admin.auth)).status).toBe(400);
    expect((await request(app).get('/api/admin/analytics').query({ from: '2026-03-05', to: '2026-03-01' }).set(admin.auth)).status).toBe(400);
    expect((await request(app).get('/api/admin/analytics').query({ from: '2024-01-01', to: '2026-01-01' }).set(admin.auth)).status).toBe(400);
  });

  test('ghi bản âm thanh đang nghe khi ghi lượt xem', async () => {
    const v = await createVideo(owner.user);
    await request(app).post(`/api/videos/${v._id}/view`).set(other.auth).send({ watchTimeMs: 3000, durationMs: 10000, audioLang: 'en', captionsOn: true });
    await request(app).post(`/api/videos/${v._id}/view`).send({ watchTimeMs: 3000, durationMs: 10000, audioLang: '<script>' });
    const evs = await ViewEvent.find().sort({ _id: 1 }).lean();
    expect(evs.map((e) => [e.audioLang, e.captionsOn])).toEqual([['en', true], [null, false]]);
    const res = await request(app).get('/api/admin/analytics').query({ range: 7 }).set(admin.auth);
    expect(res.body.data.audio.items).toEqual(expect.arrayContaining([expect.objectContaining({ lang: 'en', views: 1 })]));
    expect(res.body.data.audio.captionsOnPct).toBe(50);
  });

  test('xuất CSV có BOM và tên file', async () => {
    const res = await request(app).get('/api/admin/analytics/export').query({ range: 7 }).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="tiktak-thong-ke-7-ngay.csv"/);
    expect(res.text.charCodeAt(0)).toBe(0xfeff);
    expect(res.text).toContain('Ngày,Người dùng mới');
  });

  test('kiểm duyệt viên không xem được thống kê / AI / CSV', async () => {
    for (const p of ['/api/admin/analytics', '/api/admin/analytics/ai', '/api/admin/analytics/export']) {
      expect((await request(app).get(p).set(mod.auth)).status).toBe(403);
    }
  });
});

// ── Tổng quan + hộp thư ───────────────────────────────────────────────────────

describe('GET /api/admin/inbox', () => {
  test('gộp các nguồn, cũ nhất lên đầu, đếm theo chip; bình luận trong video đã xoá bị loại', async () => {
    const t = (min) => new Date(Date.now() - min * 60000);
    const held = await createVideo(owner.user, { title: 'Giữ', moderationStatus: 'flagged', moderationHold: true, moderation: { score: 0.82, source: 'model' }, createdAt: t(120) });
    const reported = await createVideo(owner.user, { title: 'Bị báo cáo' });
    await Report.create({ videoId: reported._id, reporterId: other.user._id, reason: 'violence', createdAt: t(60) });
    const c = await Comment.create({ videoId: reported._id, userId: other.user._id, content: 'đồ tệ', moderationStatus: 'pending', moderation: { score: 0.7, source: 'model' }, createdAt: t(30) });
    const gone = await createVideo(owner.user, { status: 'deleted' });
    await Comment.create({ videoId: gone._id, userId: other.user._id, content: 'trong video đã xoá', moderationStatus: 'pending' });
    await ContentReport.create({ targetType: 'user', targetId: other.user._id, targetUserId: other.user._id, reporterId: owner.user._id, reason: 'impersonation', createdAt: t(10) });
    await createVideo(owner.user, { status: 'processing', moderationStatus: 'pending' });

    const res = await request(app).get('/api/admin/inbox').set(mod.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.map((i) => i.kind)).toEqual(['held', 'video_report', 'comment', 'user_report']);
    expect(res.body.counts).toEqual({ all: 4, held: 1, videoReports: 1, comments: 1, contentReports: 1, scanning: 1 });
    expect(res.body.data[0]).toMatchObject({ visible: false, score: 0.82, scoreSource: 'model', title: 'Giữ' });
    expect(res.body.data[1]).toMatchObject({ visible: true, openReports: 1, reasonCounts: { violence: 1 } });
    expect(String(res.body.data[2].id)).toBe(String(c._id));
    expect(String(res.body.data[0].id)).toBe(String(held._id));

    const scan = await request(app).get('/api/admin/inbox').query({ type: 'scanning' }).set(mod.auth);
    expect(scan.body.data.map((i) => i.kind)).toEqual(['scanning']);
    const search = await request(app).get('/api/admin/inbox').query({ search: 'giữ' }).set(mod.auth);
    expect(search.body.data.map((i) => i.title)).toEqual(['Giữ']);
  });
});

describe('GET /api/admin/overview', () => {
  test('việc cần làm, hôm nay so với hôm qua, model AI không chạy vẫn trả về', async () => {
    await createVideo(owner.user, { moderationStatus: 'flagged', moderationHold: true });
    const v = await createVideo(owner.user);
    await AudioTrack.create({ videoId: v._id, sourceLang: 'vi', targetLang: 'en', status: 'done' });
    await views(v, 3);
    await AuditLog.create([
      { adminId: admin.user._id, action: 'ban_user', targetType: 'user', targetId: other.user._id },
      { adminId: admin.user._id, action: 'remove_video', targetType: 'video', targetId: v._id },
    ]);
    const res = await request(app).get('/api/admin/overview').set(mod.auth);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.todo.heldVideos.count).toBe(1);
    expect(d.todo.heldVideos.oldestAt).toBeTruthy();
    expect(d.today.views.value).toBe(3);
    expect(d.today.dubs.value).toBe(1);
    expect(d.models.available).toBe(false); // AI service không chạy khi test
    expect(d.queues.items.map((q) => q.key)).toEqual(['transcode', 'dubbing', 'caption']);
    // Kiểm duyệt viên không thấy thao tác khoá tài khoản
    expect(d.recentLogs.map((l) => l.action)).toEqual(['remove_video']);
  });
});

// ── AI ────────────────────────────────────────────────────────────────────────

test('GET /api/admin/analytics/ai: NSFW, bình luận, lồng tiếng, phụ đề', async () => {
  const passed = await createVideo(owner.user, { moderation: { score: 0.1, source: 'model' } });
  const held = await createVideo(owner.user, { moderationStatus: 'flagged', moderationHold: true, moderation: { score: 0.7, source: 'model' } });
  await createVideo(owner.user, { moderationStatus: 'removed', moderationHold: true, moderation: { score: 0.99, source: 'model' } });
  const approvedAfterHold = await createVideo(owner.user, { moderation: { score: 0.65, source: 'model' } });
  await AuditLog.create({ adminId: admin.user._id, action: 'approve_video', targetType: 'video', targetId: approvedAfterHold._id, details: { previousStatus: 'flagged', wasHeld: true } });
  await AuditLog.create({ adminId: admin.user._id, action: 'remove_video', targetType: 'video', targetId: passed._id, details: {} });

  const c = await Comment.create({ videoId: held._id, userId: other.user._id, content: 'x', moderationStatus: 'rejected', moderation: { score: 0.95, source: 'model' } });
  await Comment.create({ videoId: held._id, userId: other.user._id, content: 'y', moderationStatus: 'approved', moderation: { score: 0.05, source: 'keyword' } });
  await AuditLog.create({ adminId: admin.user._id, action: 'approve_comment', targetType: 'comment', targetId: c._id, details: { previousStatus: 'rejected' } });

  await AudioTrack.create([
    { videoId: passed._id, sourceLang: 'vi', targetLang: 'en', status: 'done' },
    { videoId: held._id, sourceLang: 'vi', targetLang: 'en', status: 'failed', error: 'AI service /tts lỗi: ConnectionClosedBeforeAudio' },
  ]);
  await Caption.create([
    { videoId: passed._id, status: 'done', lang: 'vi', langProbability: 0.98 },
    { videoId: approvedAfterHold._id, status: 'done', lang: 'en', langProbability: 0.4 },
  ]);

  const res = await request(app).get('/api/admin/analytics/ai').query({ range: 7 }).set(admin.auth);
  expect(res.status).toBe(200);
  const d = res.body.data;
  expect(d.nsfw).toMatchObject({ passed: 1, held: 2, autoRemoved: 1, heldApproved: 1, heldApprovedRate: 50, passedThenRemoved: 1 });
  expect(d.comments).toMatchObject({ scored: 2, bySource: { model: 1, keyword: 1 }, overturned: 1 });
  expect(d.dubbing).toMatchObject({ total: 2, done: 1, failed: 1, successRate: 50 });
  expect(d.dubbing.pairs[0]).toMatchObject({ source: 'vi', target: 'en', total: 2 });
  expect(d.dubbing.topErrors[0].reason).toBe('Giọng đọc lỗi / mất kết nối');
  expect(d.captions).toMatchObject({ withCaption: 2 });
  expect(d.captions.lowConfidence.map((x) => String(x.videoId))).toEqual([String(approvedAfterHold._id)]);
});
