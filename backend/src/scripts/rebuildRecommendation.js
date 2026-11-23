#!/usr/bin/env node
/**
 * Dựng lại dữ liệu cho feed "Dành cho bạn" từ lịch sử có sẵn trong database:
 *   1. Video.watchStats  (lượt xem / xem hết / tổng tỉ lệ xem) ← ViewEvent
 *   2. UserInterest      (hồ sơ sở thích từng người)           ← ViewEvent, Like, SavedVideo, ShareEvent, Comment, Follow
 *
 * Chạy 1 lần sau khi cập nhật code (hoặc bất cứ khi nào muốn tính lại từ đầu):
 *   npm run rebuild:reco
 *   npm run rebuild:reco -- --dry-run     # chỉ in thống kê, không ghi
 * Tín hiệu được áp theo đúng thứ tự thời gian nên điểm cũ vẫn giảm dần như khi ghi trực tiếp.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/database');
const Video = require('../models/Video');
const ViewEvent = require('../models/ViewEvent');
const Like = require('../models/Like');
const SavedVideo = require('../models/SavedVideo');
const ShareEvent = require('../models/ShareEvent');
const Comment = require('../models/Comment');
const Follow = require('../models/Follow');
const UserInterest = require('../models/UserInterest');
const interest = require('../services/interest.service');

const DRY = process.argv.includes('--dry-run');

async function rebuildWatchStats() {
  const rows = await ViewEvent.aggregate([
    {
      $group: {
        _id: '$videoId',
        views: { $sum: 1 },
        completes: { $sum: { $cond: ['$completed', 1, 0] } },
        ratioSum: { $sum: { $cond: ['$completed', { $max: ['$watchedRatio', 0.9] }, '$watchedRatio'] } },
      },
    },
  ]);
  console.log(`• Thống kê xem: ${rows.length} video có lượt xem`);
  if (DRY) return;
  await Video.updateMany({}, { $set: { watchStats: { views: 0, completes: 0, ratioSum: 0 } } });
  const ops = rows.map((r) => ({
    updateOne: { filter: { _id: r._id }, update: { $set: { watchStats: { views: r.views, completes: r.completes, ratioSum: r.ratioSum } } } },
  }));
  for (let i = 0; i < ops.length; i += 1000) await Video.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
}

async function rebuildInterests() {
  // Gom tín hiệu theo người dùng: [{ at, videoId?, creatorId?, action }]
  const byUser = new Map();
  const push = (userId, ev) => {
    if (!userId) return;
    const k = String(userId);
    if (!byUser.has(k)) byUser.set(k, []);
    byUser.get(k).push(ev);
  };

  const views = await ViewEvent.find({ viewerId: { $ne: null } }).select('viewerId videoId watchTimeMs watchedRatio completed createdAt').lean();
  for (const e of views) {
    const action = interest.viewAction(e);
    if (action) push(e.viewerId, { at: e.createdAt, videoId: e.videoId, action });
  }
  for (const e of await Like.find({ targetType: 'video' }).select('userId targetId createdAt').lean()) push(e.userId, { at: e.createdAt, videoId: e.targetId, action: 'like' });
  for (const e of await SavedVideo.find().select('userId videoId createdAt').lean()) push(e.userId, { at: e.createdAt, videoId: e.videoId, action: 'save' });
  for (const e of await ShareEvent.find({ userId: { $ne: null } }).select('userId videoId createdAt').lean()) push(e.userId, { at: e.createdAt, videoId: e.videoId, action: 'share' });
  for (const e of await Comment.find({ moderationStatus: { $ne: 'rejected' } }).select('userId videoId createdAt').lean()) push(e.userId, { at: e.createdAt, videoId: e.videoId, action: 'comment' });
  for (const e of await Follow.find().select('followerId followingId createdAt').lean()) push(e.followerId, { at: e.createdAt, creatorId: e.followingId, action: 'follow' });

  const videoIds = new Set();
  for (const list of byUser.values()) for (const e of list) if (e.videoId) videoIds.add(String(e.videoId));
  const videos = new Map(
    (await Video.find({ _id: { $in: [...videoIds] } }).select('hashtags userId').lean()).map((v) => [String(v._id), v])
  );

  const ops = [];
  let signals = 0;
  for (const [userId, events] of byUser) {
    events.sort((a, b) => new Date(a.at) - new Date(b.at));
    const first = events.length ? new Date(events[0].at) : now;
    const profile = interest.emptyProfile(first);
    for (const e of events) {
      const video = e.videoId ? videos.get(String(e.videoId)) : { userId: e.creatorId };
      if (!video) continue; // video đã bị xoá hẳn
      if (video.userId && String(video.userId) === userId) continue; // tương tác với video của chính mình
      const at = new Date(e.at);
      if (interest.applySignal(profile, video, e.action, at < profile.decayedAt ? profile.decayedAt : at)) signals += 1;
    }
    if (!profile.eventCount) continue;
    // decayedAt = thời điểm tín hiệu cuối → lúc đọc hồ sơ tự tính tiếp phần suy giảm tới hiện tại
    ops.push({
      updateOne: {
        filter: { userId: new mongoose.Types.ObjectId(userId) },
        update: { $set: { tags: profile.tags, creators: profile.creators, eventCount: profile.eventCount, decayedAt: profile.decayedAt } },
        upsert: true,
      },
    });
  }
  console.log(`• Hồ sơ sở thích: ${ops.length} người dùng, ${signals} tín hiệu`);
  if (DRY) return;
  await UserInterest.deleteMany({});
  for (let i = 0; i < ops.length; i += 1000) await UserInterest.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
}

(async () => {
  await connectDB();
  console.log(DRY ? 'Chạy thử (không ghi gì)…' : 'Đang dựng lại dữ liệu gợi ý…');
  await rebuildWatchStats();
  await rebuildInterests();
  console.log('✔ Xong. Feed sẽ dùng dữ liệu mới sau tối đa 60 giây (hết hạn danh sách trong Redis).');
  await mongoose.disconnect();
  process.exit(0);
})().catch(async (err) => {
  console.error('✖', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
