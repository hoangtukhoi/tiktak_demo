/**
 * Tạo phụ đề gốc (nhận diện ngôn ngữ + lời thoại) cho các video đã đăng trước khi có tính năng này.
 * Chạy: npm run captions:backfill            (video chưa có phụ đề gốc / lần trước lỗi)
 *       npm run captions:backfill -- --all   (làm lại toàn bộ)
 * Cần worker đang chạy (npm run dev / npm start hoặc npm run worker) để xử lý job.
 * Bản lồng tiếng cũ dịch nhầm ngôn ngữ gốc sẽ được đánh dấu "thất bại" để chủ video tạo lại.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/database');
const redis = require('../config/redis');
const Video = require('../models/Video');
const Caption = require('../models/Caption');
const { queueCaptions } = require('../services/captions.service');

(async () => {
  await connectDB();
  if (redis.status === 'wait') await redis.connect();

  const all = process.argv.includes('--all');
  const videos = await Video.find({ status: 'ready', moderationHold: { $ne: true } })
    .select('_id title status moderationHold').lean();
  const done = all ? new Set() : new Set(
    (await Caption.find({ status: { $in: ['done', 'none', 'pending', 'processing'] } }).select('videoId').lean())
      .map((c) => String(c.videoId))
  );

  let queued = 0;
  for (const v of videos) {
    if (done.has(String(v._id))) continue;
    await queueCaptions(v, { force: all });
    queued += 1;
    console.log(`+ ${v._id}  ${v.title}`);
  }
  console.log(`\nĐã đưa ${queued}/${videos.length} video vào hàng đợi tạo phụ đề gốc.`);
  await mongoose.disconnect();
  await redis.quit();
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
