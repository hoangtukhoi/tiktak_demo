require('dotenv').config();
require('./config/env'); // ← validate biến môi trường, crash ngay nếu thiếu
const http = require('http');
const { Server } = require('socket.io');
const app = require('./app');
const connectDB = require('./config/database');
const redis = require('./config/redis');
const { initSocket } = require('./sockets/notification.socket');
const { startTranscodeWorker } = require('./jobs/transcodeVideo.job');
const { startDubbingWorker } = require('./jobs/generateDubbing.job');
const storageService = require('./services/storage.service');

const PORT = process.env.PORT || 5000;

async function main() {
  if (typeof connectDB === 'function') await connectDB().catch(console.error);
  if (redis.status === 'wait') await redis.connect().catch(console.error);
  if (typeof storageService.ensureBuckets === 'function') await storageService.ensureBuckets().catch(console.error);

  const server = http.createServer(app);
  // Cùng quy tắc CORS với REST API (app.js): FRONTEND_URL + mọi localhost khi dev
  const socketOrigins = (process.env.FRONTEND_URL || '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
  const isDevLocalhost = (origin) =>
    process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const io = new Server(server, {
    cors: {
      origin: (origin, cb) => cb(null, !origin || socketOrigins.includes(origin) || isDevLocalhost(origin)),
      credentials: true,
    },
  });
  initSocket(io);

  // Mặc định chạy worker chung process cho tiện dev.
  // Khi chạy riêng `npm run worker`, đặt RUN_WORKERS_IN_API=false để tránh 2 nơi cùng xử lý job.
  if (process.env.RUN_WORKERS_IN_API !== 'false') {
    startTranscodeWorker();
    startDubbingWorker();
  }

  // Video hẹn giờ tới giờ đăng → gửi thông báo tag (@). Chốt nguyên tử trong DB nên
  // chạy ở nhiều tiến trình cùng lúc cũng chỉ gửi 1 lần.
  const { publishDueVideos } = require('./services/video.service');
  setInterval(() => publishDueVideos().catch((err) => console.error('[scheduler]', err.message)), 60 * 1000).unref();

  // Feed "Dành cho bạn": xét nhóm lượt xem cho video mới (lên nhóm / dừng đẩy) mỗi 10 phút.
  // Cập nhật theo ngưỡng nên chạy ở nhiều tiến trình cùng lúc cũng không sai.
  require('./jobs/videoPool.job').startVideoPoolScheduler();

  // Tìm kiếm: lập chỉ mục video mới / vừa sửa / chưa có vector nội dung (mỗi phút, chạy ngay lúc khởi động)
  const { sweep: sweepSearchIndex } = require('./services/searchIndex.service');
  let sweeping = false;
  const runSweep = () => {
    if (sweeping) return;
    sweeping = true;
    sweepSearchIndex()
      .then((n) => n && console.log(`[search-index] Đã lập chỉ mục ${n} video`))
      .catch((err) => console.error('[search-index]', err.message))
      .finally(() => { sweeping = false; });
  };
  setTimeout(runSweep, 5000).unref();
  setInterval(runSweep, 60 * 1000).unref();

  server.listen(PORT, () => {
    console.log(` Server running on http://localhost:${PORT}`);
  });
}
main().catch(err => { console.error(err); process.exit(1); });
