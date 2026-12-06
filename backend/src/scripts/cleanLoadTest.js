/**
 * Dọn dữ liệu do test tải k6 tạo ra (loadtest/k6-tiktak.js). Khách ảo có mã X-Guest-Id bắt đầu bằng "loadtest_".
 *
 *   node src/scripts/cleanLoadTest.js           xem sẽ dọn gì (không sửa gì)
 *   node src/scripts/cleanLoadTest.js --apply   dọn thật
 *
 * Dọn:
 *   - lượt xem (ViewEvent) + trả lại viewCount / watchStats của từng video
 *   - lịch sử tìm kiếm (SearchLog), hồ sơ sở thích khách (GuestInterest)
 *   - danh sách feed / kết quả tìm kiếm đã cache trong Redis
 * Không dọn được: nhóm lượt xem (poolLevel) nếu vòng xét 10 phút đã đổi nhóm video trong lúc test.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const PREFIX = /^loadtest_/;
const apply = process.argv.includes('--apply');

async function main() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'tiktak' });
  const db = mongoose.connection.db;
  const views = db.collection('viewevents');
  const filter = { guestId: PREFIX };

  // Từng video: số lượt xem giả, số lượt xem hết, tổng tỉ lệ đã xem (đúng công thức lúc ghi trong video.service)
  const perVideo = await views
    .aggregate([
      { $match: filter },
      {
        $group: {
          _id: '$videoId',
          n: { $sum: 1 },
          completes: { $sum: { $cond: ['$completed', 1, 0] } },
          ratioSum: { $sum: { $cond: ['$completed', { $max: ['$watchedRatio', 0.9] }, '$watchedRatio'] } },
        },
      },
    ])
    .toArray();
  const [viewCount, searchCount, guestCount] = await Promise.all([
    views.countDocuments(filter),
    db.collection('searchlogs').countDocuments(filter),
    db.collection('guestinterests').countDocuments(filter),
  ]);
  console.log(`Lượt xem giả: ${viewCount} (trên ${perVideo.length} video) · lịch sử tìm kiếm: ${searchCount} · hồ sơ khách: ${guestCount}`);

  if (!apply) {
    console.log('Chưa sửa gì. Chạy lại với --apply để dọn.');
    return;
  }

  for (const v of perVideo) {
    const minus = (path, x) => ({ $max: [0, { $subtract: [{ $ifNull: [path, 0] }, x] }] });
    // eslint-disable-next-line no-await-in-loop
    await db.collection('videos').updateOne({ _id: v._id }, [
      {
        $set: {
          viewCount: minus('$viewCount', v.n),
          'watchStats.views': minus('$watchStats.views', v.n),
          'watchStats.completes': minus('$watchStats.completes', v.completes),
          'watchStats.ratioSum': minus('$watchStats.ratioSum', v.ratioSum),
        },
      },
    ]);
  }
  const [dv, ds, dg] = await Promise.all([
    views.deleteMany(filter),
    db.collection('searchlogs').deleteMany(filter),
    db.collection('guestinterests').deleteMany(filter),
  ]);
  console.log(`Đã trả lại số liệu ${perVideo.length} video · xoá ${dv.deletedCount} lượt xem, ${ds.deletedCount} lịch sử tìm kiếm, ${dg.deletedCount} hồ sơ khách`);

  const redis = require('../config/redis');
  let removed = 0;
  for (const pattern of ['feed:foryou:g:loadtest_*', 'search:v2:g:loadtest_*']) {
    let cursor = '0';
    do {
      // eslint-disable-next-line no-await-in-loop
      const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      cursor = next;
      // eslint-disable-next-line no-await-in-loop
      if (keys.length) removed += await redis.del(...keys);
    } while (cursor !== '0');
  }
  console.log(`Xoá ${removed} khoá cache Redis`);
  redis.disconnect();
}

main()
  .catch((err) => {
    console.error('Lỗi:', err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
