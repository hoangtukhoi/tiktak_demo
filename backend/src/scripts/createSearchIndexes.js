/**
 * Tạo / cập nhật chỉ mục Atlas Search + Vector Search cho tìm kiếm video (chỉ chạy trên MongoDB Atlas).
 *
 *   node src/scripts/createSearchIndexes.js          tạo / cập nhật rồi chờ sẵn sàng
 *   node src/scripts/createSearchIndexes.js --status chỉ xem trạng thái
 *
 * Sau khi chỉ mục READY: đặt SEARCH_ENGINE=atlas trong backend/.env rồi khởi động lại backend.
 * Không có Atlas (MongoDB thường) → giữ SEARCH_ENGINE=basic, tìm kiếm vẫn chạy bằng bộ máy cơ bản.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { videoSearch, videoVector } = require('../search/atlasIndexes');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'tiktak' });
  const col = mongoose.connection.db.collection('videos');
  const existing = await col.listSearchIndexes().toArray();
  const show = (list) => list.forEach((i) => console.log(`  ${i.name}: ${i.status}${i.queryable ? ' (dùng được)' : ''}`));

  if (process.argv.includes('--status')) {
    show(existing);
    return;
  }

  for (const idx of [videoSearch, videoVector]) {
    const cur = existing.find((i) => i.name === idx.name);
    if (cur) {
      await col.updateSearchIndex(idx.name, idx.definition);
      console.log(`Cập nhật ${idx.name}`);
    } else {
      await col.createSearchIndex(idx);
      console.log(`Tạo ${idx.name}`);
    }
  }

  // Chờ tối đa 5 phút cho tới khi cả 2 chỉ mục dùng được
  for (let i = 0; i < 60; i += 1) {
    const list = await col.listSearchIndexes().toArray();
    const mine = list.filter((x) => [videoSearch.name, videoVector.name].includes(x.name));
    if (mine.length === 2 && mine.every((x) => x.queryable && x.status === 'READY')) {
      show(mine);
      console.log('Xong. Đặt SEARCH_ENGINE=atlas trong .env rồi khởi động lại backend.');
      return;
    }
    await sleep(5000);
  }
  console.log('Chỉ mục chưa sẵn sàng sau 5 phút — chạy lại với --status để xem.');
}

main()
  .catch((err) => {
    console.error('Lỗi:', err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
